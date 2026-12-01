package runtime_test

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"testing"
)

func TestHistoryClearPreservesPairingAndProjects(t *testing.T) {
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
	for _, table := range []string{"agent_sessions", "tasks", "commands", "events", "approvals"} {
		var count int
		if err := h.db.SQL().QueryRowContext(context.Background(), "SELECT COUNT(*) FROM "+table).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count != 0 {
			t.Fatalf("%s retained %d records", table, count)
		}
	}
	// An authenticated request and a new response still work on the same connection.
	startTurn(t, h, pc, "after-clear", "proj-a", nil, "new chat")
	if got := listSessions(t, h, pc, "after-list", map[string]any{}); len(got.Sessions) != 1 {
		t.Fatal("cannot use chat after clearing")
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
	startTurn(t, h, pc, "after", "proj-a", nil, "paired phone still works")
}
