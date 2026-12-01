package identity

import (
	"bytes"
	"os"
	"os/exec"
	"runtime"
	"testing"
)

func TestSystemSecretsRoundTrip(t *testing.T) {
	if os.Getenv("AGENTIK_TEST_SYSTEM_KEYCHAIN") != "1" {
		t.Skip("opt-in operating-system keychain integration")
	}
	id, err := Generate()
	if err != nil {
		t.Fatal(err)
	}
	account := id.DeviceIDString()
	t.Cleanup(func() {
		var cmd *exec.Cmd
		if runtime.GOOS == "darwin" {
			cmd = exec.Command("/usr/bin/security", "delete-generic-password", "-s", keychainService, "-a", account)
		} else {
			cmd = exec.Command("secret-tool", "clear", "service", keychainService, "account", account)
		}
		if err := cmd.Run(); err != nil {
			t.Error("clean up test keychain item", err)
		}
	})
	backend := systemSecrets{}
	seed, scalar := id.Seeds()
	raw := append(seed, scalar...)
	if err := backend.put(account, raw); err != nil {
		t.Fatal(err)
	}
	got, err := backend.get(account)
	if err != nil || !bytes.Equal(got, raw) {
		t.Fatal("system keychain round trip failed", err)
	}
}
