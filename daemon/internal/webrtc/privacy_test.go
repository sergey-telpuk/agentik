package webrtc

import (
	pion "github.com/pion/webrtc/v4"
	"strings"
	"testing"
)

func TestPrivateSignaling(t *testing.T) {
	relay := "candidate:1 1 udp 1 203.0.113.1 443 typ relay raddr 192.168.1.23 rport 12345"
	want := "candidate:1 1 udp 1 203.0.113.1 443 typ relay raddr 0.0.0.0 rport 0"
	if got := privateCandidate(relay); got != want {
		t.Fatalf("got %q", got)
	}
	for _, kind := range []string{"host", "srflx", "prflx"} {
		if privateCandidate("candidate:2 1 udp 1 192.168.1.23 12345 typ "+kind) != "" {
			t.Fatalf("exposed %s", kind)
		}
	}
	sdp := "v=0\r\na=candidate:2 1 udp 1 192.168.1.23 12345 typ host\r\na=" + relay + "\r\n"
	got := privateSDP(sdp)
	if strings.Contains(got, "192.168.1.23") || !strings.Contains(got, "a="+want) {
		t.Fatalf("unsafe SDP: %s", got)
	}
	if (&Acceptor{}).transportPolicy() != pion.ICETransportPolicyRelay {
		t.Fatal("default must require TURN")
	}
}

func TestTLSOnlyServers(t *testing.T) {
	servers := []ICEServer{
		{URLs: []string{"stun:example.test", "turn:example.test"}, Username: "discard", Credential: "secret"},
		{URLs: []string{"turn:example.test", "turns:example.test:5349"}, Username: "keep", Credential: "secret"},
	}
	got := tlsTURNOnly(servers)
	if len(got) != 1 || len(got[0].URLs) != 1 || got[0].URLs[0] != "turns:example.test:5349" || got[0].Username != "keep" {
		t.Fatalf("unexpected servers: %d", len(got))
	}
	if len(servers[1].URLs) != 2 {
		t.Fatal("mutated provider cache")
	}
}
