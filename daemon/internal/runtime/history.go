package runtime

import (
	"context"
	"errors"
	"fmt"

	"github.com/sergey-telpuk/agentik/daemon/internal/secure"
)

var ErrHistoryBusy = errors.New("stop active responses before deleting history; nothing was deleted")

// ClearHistory atomically removes Agentik transcripts, including sessions in
// removed folders. Device identities, trusted clients and projects survive.
func (s *Service) ClearHistory(ctx context.Context) error {
	tx, err := s.db.SQL().BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var active int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM tasks WHERE state IN ('accepted','starting','running','awaiting_approval','cancel_requested')`).Scan(&active); err != nil {
		return err
	}
	if active > 0 {
		return ErrHistoryBusy
	}
	for _, query := range []string{`DELETE FROM approvals`, `DELETE FROM events`, `DELETE FROM commands`, `DELETE FROM tasks`, `DELETE FROM agent_sessions`} {
		if _, err := tx.ExecContext(ctx, query); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// RebuildHistory rebuilds SQLite's file in place after clearing transcripts.
// VACUUM preserves the schema and remaining metadata; the daemon and trusted
// connections keep using the same database, without a destructive file swap.
func (s *Service) RebuildHistory(ctx context.Context) error {
	if err := s.ClearHistory(ctx); err != nil {
		return err
	}
	if _, err := s.db.SQL().ExecContext(ctx, `VACUUM`); err != nil {
		return fmt.Errorf("history was cleared, but database rebuild failed: %w", err)
	}
	return nil
}

func (s *Service) handleHistoryClear(ctx context.Context, sess *secure.ManagedSession, req InboundRequest) {
	var params struct{}
	if err := decodeStrictParams(req.Params, &params); err != nil {
		s.sendError(ctx, sess, req.RequestID, "bad_request", err.Error())
		return
	}
	if err := s.ClearHistory(ctx); err != nil {
		if errors.Is(err, ErrHistoryBusy) {
			s.sendError(ctx, sess, req.RequestID, "session_busy", err.Error())
		} else {
			s.sendError(ctx, sess, req.RequestID, "internal", "failed to clear history")
		}
		return
	}
	s.sendResult(ctx, sess, req.RequestID, map[string]bool{"cleared": true})
}
