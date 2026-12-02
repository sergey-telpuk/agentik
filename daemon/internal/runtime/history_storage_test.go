package runtime

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/sergey-telpuk/agentik/daemon/internal/storage"
)

func TestClearHistoryReclaimsDiskWithoutClosingDatabase(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.db")
	db, err := storage.OpenEncrypted(ctx, path, func(string, bool) ([]byte, error) { return bytes.Repeat([]byte{9}, 32), nil })
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.SQL().Exec(`INSERT INTO trusted_clients(noise_public_key,telegram_user_id,label,paired_at) VALUES (?,123,'retained',1)`, bytes.Repeat([]byte{3}, 32)); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO projects(id,name,path,allowed_agent,created_at) VALUES('p','project','/tmp/project','*',1)`,
		`INSERT INTO agent_sessions(id,project_id,adapter,created_at) VALUES('s','p','codex',1)`,
	} {
		if _, err := db.SQL().ExecContext(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.SQL().ExecContext(ctx, `INSERT INTO events(session_id,seq,kind,payload,created_at) VALUES('s',1,'message',?,1)`, strings.Repeat("x", 8*1024*1024)); err != nil {
		t.Fatal(err)
	}
	size := func() int64 {
		var total int64
		for _, suffix := range []string{"", "-wal", "-shm"} {
			info, err := os.Stat(path + suffix)
			if err == nil {
				total += info.Size()
			} else if !os.IsNotExist(err) {
				t.Fatal(err)
			}
		}
		return total
	}
	before := size()
	svc := &Service{db: db}
	if err := svc.ClearHistory(ctx); err != nil {
		t.Fatal(err)
	}
	after := size()
	if after >= before/2 {
		t.Fatalf("disk was not reclaimed with connection open: before=%d after=%d", before, after)
	}
	var history, projects int
	if err := db.SQL().QueryRowContext(ctx, `SELECT COUNT(*) FROM events`).Scan(&history); err != nil {
		t.Fatal(err)
	}
	if err := db.SQL().QueryRowContext(ctx, `SELECT COUNT(*) FROM projects`).Scan(&projects); err != nil {
		t.Fatal(err)
	}
	if history != 0 || projects != 0 {
		t.Fatalf("history=%d projects=%d", history, projects)
	}
	if err := svc.RebuildHistory(ctx); err != nil {
		t.Fatal(err)
	}
	var paired int
	if err := db.SQL().QueryRow("SELECT count(*) FROM trusted_clients WHERE revoked_at IS NULL").Scan(&paired); err != nil || paired != 1 {
		t.Fatal("maintenance lost pairing", err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.HasPrefix(raw, []byte("SQLite format 3")) {
		t.Fatal("maintenance wrote a plaintext database")
	}
}
