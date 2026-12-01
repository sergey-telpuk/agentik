package runtime_test

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/sergey-telpuk/agentik/daemon/internal/agents/codex"
	"github.com/sergey-telpuk/agentik/daemon/internal/runtime"
)

func TestChangesCaptureAndFinalNativeDiff(t *testing.T) {
	for _, native := range []bool{false, true} {
		t.Run(map[bool]string{false: "workspace", true: "native"}[native], func(t *testing.T) {
			adapter, _ := continuationAdapter()
			adapter.handler = func(_ context.Context, req codex.StartTurnRequest, cb codex.TurnCallbacks, turn *fakeTurn) {
				if err := os.WriteFile(filepath.Join(req.ProjectRoot, "example.txt"), []byte("already dirty\nafter\n"), 0600); err != nil {
					panic(err)
				}
				res := codex.TurnResult{Status: codex.OutcomeSucceeded, ResultText: "done"}
				if native {
					cb.OnEvent(codex.Event{Kind: codex.EventDiff, Payload: map[string]any{"diff": "partial"}})
					res.Diff = "final native diff"
				}
				turn.done <- res
			}
			h := newHarness(t, adapter)
			if out, err := exec.Command("git", "init", "-q", h.projDirA).CombinedOutput(); err != nil {
				t.Fatalf("git: %v %s", err, out)
			}
			if err := os.WriteFile(filepath.Join(h.projDirA, "example.txt"), []byte("already dirty\nbefore\n"), 0600); err != nil {
				t.Fatal(err)
			}
			key, _ := ecdh.X25519().GenerateKey(rand.Reader)
			pc := pairPhone(t, h, key)
			task := startTurn(t, h, pc, "start", "proj-a", nil, "edit")
			response, _ := h.call(pc, "changes", "changes.get", map[string]any{"task_id": task.TaskID})
			if !response.OK {
				t.Fatalf("changes: %+v", response.Error)
			}
			got := decodeInto[runtime.ChangesResult](t, response.Result)
			if native {
				if got.Diff != "final native diff" {
					t.Fatalf("stale native diff: %+v", got)
				}
			} else {
				if got.Source != "workspace" || !strings.Contains(got.Diff, "-before\n+after\n") || strings.Contains(got.Diff, "+already dirty") {
					t.Fatalf("capture: %+v", got)
				}
			}
		})
	}
}
