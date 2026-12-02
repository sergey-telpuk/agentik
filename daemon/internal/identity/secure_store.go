package identity

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type secretBackend interface {
	get(string) ([]byte, error)
	put(string, []byte) error
}

// SecureStore migrates legacy file identities without changing either key.
// A public marker prevents silently creating new keys if the keychain is lost.
type SecureStore struct {
	legacy  *Store
	backend secretBackend
}

func NewSecureStore(dir string) (*SecureStore, error) {
	legacy, err := NewStore(dir)
	if err != nil {
		return nil, err
	}
	return &SecureStore{legacy: legacy, backend: systemSecrets{}}, nil
}
func (s *SecureStore) Dir() string { return s.legacy.Dir() }
func (s *SecureStore) LoadOrCreate() (*Identity, bool, error) {
	absolute, err := filepath.Abs(s.Dir())
	if err != nil {
		return nil, false, err
	}
	accountHash := sha256.Sum256([]byte(filepath.Clean(absolute)))
	account := hex.EncodeToString(accountHash[:])
	marker := filepath.Join(s.Dir(), "identity.secure")
	expected, markerErr := os.ReadFile(marker)
	if markerErr != nil && !errors.Is(markerErr, os.ErrNotExist) {
		return nil, false, markerErr
	}
	legacy, legacyErr := s.legacy.Load()
	if legacyErr != nil && !errors.Is(legacyErr, ErrNotFound) {
		return nil, false, legacyErr
	}
	raw, err := s.backend.get(account)
	created := false
	if errors.Is(err, ErrNotFound) {
		if markerErr == nil {
			return nil, false, errors.New("identity: system keychain entry is missing; restore it rather than resetting device access")
		}
		id := legacy
		if id == nil {
			id, err = Generate()
			if err != nil {
				return nil, false, err
			}
			created = true
		}
		seed, scalar := id.Seeds()
		raw = append(append([]byte(nil), seed...), scalar...)
		if err := s.backend.put(account, raw); err != nil {
			return nil, false, err
		}
		verified, err := s.backend.get(account)
		if err != nil || !bytes.Equal(raw, verified) {
			return nil, false, errors.New("identity: keychain write could not be verified; legacy identity was kept")
		}
	} else if err != nil {
		return nil, false, err
	}
	if len(raw) != 64 {
		return nil, false, errors.New("identity: invalid system keychain identity")
	}
	id, err := FromSeeds(raw[:32], raw[32:])
	if err != nil {
		return nil, false, err
	}
	if legacy != nil && !bytes.Equal(legacy.DeviceID(), id.DeviceID()) {
		return nil, false, errors.New("identity: legacy and system keychain identities disagree")
	}
	if legacy != nil && !bytes.Equal(legacy.NoisePublicKey(), id.NoisePublicKey()) {
		return nil, false, errors.New("identity: legacy and system keychain Noise keys disagree")
	}
	public := []byte(id.DeviceIDString())
	if markerErr == nil && !bytes.Equal(expected, public) {
		return nil, false, errors.New("identity: system keychain identity does not match this computer")
	}
	if err := os.MkdirAll(s.Dir(), dirMode); err != nil {
		return nil, false, err
	}
	// Sync the non-secret recovery marker before deleting the legacy secret.
	f, err := os.CreateTemp(s.Dir(), ".identity-marker-*")
	if err != nil {
		return nil, false, err
	}
	defer os.Remove(f.Name())
	_, writeErr := f.Write(public)
	syncErr := f.Sync()
	closeErr := f.Close()
	if err := errors.Join(writeErr, syncErr, closeErr); err != nil {
		return nil, false, err
	}
	if err := os.Rename(f.Name(), marker); err != nil {
		return nil, false, err
	}
	if dir, err := os.Open(s.Dir()); err == nil {
		syncErr := dir.Sync()
		dir.Close()
		if syncErr != nil {
			return nil, false, syncErr
		}
	} else {
		return nil, false, err
	}
	if legacy != nil {
		if err := os.Remove(s.legacy.path()); err != nil {
			return nil, false, fmt.Errorf("identity: remove migrated plaintext file: %w", err)
		}
	}
	return id, created, nil
}

type systemSecrets struct{ service string }

func (s systemSecrets) name() string {
	if s.service != "" {
		return s.service
	}
	return keychainService
}

const keychainService = "com.agentik.identity"

func (s systemSecrets) get(account string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.CommandContext(ctx, "/usr/bin/security", "find-generic-password", "-s", s.name(), "-a", account, "-w")
	case "linux":
		cmd = exec.CommandContext(ctx, "secret-tool", "lookup", "service", s.name(), "account", account)
	default:
		return nil, errors.New("identity: no supported system secret store")
	}
	var diagnostic bytes.Buffer
	cmd.Stderr = &diagnostic
	output, err := cmd.Output()
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && ((runtime.GOOS == "darwin" && exit.ExitCode() == 44) || (runtime.GOOS == "linux" && exit.ExitCode() == 1 && diagnostic.Len() == 0)) {
			return nil, ErrNotFound
		}
		return nil, errors.New("identity: cannot read system keychain; unlock it and ensure Secret Service/secret-tool is installed on Linux")
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(output)))
	if err != nil {
		return nil, errors.New("identity: corrupt system keychain entry")
	}
	return raw, nil
}
func (s systemSecrets) put(account string, raw []byte) error {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	encoded := base64.StdEncoding.EncodeToString(raw)
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		// Interactive command mode reads the secret from a pipe, never process argv.
		// account and encoded are hex/base64, so neither can inject a command.
		cmd = exec.CommandContext(ctx, "/usr/bin/security", "-i")
		cmd.Stdin = strings.NewReader("add-generic-password -s " + s.name() + " -a " + account + " -w " + encoded + "\n")
	case "linux":
		cmd = exec.CommandContext(ctx, "secret-tool", "store", "--label=Agentik computer identity", "service", s.name(), "account", account)
		cmd.Stdin = strings.NewReader(encoded)
	default:
		return errors.New("identity: no supported system secret store")
	}
	// Never surface command output: interactive tools may echo their input.
	if err := cmd.Run(); err != nil {
		return errors.New("identity: cannot save system keychain entry; unlock the keychain and retry")
	}
	return nil
}
