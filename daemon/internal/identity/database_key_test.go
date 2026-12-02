package identity

import (
	"bytes"
	"errors"
	"testing"
)

func TestDatabaseKeyLifecycle(t *testing.T) {
	backend := &memorySecrets{}
	dir := t.TempDir()
	first, err := databaseKey(backend, dir, true)
	if err != nil || len(first) != 32 {
		t.Fatal(err)
	}
	second, err := databaseKey(backend, dir, false)
	if err != nil || !bytes.Equal(first, second) || backend.writes != 1 {
		t.Fatal("database key changed", err)
	}
	backend.value = nil
	if _, err = databaseKey(backend, dir, false); err == nil || backend.writes != 1 {
		t.Fatal("missing database key silently replaced")
	}
	backend.readErr = errors.New("locked")
	if _, err = databaseKey(backend, dir, true); err == nil || backend.writes != 1 {
		t.Fatal("locked keychain bypassed")
	}
}
