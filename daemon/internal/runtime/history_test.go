package runtime_test

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/json"
	"testing"
)

func TestHistoryClearPreservesPairingAndRemovesFolders(t *testing.T) {
	adapter, _ := continuationAdapter()
	h := newHarness(t, adapter)
	key, _ := ecdh.X25519().GenerateKey(rand.Reader)
	pc := pairPhone(t, h, key)
	first := startTurn(t, h, pc, "first", "proj-a", nil, "first")
	startTurn(t, h, pc, "second", "proj-b", nil, "second")
	// The entire operation is refused if even one response is active.
	if _, err := h.db.SQL().ExecContext(context.Background(), `UPDATE tasks SET state='running' WHERE id=?`, first.TaskID); err != nil {
		t.Fatal(err)
	}
	refused, _ := h.call(pc, "busy", "history.clear", map[string]any{})
	if refused.OK || refused.Error.Code != "session_busy" {
		t.Fatalf("expected busy: %+v", refused)
	}
	if got := listSessions(t, h, pc, "still-there", map[string]any{}); len(got.Sessions) != 2 {
		t.Fatal("partial deletion on refusal")
	}
	if _, err := h.db.SQL().ExecContext(context.Background(), `UPDATE tasks SET state='succeeded' WHERE id=?`, first.TaskID); err != nil {
		t.Fatal(err)
	}
	removed, _ := h.call(pc, "remove", "project.remove", map[string]any{"project_id": "proj-b"})
	if !removed.OK {
		t.Fatalf("remove: %+v", removed.Error)
	}
	for _, id := range []string{"clear", "clear-again"} {
		resp, _ := h.call(pc, id, "history.clear", map[string]any{})
		if !resp.OK {
			t.Fatalf("clear: %+v", resp.Error)
		}
	}
	for _, table := range []string{"agent_sessions", "tasks", "commands", "events", "approvals", "projects"} {
		var count int
		if err := h.db.SQL().QueryRowContext(context.Background(), "SELECT COUNT(*) FROM "+table).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count != 0 {
			t.Fatalf("%s retained %d records", table, count)
		}
	}
	// The same authenticated connection works, but its saved folders are gone.
	resp, _ := h.call(pc, "folders-after-clear", "project.list", map[string]any{})
	if !resp.OK {
		t.Fatalf("pairing lost: %+v", resp.Error)
	}
	encoded, _ := json.Marshal(resp.Result)
	if string(encoded) != `{"projects":[]}` {
		t.Fatalf("folders survived: %s", resp.Result)
	}
}

func TestRebuildHistoryKeepsTrustedConnection(t *testing.T) {
	adapter, _ := continuationAdapter()
	h := newHarness(t, adapter)
	key, _ := ecdh.X25519().GenerateKey(rand.Reader)
	pc := pairPhone(t, h, key)
	startTurn(t, h, pc, "before", "proj-a", nil, "before rebuilding")
	if err := h.hub.Runtime().RebuildHistory(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := listSessions(t, h, pc, "list-empty", map[string]any{}); len(got.Sessions) != 0 {
		t.Fatal("history survived rebuild")
	}
	resp, _ := h.call(pc, "folders-after-rebuild", "project.list", map[string]any{})
	encoded, _ := json.Marshal(resp.Result)
	if !resp.OK || string(encoded) != `{"projects":[]}` {
		t.Fatalf("rebuild did not keep pairing with empty folders: %+v", resp)
	}
}
