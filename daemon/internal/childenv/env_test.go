package childenv

import (
	"os/exec"
	"reflect"
	"runtime"
	"testing"
)

func TestFilter(t *testing.T) {
	input := []string{"PATH=/bin", "AGENTIK_TURN_SECRET=secret", "AGENTIK_TURN_TOKEN=token", "agentik_private=value", "ANTHROPIC_API_KEY=own-provider-key", "AGENTIK_NEW_SECRET=value"}
	want := []string{"PATH=/bin", "ANTHROPIC_API_KEY=own-provider-key"}
	got := Filter(input)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("unexpected environment keys retained")
	}
	got[0] = "changed"
	if input[0] != "PATH=/bin" {
		t.Fatal("mutated parent environment")
	}
}

func TestChildCannotInheritDaemonSecrets(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX subprocess check")
	}
	t.Setenv("AGENTIK_TURN_SECRET", "private-value")
	cmd := exec.Command("sh", "-c", "test -z \"${AGENTIK_TURN_SECRET+x}\" && test \"$CHILD_SAFE\" = yes")
	cmd.Env = Filter(append(cmd.Environ(), "CHILD_SAFE=yes"))
	if err := cmd.Run(); err != nil {
		t.Fatalf("child environment isolation failed: %v", err)
	}
}
