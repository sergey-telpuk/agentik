package cli

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/sergey-telpuk/agentik/daemon/internal/agents/codex"
)

type cursorSteer struct {
	prompt string
	ack    chan error
}

// Cursor's print protocol is single-input. Keep one logical Agentik turn while
// stopping its process and resuming the exact saved Cursor session, sequentially.
type cursorTurn struct {
	mu      sync.Mutex
	current *turn
	next    *cursorSteer
	cancel  context.CancelFunc
	done    chan struct{}
	result  codex.TurnResult
}

func (a *Adapter) startCursorTurn(ctx context.Context, req codex.StartTurnRequest, cb codex.TurnCallbacks) (codex.ActiveTurn, error) {
	runCtx, cancel := context.WithCancel(ctx)
	t := &cursorTurn{cancel: cancel, done: make(chan struct{})}
	workspaceAllowed := false
	generation := 0
	launch := func(in codex.StartTurnRequest, steering *cursorSteer) (*turn, error) {
		generation++
		gen := generation
		wrapped := cb
		wrapped.OnApproval = func(ctx context.Context, r codex.ApprovalRequest) (bool, error) {
			if r.Kind == codex.ApprovalWorkspace && workspaceAllowed {
				return true, nil
			}
			if cb.OnApproval == nil {
				return false, nil
			}
			allowed, err := cb.OnApproval(ctx, r)
			if r.Kind == codex.ApprovalWorkspace && allowed && err == nil {
				workspaceAllowed = true
			}
			return allowed, err
		}
		wrapped.OnStarted = func(thread, turnID string) {
			if steering != nil {
				if thread != in.ThreadID {
					cancel()
					steering.ack <- fmt.Errorf("Cursor resumed a different session")
					return
				}
				t.mu.Lock()
				if t.next == steering {
					t.next = nil
				}
				t.mu.Unlock()
				steering.ack <- nil
			}
			if cb.OnStarted != nil {
				cb.OnStarted(thread, turnID)
			}
		}
		wrapped.OnEvent = func(e codex.Event) {
			if e.Payload != nil {
				if id, ok := e.Payload["item_id"].(string); ok {
					e.Payload["item_id"] = fmt.Sprintf("%d:%s", gen, id)
				}
			}
			if cb.OnEvent != nil {
				cb.OnEvent(e)
			}
		}
		return a.startTurn(runCtx, in, wrapped)
	}
	first, err := launch(req, nil)
	if err != nil {
		cancel()
		return nil, err
	}
	t.current = first
	go func() {
		defer close(t.done)
		defer cancel()
		current := first
		var awaiting *cursorSteer
		for {
			result := current.Wait()
			t.mu.Lock()
			next := t.next
			t.current = nil
			if next == nil || runCtx.Err() != nil || next == awaiting {
				if next != nil {
					select {
					case next.ack <- fmt.Errorf("response stopped before steering"):
					default:
					}
				}
				t.result = result
				t.mu.Unlock()
				return
			}
			current.mu.Lock()
			thread := current.threadID
			current.mu.Unlock()
			t.mu.Unlock()
			if thread == "" {
				t.result = codex.TurnResult{Status: codex.OutcomeTransportLost, Error: "Cursor did not save a session to resume."}
				next.ack <- fmt.Errorf("missing Cursor session")
				return
			}
			if cb.OnEvent != nil {
				cb.OnEvent(codex.Event{Kind: codex.EventItem, Payload: map[string]any{"item_type": "activity", "label": "Redirecting Cursor…"}})
			}
			req.ThreadID = thread
			req.Prompt = next.prompt
			resumed, err := launch(req, next)
			if err != nil {
				t.result = codex.TurnResult{Status: codex.OutcomeFailed, ThreadID: thread, Error: "Could not resume Cursor after steering."}
				next.ack <- err
				return
			}
			t.mu.Lock()
			t.current = resumed
			t.mu.Unlock()
			current = resumed
			awaiting = next
		}
	}()
	return t, nil
}
func (t *cursorTurn) Steer(ctx context.Context, prompt string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	t.mu.Lock()
	current := t.current
	if current == nil || t.next != nil {
		t.mu.Unlock()
		return fmt.Errorf("Cursor is not ready for another steering instruction")
	}
	select {
	case <-current.done:
		t.mu.Unlock()
		return fmt.Errorf("Cursor response has finished")
	default:
	}
	current.mu.Lock()
	thread := current.threadID
	current.mu.Unlock()
	if thread == "" {
		t.mu.Unlock()
		return fmt.Errorf("Cursor has not reported its session yet")
	}
	next := &cursorSteer{prompt: prompt, ack: make(chan error, 1)}
	t.next = next
	// SIGINT gives Cursor a chance to persist the interrupted conversation. The
	// previous process must exit before any resume; force-stop only after grace.
	_ = interruptProcess(current.cmd)
	t.mu.Unlock()
	go func() {
		select {
		case <-current.done:
		case <-time.After(2 * time.Second):
			current.cancel()
		}
	}()
	select {
	case err := <-next.ack:
		return err
	case <-ctx.Done():
		return ctx.Err()
	case <-t.done:
		// A short resumed reply can finish before the caller wakes up. Its
		// confirmed receipt remains authoritative even when done is ready too.
		select {
		case err := <-next.ack:
			return err
		default:
			return fmt.Errorf("Cursor ended before confirming steering")
		}
	}
}
func (t *cursorTurn) Interrupt(context.Context) error { t.cancel(); return nil }
func (t *cursorTurn) Wait() codex.TurnResult          { <-t.done; return t.result }
