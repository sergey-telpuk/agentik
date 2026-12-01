package runtime

import (
	"context"
	"errors"
	"fmt"

	"github.com/sergey-telpuk/agentik/daemon/internal/secure"
)

var ErrHistoryBusy = errors.New("stop active responses before deleting history; nothing was deleted")

// ClearHistory atomically removes Agentik transcripts, including sessions in
// removed folders. Device identities and trusted clients survive; saved folder entries do not.
func (s *Service) ClearHistory(ctx context.Context) error {
	s.maintenanceMu.Lock()
	defer s.maintenanceMu.Unlock()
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
	for _, query := range []string{`DELETE FROM approvals`, `DELETE FROM events`, `DELETE FROM commands`, `DELETE FROM tasks`, `DELETE FROM agent_sessions`, `DELETE FROM projects`} {
		if _, err := tx.ExecContext(ctx, query); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if s.projects != nil {
		for _, project := range s.projects.List() {
			s.projects.Remove(project.ID)
		}
	}
	return s.compactHistory(ctx)
}

// RebuildHistory rebuilds SQLite's file in place after clearing transcripts.
// VACUUM preserves the schema and remaining metadata; the daemon and trusted
// connections keep using the same database, without a destructive file swap.
func (s *Service) RebuildHistory(ctx context.Context) error {
	return s.ClearHistory(ctx)
}

// DELETE does not shrink SQLite files. VACUUM rebuilds the remaining pages;
// truncating the WAL then releases disk space while the connection stays open.
func (s *Service) compactHistory(ctx context.Context) error {
	if _, err := s.db.SQL().ExecContext(ctx, `VACUUM`); err != nil {
		return fmt.Errorf("history was cleared, but database compaction failed: %w", err)
	}
	var busy, logFrames, checkpointed int
	if err := s.db.SQL().QueryRowContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busy, &logFrames, &checkpointed); err != nil {
		return fmt.Errorf("history was cleared, but journal cleanup failed: %w", err)
	}
	if busy != 0 {
		return errors.New("history was cleared, but the database journal is still in use; retry to release disk space")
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
