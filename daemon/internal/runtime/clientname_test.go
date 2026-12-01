package runtime_test

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"testing"
	"time"

	"github.com/sergey-telpuk/agentik/daemon/internal/runtime"
)

func TestClientNameIsScopedToAuthenticatedClient(t *testing.T) {
	adapter, _ := continuationAdapter()
	h := newHarness(t, adapter)
	keyA, _ := ecdh.X25519().GenerateKey(rand.Reader)
	keyB, _ := ecdh.X25519().GenerateKey(rand.Reader)
	a := pairPhone(t, h, keyA)
	b := pairPhone(t, h, keyB)
	renamed, _ := h.call(a, "rename", "client.rename", map[string]any{"name": "  My desktop  "})
	if !renamed.OK {
		t.Fatalf("rename: %+v", renamed.Error)
	}
	info, _ := h.call(a, "info-a", "device.info", map[string]any{})
	if got := decodeInto[runtime.DeviceInfoResult](t, info.Result).ClientName; got != "My desktop" {
		t.Fatalf("name: %q", got)
	}
	other, _ := h.call(b, "info-b", "device.info", map[string]any{})
	if got := decodeInto[runtime.DeviceInfoResult](t, other.Result).ClientName; got == "My desktop" {
		t.Fatal("renamed another client")
	}
	for _, params := range []map[string]any{{"name": ""}, {"name": "bad\nname"}, {"name": "Other", "client_id": 2}} {
		r, _ := h.call(a, "invalid", "client.rename", params)
		if r.OK {
			t.Fatalf("accepted invalid rename: %+v", params)
		}
	}
	if _, err := h.pairing.CreateInvitation(context.Background(), "wss://relay.example.com", 5*time.Minute); err != nil {
		t.Fatal(err)
	}
	stranger, err := h.connectPhone(nil)
	if err != nil {
		t.Fatal(err)
	}
	denied, _ := h.call(stranger, "denied", "client.rename", map[string]any{"name": "Intruder"})
	wantError(t, denied, "unauthorized")
	hidden, _ := h.call(stranger, "hidden", "device.info", map[string]any{})
	if got := decodeInto[runtime.DeviceInfoResult](t, hidden.Result).ClientName; got != "" {
		t.Fatal("exposed a name before pairing")
	}
}
