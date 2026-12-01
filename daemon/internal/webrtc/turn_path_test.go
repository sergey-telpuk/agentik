package webrtc

import (
	"context"
	"github.com/sergey-telpuk/agentik/daemon/internal/transport"
	"net"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/pion/turn/v5"
	pion "github.com/pion/webrtc/v4"
)

func TestUnpairedPhoneConnectsThroughTURN(t *testing.T) {
	listener, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ice := ICEConfig{TURNURLs: []string{"turn:" + listener.LocalAddr().String()}, TURNSecret: []byte("test-only-secret"), Now: func() time.Time { return time.Unix(1800000000, 0) }}
	server, err := turn.NewServer(turn.ServerConfig{
		Realm: "agentik-test",
		AuthHandler: func(ra *turn.RequestAttributes) (string, []byte, bool) {
			user, password := ice.TURNCredentials("agentik")
			if ra.Username != user {
				return "", nil, false
			}
			return user, turn.GenerateAuthKey(user, "agentik-test", password), true
		},
		PacketConnConfigs: []turn.PacketConnConfig{{PacketConn: listener, RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{
			RelayAddress: net.ParseIP("127.0.0.1"), Address: "127.0.0.1",
		}}},
	})
	if err != nil {
		listener.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = server.Close() })
	relay := newTestRelay(t)
	d := newDaemonSide(t, relay, ICEConfig{}, 10*time.Second)
	provider := &RelayTURN{}
	d.acc.cfg.TURNProvider = provider
	d.acc.cfg.AllowDirectConnections = false
	provider.Store(ice.Servers("agentik"), time.Hour)
	phone := startPhone(t, d, pion.ICETransportPolicyRelay)
	if err := phone.waitOpen(10 * time.Second); err != nil {
		t.Fatalf("TURN connection failed: %v\n%s", err, d.events)
	}
	pair, err := phone.pc.SCTP().Transport().ICETransport().GetSelectedCandidatePair()
	if err != nil || pair == nil || pair.Local.Typ != pion.ICECandidateTypeRelay {
		t.Fatalf("expected relayed candidate, got %v, %v", pair, err)
	}
	waitFor(t, "daemon channel", time.Second, func() bool { return d.acc.Connected(testConnID) })
	d.acc.mu.Lock()
	peer := d.acc.peers[testConnID]
	d.acc.mu.Unlock()
	peer.mu.Lock()
	daemonPC := peer.pc
	peer.mu.Unlock()
	daemonPair, err := daemonPC.SCTP().Transport().ICETransport().GetSelectedCandidatePair()
	if err != nil || daemonPair == nil || daemonPair.Local.Typ != pion.ICECandidateTypeRelay {
		t.Fatalf("daemon did not use TURN: %v, %v", daemonPair, err)
	}
	session, err := runNoise(phone, newPhoneKey(t), d.id.NoisePublicKey(), bindingFor(t, d, phone))
	if err != nil {
		t.Fatal(err)
	}
	if response := rpc(t, phone, session, "device.info"); !response.OK {
		t.Fatalf("RPC through TURN failed: %+v", response.Error)
	}
	for _, record := range relay.records() {
		if !record.toDaemon && record.kind == KindICE {
			candidate, err := decodeICE(record.data)
			if err != nil {
				t.Fatal(err)
			}
			if candidate.Candidate != privateCandidate(candidate.Candidate) || candidate.Candidate == "" {
				t.Fatal("daemon published a direct or unredacted ICE candidate")
			}
		}
	}
	assertSignalingOnly(t, relay, "device.info", "pairing_state")
}

func TestTURNWaitDoesNotBlockRelayReader(t *testing.T) {
	relay := newTestRelay(t)
	d := newDaemonSide(t, relay, ICEConfig{}, 10*time.Second)
	provider := &RelayTURN{}
	d.acc.cfg.TURNProvider = provider
	returned := make(chan struct{})
	go func() { d.acc.HandlePeerState(context.Background(), testConnID, true); close(returned) }()
	select {
	case <-returned:
	case <-time.After(time.Second):
		t.Fatal("peer callback blocks the reader that must receive TURN credentials")
	}
	provider.Store([]ICEServer{{URLs: []string{"turn:example.test:3478"}, Username: "u", Credential: "c"}}, time.Hour)
	waitFor(t, "ICE servers after credentials arrive", time.Second, func() bool {
		for _, record := range relay.records() {
			if record.kind == KindICEServers {
				return true
			}
		}
		return false
	})
}

