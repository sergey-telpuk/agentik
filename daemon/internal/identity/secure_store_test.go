package identity

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

type memorySecrets struct {
	value             []byte
	readErr, writeErr error
	writes            int
}

func (m *memorySecrets) get(string) ([]byte, error) {
	if m.readErr != nil {
		return nil, m.readErr
	}
	if m.value == nil {
		return nil, ErrNotFound
	}
	return append([]byte(nil), m.value...), nil
}
func (m *memorySecrets) put(_ string, value []byte) error {
	m.writes++
	if m.writeErr != nil {
		return m.writeErr
	}
	m.value = append([]byte(nil), value...)
	return nil
}
func TestSecureStoreMigratesAndPreservesBothKeys(t *testing.T) {
	legacy, _ := NewStore(t.TempDir())
	original, _, err := legacy.LoadOrCreate()
	if err != nil {
		t.Fatal(err)
	}
	backend := &memorySecrets{}
	secure := &SecureStore{legacy: legacy, backend: backend}
	got, created, err := secure.LoadOrCreate()
	if err != nil || created {
		t.Fatalf("migration: created=%v err=%v", created, err)
	}
	if !bytes.Equal(got.DeviceID(), original.DeviceID()) || !bytes.Equal(got.NoisePublicKey(), original.NoisePublicKey()) {
		t.Fatal("keys changed")
	}
	if _, err := os.Stat(legacy.path()); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("plaintext remains")
	}
	got, created, err = secure.LoadOrCreate()
	if err != nil || created || !bytes.Equal(got.DeviceID(), original.DeviceID()) {
		t.Fatal("restart changed identity", err)
	}
	backend.value = nil
	if _, _, err := secure.LoadOrCreate(); err == nil {
		t.Fatal("lost keychain silently regenerated identity")
	}
	if backend.writes != 1 {
		t.Fatal("unexpected keychain write")
	}
}
func TestSecureStoreKeepsLegacyOnLockedOrFailedStore(t *testing.T) {
	for _, failure := range []string{"read", "write"} {
		t.Run(failure, func(t *testing.T) {
			legacy, _ := NewStore(t.TempDir())
			_, _, _ = legacy.LoadOrCreate()
			before, _ := os.ReadFile(legacy.path())
			backend := &memorySecrets{}
			if failure == "read" {
				backend.readErr = errors.New("locked")
			} else {
				backend.writeErr = errors.New("locked")
			}
			if _, _, err := (&SecureStore{legacy: legacy, backend: backend}).LoadOrCreate(); err == nil {
				t.Fatal("accepted failed storage")
			}
			after, _ := os.ReadFile(legacy.path())
			if !bytes.Equal(before, after) {
				t.Fatal("legacy identity changed")
			}
		})
	}
}
func TestSecureStoreNewIdentityHasNoPlaintextFile(t *testing.T) {
	legacy, _ := NewStore(t.TempDir())
	secure := &SecureStore{legacy: legacy, backend: &memorySecrets{}}
	id, created, err := secure.LoadOrCreate()
	if err != nil || !created {
		t.Fatal("create", err)
	}
	files, _ := os.ReadDir(legacy.Dir())
	if len(files) != 1 || files[0].Name() != "identity.secure" {
		t.Fatalf("unexpected files: %v", files)
	}
	marker, _ := os.ReadFile(filepath.Join(legacy.Dir(), "identity.secure"))
	if string(marker) != id.DeviceIDString() {
		t.Fatal("marker contains unexpected data")
	}
}
