package cli

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/sergey-telpuk/agentik/daemon/internal/agents/codex"
)

func TestMain(m *testing.M) {
	if mode := os.Getenv("TEST_CLI_FIXTURE"); mode != "" {
		for _, arg := range os.Args {
			if arg == "--force" || strings.Contains(arg, "bypass") {
				os.Exit(9)
			}
		}
		if mode == "claude_steer" {
			scan := bufio.NewScanner(os.Stdin)
			if !scan.Scan() {
				os.Exit(20)
			}
			fmt.Println(`{"type":"control_response","response":{"request_id":"init","subtype":"success"}}`)
			if !scan.Scan() {
				os.Exit(21)
			}
			fmt.Println(`{"type":"system","subtype":"init","session_id":"s1"}`)
			if !scan.Scan() {
				os.Exit(22)
			}
			var steer struct {
				UUID     string `json:"uuid"`
				Priority string `json:"priority"`
				Message  struct {
					Content string `json:"content"`
				} `json:"message"`
			}
			_ = json.Unmarshal(scan.Bytes(), &steer)
			if steer.UUID == "" || steer.Priority != "now" || steer.Message.Content != "STEER_OK" {
				os.Exit(23)
			}
			fmt.Println(`{"type":"result","subtype":"error_during_execution","session_id":"s1","is_error":true,"user_message_uuids":["initial"]}`)
			fmt.Printf("{\"type\":\"user\",\"uuid\":%q}\n", steer.UUID)
			fmt.Printf("{\"type\":\"result\",\"subtype\":\"success\",\"session_id\":\"s1\",\"result\":\"STEER_OK\",\"user_message_uuids\":[%q]}\n", steer.UUID)
			os.Exit(0)
		}
		if strings.HasPrefix(mode, "cursor_steer") {
			resumed := false
			hasModel := false
			for _, arg := range os.Args {
				if arg == "--resume=s1" {
					resumed = true
				}
				if arg == "--model=test-model" {
					hasModel = true
				}
			}
			if !hasModel {
				os.Exit(24)
			}
			if resumed {
				if os.Args[len(os.Args)-1] != "STEER_OK" {
					os.Exit(25)
				}
				if mode == "cursor_steer_fail" {
					os.Exit(26)
				}
				fmt.Println(`{"type":"system","subtype":"init","session_id":"s1"}`)
				fmt.Println(`{"type":"result","subtype":"success","session_id":"s1","result":"STEER_OK"}`)
				os.Exit(0)
			}
			fmt.Println(`{"type":"system","subtype":"init","session_id":"s1"}`)
			time.Sleep(time.Minute)
			os.Exit(27)
		}
		if mode == "wait" {
			time.Sleep(time.Minute)
			os.Exit(0)
		}
		if mode == "auth" {
			fmt.Fprintln(os.Stderr, "Authentication required. private-account-details")
			os.Exit(1)
		}
		if mode == "missing" {
			fmt.Println(`{"type":"system","subtype":"init","session_id":"s1"}`)
			os.Exit(0)
		}
		if mode == "claude" {
			scan := bufio.NewScanner(os.Stdin)
			if !scan.Scan() || !strings.Contains(scan.Text(), "initialize") {
				os.Exit(3)
			}
			fmt.Println(`{"type":"control_response","response":{"request_id":"init","subtype":"success"}}`)
			if !scan.Scan() || !strings.Contains(scan.Text(), "test prompt") {
				os.Exit(4)
			}
			fmt.Println(`{"type":"system","subtype":"init","session_id":"s1"}`)
			fmt.Println(`{"type":"control_request","request_id":"permission1","request":{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"test.txt","content":"safe"}}}`)
			if !scan.Scan() {
				os.Exit(5)
			}
			var response struct {
				Response struct {
					Response struct {
						Behavior string `json:"behavior"`
					} `json:"response"`
				} `json:"response"`
			}
			_ = json.Unmarshal(scan.Bytes(), &response)
			if response.Response.Response.Behavior != os.Getenv("TEST_EXPECT_PERMISSION") {
				os.Exit(6)
			}
		} else {
			fmt.Println(`{"type":"system","subtype":"init","session_id":"s1"}`)
		}
		fmt.Println(`{"type":"assistant","session_id":"s1","message":{"content":[{"type":"text","text":"reply"}]}}`)
		fmt.Println(`{"type":"result","subtype":"success","session_id":"s1","is_error":false,"result":"reply"}`)
		os.Exit(0)
	}
	os.Exit(m.Run())
}
func TestClaudePermissionsAndStreaming(t *testing.T) {
	for _, allowed := range []bool{false, true} {
		t.Run(fmt.Sprint(allowed), func(t *testing.T) {
			t.Setenv("TEST_CLI_FIXTURE", "claude")
			decision := "deny"
			if allowed {
				decision = "allow"
			}
			t.Setenv("TEST_EXPECT_PERMISSION", decision)
			a := Adapter{ID: "claude", Binary: os.Args[0]}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			starts, approvals := 0, 0
			text := ""
			active, err := a.StartTurn(ctx, codex.StartTurnRequest{ProjectRoot: t.TempDir(), Prompt: "test prompt", Model: "haiku", ThreadID: "s1"}, codex.TurnCallbacks{
				OnStarted: func(thread, turn string) {
					starts++
					if thread != "s1" || turn == "" {
						t.Error("missing IDs")
					}
				},
				OnEvent: func(e codex.Event) { text += e.Text },
				OnApproval: func(ctx context.Context, r codex.ApprovalRequest) (bool, error) {
					approvals++
					if r.Kind != codex.ApprovalFileChange || !strings.Contains(r.Detail, "test.txt") {
						t.Error("wrong permission request")
					}
					return allowed, nil
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			result := active.Wait()
			if result.Status != codex.OutcomeSucceeded || result.ResultText != "reply" || starts != 1 || approvals != 1 || text != "reply" {
				t.Fatalf("unexpected result %+v starts=%d approvals=%d text=%q", result, starts, approvals, text)
			}
		})
	}
}
func TestCursorCompletionAndCancellation(t *testing.T) {
	for _, mode := range []string{"cursor", "missing", "wait", "auth"} {
		t.Run(mode, func(t *testing.T) {
			t.Setenv("TEST_CLI_FIXTURE", mode)
			a := Adapter{ID: "cursor-agent", Binary: os.Args[0]}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			active, err := a.StartTurn(ctx, codex.StartTurnRequest{ProjectRoot: t.TempDir(), Prompt: "--untrusted text"}, codex.TurnCallbacks{OnApproval: func(context.Context, codex.ApprovalRequest) (bool, error) { return true, nil }})
			if err != nil {
				t.Fatal(err)
			}
			want := codex.OutcomeSucceeded
			if mode == "missing" {
				want = codex.OutcomeTransportLost
			}
			if mode == "auth" {
				want = codex.OutcomeFailed
			}
			if mode == "wait" {
				want = codex.OutcomeCancelled
				_ = active.Interrupt(ctx)
			}
			if result := active.Wait(); result.Status != want {
				t.Fatalf("%+v want %s", result, want)
			}
		})
	}
}
func TestInstalledClaude(t *testing.T) {
	if os.Getenv("AGENTIK_TEST_CLAUDE") == "" {
		t.Skip("explicit local smoke test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	a := Adapter{ID: "claude", Binary: "claude"}
	dir := t.TempDir()
	first, err := a.StartTurn(ctx, codex.StartTurnRequest{ProjectRoot: dir, Prompt: "Reply exactly AGENTIK_OK. Do not use any tools.", Model: "haiku"}, codex.TurnCallbacks{})
	if err != nil {
		t.Fatal(err)
	}
	result := first.Wait()
	if result.Status != codex.OutcomeSucceeded || !strings.Contains(result.ResultText, "AGENTIK_OK") || result.ThreadID == "" {
		t.Fatalf("%+v", result)
	}
	second, err := a.StartTurn(ctx, codex.StartTurnRequest{ProjectRoot: dir, ThreadID: result.ThreadID, Prompt: "Repeat your previous reply exactly. Do not use tools.", Model: "haiku"}, codex.TurnCallbacks{})
	if err != nil {
		t.Fatal(err)
	}
	continued := second.Wait()
	if continued.Status != codex.OutcomeSucceeded || !strings.Contains(continued.ResultText, "AGENTIK_OK") || continued.ThreadID != result.ThreadID {
		t.Fatalf("resume: %+v", continued)
	}
}

func TestCursorDoesNotStartWithoutWorkspaceApproval(t *testing.T) {
	a := Adapter{ID: "cursor-agent", Binary: "does-not-exist"}
	active, err := a.StartTurn(context.Background(), codex.StartTurnRequest{ProjectRoot: t.TempDir()}, codex.TurnCallbacks{OnApproval: func(context.Context, codex.ApprovalRequest) (bool, error) { return false, nil }})
	if err != nil {
		t.Fatal(err)
	}
	result := active.Wait()
	if result.Status != codex.OutcomeFailed || !strings.Contains(result.Error, "not approved") {
		t.Fatalf("%+v", result)
	}
}
func TestInstalledCursor(t *testing.T) {
	if os.Getenv("AGENTIK_TEST_CURSOR") == "" {
		t.Skip("explicit local smoke test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	a := Adapter{ID: "cursor-agent", Binary: "cursor-agent"}
	active, err := a.StartTurn(ctx, codex.StartTurnRequest{ProjectRoot: t.TempDir(), Prompt: "Reply exactly AGENTIK_OK. Do not use any tools.", Model: "auto"}, codex.TurnCallbacks{OnApproval: func(context.Context, codex.ApprovalRequest) (bool, error) { return true, nil }})
	if err != nil {
		t.Fatal(err)
	}
	result := active.Wait()
	if result.Status != codex.OutcomeSucceeded || !strings.Contains(result.ResultText, "AGENTIK_OK") {
		t.Fatalf("%+v", result)
	}
}
