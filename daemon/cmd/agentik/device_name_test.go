package main

import (
	"testing"
)

func TestDeviceNameSurvivesReloadAndCanReturnToDefault(t *testing.T) {
	dir := t.TempDir()
	s, err := loadDeviceSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	original := s.displayName()
	if original != "Agentik" || len(s.UUID) != 36 {
		t.Fatal(original)
	}
	if err := s.save("Work Mac"); err != nil {
		t.Fatal(err)
	}
	again, err := loadDeviceSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	if again.displayName() != "Work Mac" {
		t.Fatal(again.displayName())
	}
	if err := again.save(""); err != nil {
		t.Fatal(err)
	}
	if again.displayName() != original || again.UUID != s.UUID {
		t.Fatal("default name or internal UUID changed")
	}
	if err := again.save("name\nreset-access"); err == nil {
		t.Fatal("accepted control characters")
	}
	if again.displayName() != original {
		t.Fatal("invalid name changed settings")
	}
}
