// Package cli runs installed Claude Code and Cursor Agent using their JSONL
// print interfaces. It preserves local permission rules; it never enables
// bypass/force or grants permissions on the phone's behalf.
package cli

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/sergey-telpuk/agentik/daemon/internal/agents/codex"
	"github.com/sergey-telpuk/agentik/daemon/internal/agents/discovery"
	"github.com/sergey-telpuk/agentik/daemon/internal/childenv"
)

type Adapter struct{ ID, Binary string }

func (a *Adapter) Name() string { return a.ID }
func (a *Adapter) Capabilities() codex.Capabilities {
	mode := "live"
	if a.ID != "claude" {
		mode = "interrupt_resume"
	}
	return codex.Capabilities{SupportsResume: true, SupportsCancel: true, SupportsSteer: true, SteerMode: mode}
}
func (a *Adapter) binary() string {
	if path, err := exec.LookPath(a.Binary); err == nil {
		return path
	}
	home, _ := os.UserHomeDir()
	for _, dir := range discovery.WellKnownDirs(home) {
		path := filepath.Join(dir, a.Binary)
		if info, err := os.Stat(path); err == nil && !info.IsDir() && info.Mode()&0111 != 0 {
			return path
		}
	}
	return a.Binary
}
func (a *Adapter) Diagnose(ctx context.Context) codex.AgentStatus {
	d := discovery.New(discovery.Config{})
	for _, found := range d.Discover(ctx) {
		if found.ID == a.ID {
			return codex.AgentStatus{Name: a.ID, Available: true, Authenticated: found.Auth == discovery.AuthReady, Version: found.Version, Detail: found.AuthDetail, Capabilities: a.Capabilities()}
		}
	}
	return codex.AgentStatus{Name: a.ID, Capabilities: a.Capabilities()}
}

var ansi = regexp.MustCompile(`\x1b\[[0-9;]*[a-zA-Z]`)
var modelLine = regexp.MustCompile(`^\s*([a-z0-9][a-z0-9._:/-]*)\s+-\s+(.+)$`)

