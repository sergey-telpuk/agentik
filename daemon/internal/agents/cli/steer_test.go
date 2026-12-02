package cli

import (
	"context"
	"github.com/sergey-telpuk/agentik/daemon/internal/agents/codex"
	"os"
	"strings"
	"testing"
	"time"
)

func TestSteerBothCLIs(t *testing.T) {
	for _, mode := range []string{"claude_steer", "cursor_steer", "cursor_steer_fail"} {
		t.Run(mode, func(t *testing.T) {
			t.Setenv("TEST_CLI_FIXTURE", mode)
			agent := "cursor-agent"
			if strings.HasPrefix(mode, "claude") {
				agent = "claude"
			}
			a := Adapter{ID: agent, Binary: os.Args[0]}
			ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			started := make(chan struct{}, 2)
			active, err := a.StartTurn(ctx, codex.StartTurnRequest{ProjectRoot: t.TempDir(), Prompt: "initial", Model: "test-model"}, codex.TurnCallbacks{
				OnStarted: func(string, string) { started <- struct{}{} }, OnApproval: func(context.Context, codex.ApprovalRequest) (bool, error) { return true, nil },
			})
			if err != nil {
				t.Fatal(err)
			}
			select {
			case <-started:
			case <-ctx.Done():
				t.Fatal("did not start")
			}
			err = active.(codex.SteerableTurn).Steer(ctx, "STEER_OK")
			result := active.Wait()
			if mode == "cursor_steer_fail" {
				if err == nil || result.Status == codex.OutcomeSucceeded {
					t.Fatal("failed resume reported success")
				}
				return
			}
			if err != nil || result.Status != codex.OutcomeSucceeded || result.ResultText != "STEER_OK" || result.ThreadID != "s1" {
				t.Fatalf("steer=%v result=%+v", err, result)
			}
			if err := active.(codex.SteerableTurn).Steer(ctx, "late"); err == nil {
				t.Fatal("accepted after completion")
			}
		})
	}
}
func TestInstalledSteer(t *testing.T) {
	if os.Getenv("AGENTIK_TEST_STEER") != "1" {
		t.Skip("explicit local agent smoke test")
	}
	for _, agent := range []string{"claude", "cursor-agent"} {
		t.Run(agent, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()
			a := Adapter{ID: agent, Binary: agent}
			started := make(chan struct{}, 2)
			model := ""
			if agent == "claude" {
				model = "haiku"
			}
			active, err := a.StartTurn(ctx, codex.StartTurnRequest{ProjectRoot: t.TempDir(), Prompt: "Write a 500-word essay about trees. Do not use any tools or read files.", Model: model}, codex.TurnCallbacks{OnStarted: func(string, string) { started <- struct{}{} }, OnApproval: func(_ context.Context, r codex.ApprovalRequest) (bool, error) {
				return r.Kind == codex.ApprovalWorkspace, nil
			}})
			if err != nil {
				t.Fatal(err)
			}
			select {
			case <-started:
			case <-ctx.Done():
				t.Fatal("no session")
			}
			if err = active.(codex.SteerableTurn).Steer(ctx, "Change of plan: reply exactly STEER_OK and nothing else. Do not use tools."); err != nil {
				_ = active.Interrupt(ctx)
				_ = active.Wait()
				t.Fatal(err)
			}
			result := active.Wait()
			if result.Status != codex.OutcomeSucceeded || !strings.Contains(result.ResultText, "STEER_OK") {
				t.Fatalf("unexpected result: status=%s error=%s", result.Status, result.Error)
			}
		})
	}
}

// A stop while the old process is being interrupted must not launch its resume.
func TestCursorStopWinsOverSteer(t *testing.T) {
	t.Setenv("TEST_CLI_FIXTURE", "cursor_steer")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	a := Adapter{ID: "cursor-agent", Binary: os.Args[0]}
	started := make(chan struct{}, 2)
	active, err := a.StartTurn(ctx, codex.StartTurnRequest{ProjectRoot: t.TempDir(), Prompt: "initial", Model: "test-model"}, codex.TurnCallbacks{OnStarted: func(string, string) { started <- struct{}{} }, OnApproval: func(context.Context, codex.ApprovalRequest) (bool, error) { return true, nil }})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("not started")
	}
	_ = active.Interrupt(ctx)
	_ = active.(codex.SteerableTurn).Steer(ctx, "STEER_OK")
	if result := active.Wait(); result.Status != codex.OutcomeCancelled {
		t.Fatalf("stop lost: %+v", result)
	}
	if len(started) != 0 {
		t.Fatal("resumed after stop")
	}
}
