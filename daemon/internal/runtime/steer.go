package runtime

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/sergey-telpuk/agentik/daemon/internal/agents/codex"
	"github.com/sergey-telpuk/agentik/daemon/internal/pairing"
	"github.com/sergey-telpuk/agentik/daemon/internal/secure"
)

// Claim before delivery: a timeout or crash must never silently replay an input.
// A retry of an acknowledged request succeeds; an uncertain delivery stays uncertain.
func (s *Service) handleTaskSteer(ctx context.Context, sess *secure.ManagedSession, client *pairing.TrustedClient, req InboundRequest) {
	var p struct {
		TaskID string `json:"task_id"`
		Prompt string `json:"prompt"`
	}
	if err := decodeStrictParams(req.Params, &p); err != nil || strings.TrimSpace(p.Prompt) == "" || len(p.Prompt) > maxPromptBytes || p.TaskID == "" {
		s.sendError(ctx, sess, req.RequestID, "bad_request", "task_id and a non-empty bounded prompt are required")
		return
	}
	raw, _ := json.Marshal(p)
	hash := sha256.Sum256(raw)
	tx, err := s.db.SQL().BeginTx(ctx, nil)
	if err != nil {
		s.sendError(ctx, sess, req.RequestID, "internal", "could not record instruction")
		return
	}
	defer tx.Rollback()
	var method string
	var oldHash []byte
	err = tx.QueryRowContext(ctx, `SELECT method, content_hash FROM commands WHERE client_id=? AND request_id=?`, client.ID, req.RequestID).Scan(&method, &oldHash)
	if err == nil {
		if !strings.HasPrefix(method, "task.steer.") || string(oldHash) != string(hash[:]) {
			s.sendError(ctx, sess, req.RequestID, "request_id_conflict", "request_id was used with different content")
			return
		}
		if method == "task.steer.accepted" {
			s.sendResult(ctx, sess, req.RequestID, map[string]bool{"accepted": true})
			return
		}
		s.sendError(ctx, sess, req.RequestID, "delivery_unknown", "This instruction was already attempted. Check the conversation before sending again.")
		return
	}
	if !errors.Is(err, sql.ErrNoRows) {
		s.sendError(ctx, sess, req.RequestID, "internal", "could not check instruction")
		return
	}
	view, err := s.loadTaskTx(ctx, tx, p.TaskID)
	if err != nil {
		s.sendError(ctx, sess, req.RequestID, "not_found", "task not found")
		return
	}
	if view.State != TaskRunning {
		s.sendError(ctx, sess, req.RequestID, "not_running", "The response is no longer running. Send a new message instead.")
		return
	}
	s.mu.Lock()
	turn, ok := s.activeTurns[p.TaskID].(codex.SteerableTurn)
	s.mu.Unlock()
	if !ok {
		s.sendError(ctx, sess, req.RequestID, "unsupported", "This agent does not support steering an active response.")
		return
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO commands(client_id,request_id,method,content_hash,task_id,created_at) VALUES(?,?,'task.steer.pending',?,?,?)`, client.ID, req.RequestID, hash[:], p.TaskID, s.now().Unix())
	if err != nil {
		s.sendError(ctx, sess, req.RequestID, "internal", "could not record instruction")
		return
	}
	if err = tx.Commit(); err != nil {
		s.sendError(ctx, sess, req.RequestID, "internal", "could not commit instruction")
		return
	}
	callCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	if err = turn.Steer(callCtx, p.Prompt); err != nil {
		s.sendError(ctx, sess, req.RequestID, "delivery_unknown", "The agent did not confirm the instruction. Check the conversation before sending again.")
		return
	}
	tx, err = s.db.SQL().BeginTx(ctx, nil)
	if err != nil {
		s.sendError(ctx, sess, req.RequestID, "delivery_unknown", "The agent accepted the instruction but its receipt could not be saved.")
		return
	}
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, `UPDATE commands SET method='task.steer.accepted' WHERE client_id=? AND request_id=?`, client.ID, req.RequestID)
	if err != nil {
		s.sendError(ctx, sess, req.RequestID, "delivery_unknown", "could not save receipt")
		return
	}
	event, err := s.appendEventTx(ctx, tx, view.SessionID, p.TaskID, "item", map[string]any{"item_type": "steerMessage", "text": p.Prompt}, s.now().Unix())
	if err != nil {
		s.sendError(ctx, sess, req.RequestID, "delivery_unknown", "could not save instruction history")
		return
	}
	if err = tx.Commit(); err != nil {
		s.sendError(ctx, sess, req.RequestID, "delivery_unknown", "could not save instruction history")
		return
	}
	s.emitLiveEvent("session.event", event)
	s.sendResult(ctx, sess, req.RequestID, map[string]bool{"accepted": true})
}
