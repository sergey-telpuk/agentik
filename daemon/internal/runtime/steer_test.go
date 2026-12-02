package runtime_test

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sergey-telpuk/agentik/daemon/internal/agents/codex"
	"github.com/sergey-telpuk/agentik/daemon/internal/runtime"
)

type steerAdapter struct {
	*fakeAdapter
	calls atomic.Int64
	fail  bool
}
type steerTurn struct {
	codex.ActiveTurn
	owner *steerAdapter
}

func (a *steerAdapter) StartTurn(ctx context.Context, r codex.StartTurnRequest, cb codex.TurnCallbacks) (codex.ActiveTurn, error) {
	turn, err := a.fakeAdapter.StartTurn(ctx, r, cb)
	return &steerTurn{turn, a}, err
}
func (t *steerTurn) Steer(_ context.Context, prompt string) error {
	t.owner.calls.Add(1)
	if prompt != "Focus on tests" {
		return errors.New("wrong prompt")
	}
	if t.owner.fail {
		return errors.New("transport lost")
	}
	return nil
}
func TestSteerPersistsAndDoesNotReplayUncertainDelivery(t *testing.T) {
	for _, fail := range []bool{false, true} {
		t.Run(map[bool]string{false: "accepted", true: "uncertain"}[fail], func(t *testing.T) {
			base := &fakeAdapter{status: codex.AgentStatus{Name: "codex", Available: true, Authenticated: true}, handler: func(ctx context.Context, _ codex.StartTurnRequest, _ codex.TurnCallbacks, turn *fakeTurn) {
				select {
				case <-ctx.Done():
				case <-turn.interruptCh:
				}
				turn.done <- codex.TurnResult{Status: codex.OutcomeCancelled}
			}}
			adapter := &steerAdapter{fakeAdapter: base, fail: fail}
			h := newHarness(t, base, func(c *runtime.Config) { c.Agents["codex"] = adapter })
			key, _ := ecdh.X25519().GenerateKey(rand.Reader)
			phone := pairPhone(t, h, key)
			start, _ := h.call(phone, "start", "task.start", map[string]any{"project_id": "proj-a", "agent": "codex", "prompt": "work"})
			if !start.OK {
				t.Fatal(start.Error)
			}
			raw, _ := json.Marshal(start.Result)
			var result runtime.TaskResult
			_ = json.Unmarshal(raw, &result)
			deadline := time.Now().Add(time.Second)
			for h.hub.Runtime().Stats().ActiveTurns == 0 && time.Now().Before(deadline) {
				time.Sleep(time.Millisecond)
			}
			params := map[string]any{"task_id": result.Task.TaskID, "prompt": "Focus on tests"}
			first, _ := h.call(phone, "steer-1", "task.steer", params)
			retry, _ := h.call(phone, "steer-1", "task.steer", params)
			if first.OK == fail || retry.OK == fail || adapter.calls.Load() != 1 {
				t.Fatalf("first=%+v retry=%+v calls=%d", first, retry, adapter.calls.Load())
			}
			params["prompt"] = "different"
			conflict, _ := h.call(phone, "steer-1", "task.steer", params)
			if conflict.OK || conflict.Error.Code != "request_id_conflict" {
				t.Fatal(conflict)
			}
			var count int
			err := h.db.SQL().QueryRow(`SELECT COUNT(*) FROM events WHERE task_id=? AND payload LIKE '%steerMessage%'`, result.Task.TaskID).Scan(&count)
			if err != nil {
				t.Fatal(err)
			}
			if !fail && count != 1 {
				t.Fatalf("missing saved instruction: %d", count)
			}
		})
	}
}
