package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode"
)

type deviceSettings struct {
	mu   sync.RWMutex
	path string
	UUID string `json:"uuid"`
	Name string `json:"name"`
}

func loadDeviceSettings(dir string) (*deviceSettings, error) {
	s := &deviceSettings{path: filepath.Join(dir, "desktop-settings.json")}
	data, err := os.ReadFile(s.path)
	if err == nil {
		if err := json.Unmarshal(data, s); err != nil {
			return nil, fmt.Errorf("read device settings: %w", err)
		}
		if s.UUID == "" {
			return nil, errors.New("device settings have no UUID")
		}
		return s, nil
	}
	if !os.IsNotExist(err) {
		return nil, err
	}
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}
	id[6] = (id[6] & 0x0f) | 0x40
	id[8] = (id[8] & 0x3f) | 0x80
	s.UUID = fmt.Sprintf("%x-%x-%x-%x-%x", id[0:4], id[4:6], id[6:8], id[8:10], id[10:16])
	return s, s.save("")
}
func (s *deviceSettings) displayName() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.Name != "" {
		return s.Name
	}
	return "Agentik " + s.UUID
}
func (s *deviceSettings) save(name string) error {
	name = strings.TrimSpace(name)
	if len([]rune(name)) > 80 || strings.ContainsFunc(name, unicode.IsControl) {
		return errors.New("name must contain at most 80 characters and no control characters")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	data, err := json.Marshal(struct {
		UUID string `json:"uuid"`
		Name string `json:"name"`
	}{s.UUID, name})
	if err != nil {
		return err
	}
	if err := os.WriteFile(s.path+".tmp", data, 0600); err != nil {
		return err
	}
	if err := os.Rename(s.path+".tmp", s.path); err != nil {
		return err
	}
	s.Name = name
	return nil
}
