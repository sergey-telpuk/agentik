package identity

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"path/filepath"
)

// DatabaseKey keeps a separate random database key in the OS secure store.
// allowCreate must be false for an existing encrypted database: a lost key is
// an error, never permission to replace data or generate a new identity.
func DatabaseKey(dir string, allowCreate bool) ([]byte, error) {
	return databaseKey(systemSecrets{service: "com.agentik.database"}, dir, allowCreate)
}

func databaseKey(backend secretBackend, dir string, allowCreate bool) ([]byte, error) {
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256([]byte(filepath.Clean(absolute)))
	account := hex.EncodeToString(digest[:])
	key, err := backend.get(account)
	if errors.Is(err, ErrNotFound) {
		if !allowCreate {
			return nil, errors.New("storage: database key is missing; restore the system keychain, do not reset device access")
		}
		key = make([]byte, 32)
		if _, err = rand.Read(key); err != nil {
			return nil, err
		}
		if err = backend.put(account, key); err != nil {
			return nil, err
		}
		verified, e := backend.get(account)
		if e != nil || !bytes.Equal(key, verified) {
			return nil, errors.New("storage: database key write could not be verified")
		}
	} else if err != nil {
		return nil, err
	}
	if len(key) != 32 {
		return nil, errors.New("storage: invalid database key in system keychain")
	}
	return key, nil
}
