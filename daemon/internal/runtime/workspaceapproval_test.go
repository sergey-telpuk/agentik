package runtime_test

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"fmt"
	"github.com/sergey-telpuk/agentik/daemon/internal/agents/codex"
	"github.com/sergey-telpuk/agentik/daemon/internal/runtime"
	"testing"
	"time"
)

func TestWorkspaceApprovalIsExplicitAndChatScoped(t *testing.T) {
	adapter, _ := continuationAdapter()
	adapter.handler = func(ctx context.Context, req codex.StartTurnRequest, cb codex.TurnCallbacks, turn *fakeTurn) {
		approved, err := cb.OnApproval(ctx, codex.ApprovalRequest{Kind: codex.ApprovalWorkspace, Summary: "Folder access", Detail: "Read this folder"})
		if err == nil && approved && req.Prompt == "tool" {
			approved, err = cb.OnApproval(ctx, codex.ApprovalRequest{Kind: codex.ApprovalCommand, Summary: "command"})
		}
		status := codex.OutcomeSucceeded
		if err != nil || !approved {
			status = codex.OutcomeFailed
		}
		turn.done <- codex.TurnResult{Status: status}
	}
	h := newHarness(t, adapter)
	key, _ := ecdh.X25519().GenerateKey(rand.Reader)
	pc := pairPhone(t, h, key)
	session := ""
	for index, prompt := range []string{"once", "remember", "tool", "new-chat"} {
		if prompt == "new-chat" {
			session = ""
		}
		response, _ := h.call(pc, fmt.Sprintf("turn-%d", index), "task.start", map[string]any{"project_id": "proj-a", "session_id": session, "agent": "codex", "prompt": prompt})
		if !response.OK {
			t.Fatal(response.Error)
		}
		task := decodeInto[runtime.TaskResult](t, response.Result).Task
		session = task.SessionID
		event := pc.waitEvent(t, 3*time.Second, func(e runtime.OutboundEvent) bool {
			ev := decodeInto[runtime.SessionEventView](t, e.Data)
			return ev.TaskID == task.TaskID && ev.Kind == "approval_requested"
		})
		approval := decodeInto[runtime.SessionEventView](t, event.Data)
		expected := "workspace"
		if prompt == "tool" {
			expected = "command"
		}
		if approval.Payload["kind"] != expected || approval.Payload["scope"] == "" {
			t.Fatalf("unexpected approval %+v", approval.Payload)
		}
		if prompt == "tool" {
			invalid, _ := h.call(pc, "cannot-remember-command", "approval.resolve", map[string]any{"approval_id": approval.Payload["approval_id"], "decision": "accept", "remember_session": true})
			if invalid.OK {
				t.Fatal("remembered an individual command")
			}
		}
		resolved, _ := h.call(pc, fmt.Sprintf("approve-%d", index), "approval.resolve", map[string]any{"approval_id": approval.Payload["approval_id"], "decision": "accept", "remember_session": prompt == "remember"})
		if !resolved.OK {
			t.Fatal(resolved.Error)
		}
		waitTaskCompleted(t, pc, task.TaskID)
	}
}
