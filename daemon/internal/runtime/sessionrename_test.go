package runtime_test

import (
	"crypto/ecdh"
	"crypto/rand"
	"github.com/sergey-telpuk/agentik/daemon/internal/runtime"
	"path/filepath"
	"testing"
)

func TestSessionRenamePersistsWithoutChangingPrompt(t *testing.T) {
	adapter, _ := continuationAdapter()
	h := newHarness(t, adapter)
	key, _ := ecdh.X25519().GenerateKey(rand.Reader)
	pc := pairPhone(t, h, key)
	first := startTurn(t, h, pc, "first", "proj-a", nil, "original prompt")
	renamed, _ := h.call(pc, "rename", "session.rename", map[string]any{"session_id": first.SessionID, "title": "  Мой чат  "})
	if !renamed.OK {
		t.Fatalf("rename: %+v", renamed.Error)
	}
	listed := listSessions(t, h, pc, "list", map[string]any{})
	if len(listed.Sessions) != 1 || listed.Sessions[0].Title != "Мой чат" {
		t.Fatalf("list: %+v", listed)
	}
	opened, _ := h.call(pc, "reopen", "session.open", map[string]any{"project_id": "proj-a", "session_id": first.SessionID})
	if !opened.OK {
		t.Fatalf("open: %+v", opened.Error)
	}
	view := decodeInto[runtime.SessionOpenResult](t, opened.Result)
	expectedRoot, err := filepath.EvalSymlinks(h.projDirA)
	if err != nil {
		t.Fatal(err)
	}
	if view.WorkingDirectory != expectedRoot || view.Title != "Мой чат" || len(view.Tasks) != 1 || view.Tasks[0].Prompt != "original prompt" {
		t.Fatalf("view: %+v", view)
	}
	for _, title := range []string{"", "   ", "bad\nname"} {
		response, _ := h.call(pc, "bad-"+title, "session.rename", map[string]any{"session_id": first.SessionID, "title": title})
		if response.OK {
			t.Fatalf("accepted invalid title %q", title)
		}
	}
	missing, _ := h.call(pc, "missing", "session.rename", map[string]any{"session_id": "missing", "title": "Name"})
	if missing.OK {
		t.Fatal("renamed missing session")
	}
}
