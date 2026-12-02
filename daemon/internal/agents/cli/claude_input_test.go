package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"
	"time"
)

type inputBuffer struct {
	bytes.Buffer
	closed bool
}

func (b *inputBuffer) Close() error { b.closed = true; return nil }
func TestClaudeIntermediateResultKeepsSteerInputOpen(t *testing.T) {
	b := &inputBuffer{}
	c := newClaudeInput(b)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- c.Steer(ctx, "new instruction") }()
	var uuid string
	for uuid == "" {
		c.mu.Lock()
		if b.Len() > 0 {
			var m struct {
				UUID string `json:"uuid"`
			}
			if err := json.Unmarshal(b.Bytes(), &m); err != nil {
				t.Fatal(err)
			}
			uuid = m.UUID
		}
		c.mu.Unlock()
		select {
		case <-ctx.Done():
			t.Fatal("no input")
		default:
		}
	}
	if c.result([]string{"initial"}) || b.closed {
		t.Fatal("interrupted response closed pending instruction")
	}
	c.receipt(uuid)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if !c.result([]string{uuid}) || !b.closed {
		t.Fatal("last response did not close input")
	}
	if err := c.Steer(ctx, "late"); err == nil {
		t.Fatal("accepted after result")
	}
}