// Opt-in: use a fresh device identity, never the user's registered computer.
func TestHostedRelayTURNAllocation(t *testing.T) {
	relayURL := os.Getenv("AGENTIK_TEST_RELAY_URL")
	if relayURL == "" {
		t.Skip("AGENTIK_TEST_RELAY_URL not set")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	credentials := make(chan []transport.InboundICEServer, 1)
	failures := make(chan string, 4)
	relay := newTestRelay(t)
	d := newDaemonSide(t, relay, ICEConfig{}, 10*time.Second)
	client, err := transport.NewClient(transport.Config{
		RelayURL: relayURL, Identity: d.id, ExpectedRelayID: "agentik-relay",
		Handlers: transport.Handlers{
			OnTURN: func(servers []transport.InboundICEServer, _ int) {
				select {
				case credentials <- servers:
				default:
				}
			},
			OnRelayError: func(code, _, _ string) {
				select {
				case failures <- code:
				default:
				}
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- client.Run(ctx) }()
	defer func() { cancel(); <-done }()
	var servers []transport.InboundICEServer
	select {
	case servers = <-credentials:
	case code := <-failures:
		t.Fatalf("relay refused TURN: %s", code)
	case <-ctx.Done():
		t.Fatal("timed out obtaining TURN credentials")
	}
	for _, transportMode := range []string{"udp", "tcp", "tls"} {
		t.Run(transportMode, func(t *testing.T) {
			var ice []pion.ICEServer
			for _, s := range servers {
				for _, url := range s.URLs {
					isTCP := strings.Contains(url, "transport=tcp") || strings.HasPrefix(url, "turns:")
					if !strings.HasPrefix(url, "turn:") && !strings.HasPrefix(url, "turns:") {
						continue
					}
					if transportMode == "tls" {
						if !strings.HasPrefix(url, "turns:") {
							continue
						}
					} else if (transportMode == "tcp") != isTCP {
						continue
					}
					ice = append(ice, pion.ICEServer{URLs: []string{url}, Username: s.Username, Credential: s.Credential})
				}
			}
			if len(ice) == 0 {
				t.Fatalf("no %s TURN endpoint advertised", transportMode)
			}
			pc, err := pion.NewPeerConnection(pion.Configuration{ICEServers: ice, ICETransportPolicy: pion.ICETransportPolicyRelay})
			if err != nil {
				t.Fatal("cannot create TURN peer")
			}
			defer pc.Close()
			candidates := make(chan struct{}, 1)
			pc.OnICECandidate(func(c *pion.ICECandidate) {
				if c != nil && c.Typ == pion.ICECandidateTypeRelay {
					select {
					case candidates <- struct{}{}:
					default:
					}
				}
			})
			if _, err = pc.CreateDataChannel("turn-smoke", nil); err != nil {
				t.Fatal(err)
			}
			offer, err := pc.CreateOffer(nil)
			if err != nil {
				t.Fatal(err)
			}
			if err = pc.SetLocalDescription(offer); err != nil {
				t.Fatal(err)
			}
			select {
			case <-candidates:
			case <-time.After(15 * time.Second):
				t.Fatal("no relayed ICE candidate obtained")
			case <-ctx.Done():
				t.Fatal("TURN allocation deadline exceeded")
			}
		})
	}
	t.Run("encrypted-rpc-over-hosted-turn", func(t *testing.T) {
		provider := &RelayTURN{}
		var ice []ICEServer
		for _, server := range servers {
			ice = append(ice, ICEServer{URLs: server.URLs, Username: server.Username, Credential: server.Credential})
		}
		provider.Store(ice, time.Hour)
		d.acc.cfg.TURNProvider = provider
		d.acc.cfg.AllowInsecureTURN = false
		d.acc.cfg.AllowDirectConnections = false
		d.acc.api = pion.NewAPI()
		phone := startPhoneUsingAPI(t, d, pion.NewAPI(), pion.ICETransportPolicyRelay)
		if err := phone.waitOpen(15 * time.Second); err != nil {
			t.Fatalf("hosted TURN data channel failed: %v\n%s", err, d.events)
		}
		waitFor(t, "daemon channel", time.Second, func() bool { return d.acc.Connected(testConnID) })
		session, err := runNoise(phone, newPhoneKey(t), d.id.NoisePublicKey(), bindingFor(t, d, phone))
		if err != nil {
			t.Fatal(err)
		}
		if response := rpc(t, phone, session, "device.info"); !response.OK {
			t.Fatalf("hosted TURN RPC failed: %+v", response.Error)
		}
	})

}
