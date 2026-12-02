package storage

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func testKey(_ string, _ bool) ([]byte, error) { return bytes.Repeat([]byte{0x42}, 32), nil }

func TestEncryptedMigrationAndReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agentik.db")
	plain, err := Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	const secret = "private-history-and-folder-marker-73a8"
	if _, err = plain.SQL().Exec(`CREATE TABLE migration_fixture (id INTEGER PRIMARY KEY, content TEXT); INSERT INTO migration_fixture VALUES (1, ?)`, secret); err != nil {
		t.Fatal(err)
	}
	if _, err = plain.SQL().Exec(`INSERT INTO trusted_clients(noise_public_key,telegram_user_id,label,paired_at) VALUES (?,123,'my phone',100)`, bytes.Repeat([]byte{7}, 32)); err != nil {
		t.Fatal(err)
	}
	version, _ := plain.SchemaVersion(t.Context())
	plain.Close()
	// Simulate an interrupted export; its partial contents must not be used.
	os.WriteFile(path+".encrypting", []byte("incomplete"), 0600)
	db, err := OpenEncrypted(t.Context(), path, testKey)
	if err != nil {
		t.Fatal(err)
	}
	var versionText string
	if err = db.SQL().QueryRow("PRAGMA cipher_version").Scan(&versionText); err != nil || versionText != "4.21.0 community" && versionText != "4.21.0" {
		t.Fatalf("unexpected cipher: %s %v", versionText, err)
	}
	var pairingKey []byte
	if err = db.SQL().QueryRow("SELECT noise_public_key FROM trusted_clients WHERE telegram_user_id=123 AND revoked_at IS NULL").Scan(&pairingKey); err != nil || !bytes.Equal(pairingKey, bytes.Repeat([]byte{7}, 32)) {
		t.Fatal("pairing changed", err)
	}
	var content string
	if err = db.SQL().QueryRow(`SELECT content FROM migration_fixture WHERE id=1`).Scan(&content); err != nil || content != secret {
		t.Fatalf("migration lost data: %v", err)
	}
	got, _ := db.SchemaVersion(t.Context())
	if got != version {
		t.Fatal("migration version changed")
	}
	if _, err = OpenEncrypted(t.Context(), path, testKey); err == nil {
		t.Fatal("second daemon admitted")
	}
	if _, err = db.SQL().Exec(`INSERT INTO migration_fixture VALUES (2, ?)`, secret); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		raw, e := os.ReadFile(path + suffix)
		if e != nil && !os.IsNotExist(e) {
			t.Fatal(e)
		}
		if bytes.Contains(raw, []byte(secret)) {
			t.Fatalf("plaintext in %s", suffix)
		}
	}
	if _, err = db.SQL().Exec("VACUUM"); err != nil {
		t.Fatal(err)
	}
	db.Close()
	wrong := func(string, bool) ([]byte, error) { return bytes.Repeat([]byte{1}, 32), nil }
	if bad, e := OpenEncrypted(t.Context(), path, wrong); e == nil {
		bad.Close()
		t.Fatal("wrong key accepted")
	}
	db, err = OpenEncrypted(t.Context(), path, func(dir string, allow bool) ([]byte, error) {
		if allow {
			t.Fatal("encrypted database allowed replacement key")
		}
		return testKey(dir, allow)
	})
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
}

func TestEncryptedFreshAndMissingKey(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agentik.db")
	db, err := OpenEncrypted(t.Context(), path, testKey)
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	plain, err := Open(t.Context(), path)
	if err == nil {
		plain.Close()
		t.Fatal("ordinary SQLite read encrypted database")
	}
}

func TestInterruptedEncryptionRecovery(t *testing.T) {
	for _, phase := range []string{"exported", "verified", "synced", "renamed"} {
		t.Run(phase, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "agentik.db")
			original, err := Open(t.Context(), path)
			if err != nil {
				t.Fatal(err)
			}
			original.SQL().Exec("CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('preserved')")
			original.Close()
			key, _ := testKey("", true)
			injected := errors.New("simulated interruption")
			err = encryptLegacy(t.Context(), path, key, func(step string) error {
				if step == phase {
					return injected
				}
				return nil
			})
			if !errors.Is(err, injected) {
				t.Fatalf("checkpoint %s: %v", phase, err)
			}
			recovered, err := OpenEncrypted(t.Context(), path, testKey)
			if err != nil {
				t.Fatal(err)
			}
			defer recovered.Close()
			var value string
			if err = recovered.SQL().QueryRow("SELECT value FROM fixture").Scan(&value); err != nil || value != "preserved" {
				t.Fatal("recovery lost data", err)
			}
		})
	}
}