func (a *Adapter) Models(ctx context.Context) codex.ModelCatalog {
	if a.ID == "claude" {
		return codex.ModelCatalog{Source: codex.ModelSourceStatic, Detail: "Claude Code model aliases; resolved by your installed CLI and subscription.", Models: []codex.Model{
			{ID: "sonnet", DisplayName: "Sonnet"}, {ID: "opus", DisplayName: "Opus"}, {ID: "haiku", DisplayName: "Haiku"},
		}}
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, a.binary(), "--list-models")
	cmd.Env = childenv.Filter(cmd.Environ())
	out, err := cmd.Output()
	cat := codex.ModelCatalog{Source: codex.ModelSourceLive}
	if err == nil {
		for _, line := range strings.Split(ansi.ReplaceAllString(string(out), ""), "\n") {
			m := modelLine.FindStringSubmatch(line)
			if m != nil {
				cat.Models = append(cat.Models, codex.Model{ID: m[1], DisplayName: m[2]})
			}
		}
	}
	if len(cat.Models) == 0 {
		cat.Source = codex.ModelSourceStatic
		cat.Detail = "Could not read the CLI model list. The agent's configured default will be used."
	}
	return cat
}
func (a *Adapter) StartTurn(ctx context.Context, req codex.StartTurnRequest, cb codex.TurnCallbacks) (codex.ActiveTurn, error) {
	if a.ID != "claude" {
		return a.startCursorTurn(ctx, req, cb)
	}
	return a.startTurn(ctx, req, cb)
}
func (a *Adapter) startTurn(ctx context.Context, req codex.StartTurnRequest, cb codex.TurnCallbacks) (*turn, error) {
	args := []string{"--print", "--output-format", "stream-json"}
	if a.ID == "claude" {
		args = append(args, "--verbose", "--include-partial-messages", "--replay-user-messages", "--permission-mode", "manual", "--permission-prompts", "host", "--permission-prompt-tool", "stdio", "--input-format", "stream-json")
	}
	if req.ThreadID != "" {
		args = append(args, "--resume="+req.ThreadID)
	}
	if req.Model != "" {
		args = append(args, "--model="+req.Model)
	}
	if a.ID != "claude" {
		args = append(args, "--stream-partial-output", "--trust", "--", req.Prompt)
	}
	runCtx, cancel := context.WithCancel(ctx)
	cmd := exec.CommandContext(runCtx, a.binary(), args...)
	cmd.Dir = req.ProjectRoot
	cmd.Env = childenv.Filter(cmd.Environ())
	configureProcess(cmd)
	cmd.WaitDelay = 3 * time.Second
	var stdin io.WriteCloser
	if a.ID == "claude" {
		var err error
		stdin, err = cmd.StdinPipe()
		if err != nil {
			cancel()
			return nil, err
		}
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	var diagnostics cappedDiagnostics
	cmd.Stderr = &diagnostics
	// CLI diagnostics can contain local paths or account information. Errors sent
	// to the phone come from the structured result, not raw stderr.
	t := &turn{cancel: cancel, done: make(chan struct{}), cmd: cmd}
	if stdin != nil {
		t.input = newClaudeInput(stdin)
	}
	go func() {
		defer close(t.done)
		defer cancel()
		if a.ID != "claude" {
			allowed := false
			if cb.OnApproval != nil {
				allowed, err = cb.OnApproval(runCtx, codex.ApprovalRequest{RequestID: fmt.Sprintf("workspace_%d", time.Now().UnixNano()), Kind: codex.ApprovalWorkspace, Summary: "Allow Cursor to use this folder?", Detail: req.ProjectRoot + "\nCursor can read this folder and use its configured tool permissions. This does not enable unrestricted commands."})
			}
			if !allowed || err != nil {
				t.result = codex.TurnResult{Status: codex.OutcomeFailed, ThreadID: req.ThreadID, Error: "Cursor workspace access was not approved."}
				if runCtx.Err() != nil {
					t.result.Status = codex.OutcomeCancelled
					t.result.Error = ""
				}
				_ = stdout.Close()
				if writer, ok := cmd.Stdout.(io.Closer); ok {
					_ = writer.Close()
				}
				return
			}
		}
		if err := cmd.Start(); err != nil {
			_ = stdout.Close()
			if stdin != nil {
				_ = stdin.Close()
			}
			t.result = codex.TurnResult{Status: codex.OutcomeFailed, ThreadID: req.ThreadID, Error: fmt.Sprintf("start %s: %v", a.ID, err)}
			if runCtx.Err() != nil {
				t.result.Status = codex.OutcomeCancelled
				t.result.Error = ""
			}
			return
		}
		result := codex.TurnResult{Status: codex.OutcomeTransportLost, ThreadID: req.ThreadID, Error: "Agent exited without a final result."}
		scanner := bufio.NewScanner(stdout)
		scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
		var encoder *claudeInput
		if stdin != nil {
			defer t.input.close()
			encoder = t.input
			if err := encoder.Encode(map[string]any{"type": "control_request", "request_id": "init", "request": map[string]any{"subtype": "initialize"}}); err != nil {
				cancel()
			}
		}
		stream := chatStream{agent: a.ID}
		started := false
		for scanner.Scan() {
			var msg struct {
				Type             string   `json:"type"`
				UUID             string   `json:"uuid"`
				UserMessageUUIDs []string `json:"user_message_uuids"`
				RequestID        string   `json:"request_id"`
				Request          struct {
					Subtype string          `json:"subtype"`
					Tool    string          `json:"tool_name"`
					Input   json.RawMessage `json:"input"`
				} `json:"request"`
				Response struct {
					RequestID string `json:"request_id"`
					Subtype   string `json:"subtype"`
				} `json:"response"`
				Subtype string            `json:"subtype"`
				Session string            `json:"session_id"`
				Result  string            `json:"result"`
				IsError bool              `json:"is_error"`
				Denials []json.RawMessage `json:"permission_denials"`
				Message struct {
					Content []struct {
						Type string `json:"type"`
						Text string `json:"text"`
					} `json:"content"`
				} `json:"message"`
			}
			if err := json.Unmarshal(scanner.Bytes(), &msg); err != nil {
				continue
			}
			if encoder != nil && msg.Type == "user" {
				encoder.receipt(msg.UUID)
			}
			if encoder != nil && msg.Type == "control_response" && msg.Response.RequestID == "init" {
				if msg.Response.Subtype == "success" {
					_ = encoder.Encode(map[string]any{"type": "user", "session_id": req.ThreadID, "message": map[string]any{"role": "user", "content": req.Prompt}, "parent_tool_use_id": nil})
				} else {
					_ = stdin.Close()
				}
				continue
			}
			if encoder != nil && msg.Type == "control_request" {
				response := map[string]any{"behavior": "deny", "message": "Permission was not granted."}
				if msg.Request.Subtype == "can_use_tool" && cb.OnApproval != nil {
					kind := codex.ApprovalCommand
					if msg.Request.Tool == "Write" || msg.Request.Tool == "Edit" || msg.Request.Tool == "MultiEdit" {
						kind = codex.ApprovalFileChange
					}
					allowed, err := cb.OnApproval(runCtx, codex.ApprovalRequest{RequestID: msg.RequestID, Kind: kind, Summary: "Claude Code: " + msg.Request.Tool, Detail: string(msg.Request.Input)})
					if allowed && err == nil {
						response = map[string]any{"behavior": "allow", "updatedInput": msg.Request.Input}
					}
				}
				_ = encoder.Encode(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "success", "request_id": msg.RequestID, "response": response}})
				continue
			}
			if msg.Session != "" {
				result.ThreadID = msg.Session
				t.mu.Lock()
				t.threadID = msg.Session
				t.mu.Unlock()
			}
			if !started && result.ThreadID != "" && (msg.Type == "assistant" || (msg.Type == "system" && msg.Subtype == "init")) {
				started = true
				result.TurnID = fmt.Sprintf("turn_%d", time.Now().UnixNano())
				if cb.OnStarted != nil {
					cb.OnStarted(result.ThreadID, result.TurnID)
				}
			}
			stream.accept(scanner.Bytes(), cb.OnEvent)
			if msg.Type == "result" {
				if encoder != nil && !encoder.result(msg.UserMessageUUIDs) {
					continue
				}
				result.ResultText = msg.Result
				result.Error = ""
				result.Status = codex.OutcomeSucceeded
				if msg.IsError || (msg.Subtype != "" && msg.Subtype != "success") {
					result.Status = codex.OutcomeFailed
					result.Error = msg.Result
				}
				if len(msg.Denials) > 0 {
					result.Status = codex.OutcomeFailed
					result.Error = "The local CLI denied a tool permission. Open the chat terminal to approve or configure it on the computer."
				}
			}
		}
		scanErr := scanner.Err()
		waitErr := cmd.Wait()
		if runCtx.Err() != nil {
			result.Status = codex.OutcomeCancelled
			result.Error = ""
		} else if scanErr != nil {
			result.Status = codex.OutcomeTransportLost
			result.Error = "Agent output exceeded the limit or could not be read."
		} else if waitErr != nil && strings.Contains(strings.ToLower(diagnostics.String()), "authentication required") {
			result.Status = codex.OutcomeFailed
			result.Error = "The installed agent rejected authentication for this request, even if its status reports a saved login. Check the agent on the computer."
		} else if waitErr != nil && result.Status == codex.OutcomeSucceeded {
			result.Status = codex.OutcomeFailed
			result.Error = "The agent process exited with an error."
		}
		t.result = result
	}()
	return t, nil
}

type turn struct {
	mu       sync.Mutex
	threadID string
	cmd      *exec.Cmd
	input    *claudeInput
	cancel   context.CancelFunc
	done     chan struct{}
	result   codex.TurnResult
	once     sync.Once
}

func (t *turn) Interrupt(context.Context) error { t.once.Do(t.cancel); return nil }
func (t *turn) Wait() codex.TurnResult          { <-t.done; return t.result }

// Keep diagnostics bounded and never forward raw CLI stderr to the phone.
type cappedDiagnostics struct{ bytes.Buffer }

func (d *cappedDiagnostics) Write(p []byte) (int, error) {
	n := len(p)
	if remaining := 8192 - d.Len(); remaining > 0 {
		if len(p) > remaining {
			p = p[:remaining]
		}
		_, _ = d.Buffer.Write(p)
	}
	return n, nil
}

func (t *turn) Steer(ctx context.Context, prompt string) error {
	if t.input == nil {
		return fmt.Errorf("this process has no streaming input")
	}
	return t.input.Steer(ctx, prompt)
}
