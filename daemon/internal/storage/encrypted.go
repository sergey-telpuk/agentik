package storage

import (
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	sqlite "github.com/mattn/go-sqlite3"
	"golang.org/x/sys/unix"
)

type KeyProvider func(dir string, allowCreate bool) ([]byte, error)

// OpenEncrypted is the production entry point. The lock covers key creation,
// migration and the complete database lifetime, preventing two new daemons
// from racing. The previous application must be stopped before upgrading.
func OpenEncrypted(ctx context.Context, path string, keys KeyProvider) (*DB, error) {
	if path == InMemory || path == "" {
		return nil, errors.New("storage: encrypted database requires a file")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		lock.Close()
		return nil, errors.New("storage: another Agentik process is using this database")
	}
	ok := false
	defer func() {
		if !ok {
			lock.Close()
		}
	}()
	plain, err := plaintext(path)
	if err != nil {
		return nil, err
	}
	key, err := keys(filepath.Dir(path), plain)
	if err != nil {
		return nil, err
	}
	if len(key) != 32 {
		return nil, errors.New("storage: invalid database key length")
	}
	if plain {
		if err = encryptLegacy(ctx, path, key, nil); err != nil {
			return nil, err
		}
	}
	handle := encryptedHandle(path, key)
	db, err := initialize(ctx, path, handle)
	if err != nil {
		return nil, err
	}
	db.unlock = lock.Close
	ok = true
	return db, nil
}

func plaintext(path string) (bool, error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	defer f.Close()
	var header [16]byte
	n, err := io.ReadFull(f, header[:])
	if err == io.EOF && n == 0 {
		return true, nil
	}
	if err != nil {
		return false, fmt.Errorf("storage: incomplete database header: %w", err)
	}
	return bytes.Equal(header[:], []byte("SQLite format 3\x00")), nil
}

type cipherConnector struct {
	path string
	key  []byte
}

func (c cipherConnector) Driver() driver.Driver { return &sqlite.SQLiteDriver{} }
func (c cipherConnector) Connect(context.Context) (driver.Conn, error) {
	d := &sqlite.SQLiteDriver{ConnectHook: func(conn *sqlite.SQLiteConn) error {
		// Check the library before supplying a key: ordinary SQLite silently ignores
		// unknown PRAGMAs. Every reconnect must apply and verify the key again.
		rows, err := conn.Query("PRAGMA cipher_version", nil)
		if err != nil {
			return errors.New("storage: SQLCipher is required")
		}
		values := make([]driver.Value, 1)
		err = rows.Next(values)
		rows.Close()
		if err != nil || values[0] == nil || values[0] == "" {
			return errors.New("storage: SQLCipher is required; build with scripts/sqlcipher-env.sh")
		}
		_, err = conn.Exec("PRAGMA key = \"x'"+hex.EncodeToString(c.key)+"'\"", nil)
		if err != nil {
			return errors.New("storage: could not initialize database encryption")
		}
		_, err = conn.Exec("SELECT count(*) FROM sqlite_master", nil)
		if err != nil {
			return errors.New("storage: database cannot be decrypted; check the keychain or restore a matching backup")
		}
		return nil
	}}
	return d.Open(c.path)
}
func encryptedHandle(path string, key []byte) *sql.DB {
	db := sql.OpenDB(cipherConnector{path: path, key: bytes.Clone(key)})
	db.SetMaxOpenConns(1)
	return db
}

// A crash before rename leaves the original intact; a crash after rename leaves
// the verified ciphertext. Never keep a plaintext backup next to the database.
func encryptLegacy(ctx context.Context, path string, key []byte, checkpoint func(string) error) error {
	step := func(name string) error {
		if checkpoint != nil {
			return checkpoint(name)
		}
		return nil
	}
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) || (err == nil && info.Size() == 0) {
		return nil
	}
	if err != nil {
		return err
	}
	// Verify that this build really supports encryption before opening the source.
	probe := encryptedHandle(InMemory, key)
	err = probe.PingContext(ctx)
	probe.Close()
	if err != nil {
		return err
	}
	target := path + ".encrypting"
	// An interrupted export is disposable: the original is still authoritative.
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		if err = os.Remove(target + suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	source, err := sql.Open(driverName, path)
	if err != nil {
		return err
	}
	source.SetMaxOpenConns(1)
	defer source.Close()
	// Switching out of WAL checkpoints old committed data and refuses a busy
	// database. Hold an exclusive transaction throughout the snapshot export.
	var mode string
	if err = source.QueryRowContext(ctx, "PRAGMA journal_mode=DELETE").Scan(&mode); err != nil || mode != "delete" {
		return errors.New("storage: stop other database users before migration")
	}
	if _, err = source.ExecContext(ctx, "PRAGMA temp_store=MEMORY"); err != nil {
		return err
	}
	if _, err = source.ExecContext(ctx, "PRAGMA locking_mode=EXCLUSIVE"); err != nil {
		return err
	}
	if _, err = source.ExecContext(ctx, "BEGIN EXCLUSIVE"); err != nil {
		return err
	}
	defer source.ExecContext(context.Background(), "ROLLBACK")
	if _, err = source.ExecContext(ctx, "ATTACH DATABASE ? AS encrypted KEY \"x'"+hex.EncodeToString(key)+"'\"", target); err != nil {
		return errors.New("storage: could not create encrypted migration target")
	}
	if _, err = source.ExecContext(ctx, "SELECT sqlcipher_export('encrypted')"); err != nil {
		return errors.New("storage: encrypted database export failed; original retained")
	}
	if err = step("exported"); err != nil {
		return err
	}
	if _, err = source.ExecContext(ctx, "COMMIT"); err != nil {
		return err
	}
	if _, err = source.ExecContext(ctx, "DETACH DATABASE encrypted"); err != nil {
		return err
	}
	check := encryptedHandle(target, key)
	defer check.Close()
	var result string
	if err = check.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&result); err != nil || result != "ok" {
		return errors.New("storage: encrypted database integrity verification failed; original retained")
	}
	rows, err := check.QueryContext(ctx, "PRAGMA cipher_integrity_check")
	if err != nil {
		return errors.New("storage: cipher integrity verification failed")
	}
	damaged := rows.Next()
	rowErr := rows.Err()
	rows.Close()
	if damaged || rowErr != nil {
		return errors.New("storage: encrypted page authentication failed; original retained")
	}
	if err = step("verified"); err != nil {
		return err
	}
	if err = check.Close(); err != nil {
		return err
	}
	if err = os.Chmod(target, 0600); err != nil {
		return err
	}
	f, err := os.OpenFile(target, os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	err = f.Sync()
	f.Close()
	if err != nil {
		return err
	}
	if err = source.Close(); err != nil {
		return err
	}
	if err = step("synced"); err != nil {
		return err
	}
	if err = os.Rename(target, path); err != nil {
		return err
	}
	if err = step("renamed"); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
