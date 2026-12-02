package cli

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"sync"
)

// One writer owns stdin, including permissions and steering messages. Results
// acknowledge UUIDs, so an interrupted result cannot close a pending follow-up.
type claudeInput struct {
	mu      sync.Mutex
	stdin   io.WriteCloser
	encoder *json.Encoder
	closed  bool
	pending map[string]chan error
}

func newClaudeInput(stdin io.WriteCloser) *claudeInput {
	return &claudeInput{stdin: stdin, encoder: json.NewEncoder(stdin), pending: make(map[string]chan error)}
}
func (c *claudeInput) Encode(v any) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return io.ErrClosedPipe
	}
	return c.encoder.Encode(v)
}
func (c *claudeInput) Steer(ctx context.Context, prompt string) error {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return err
	}
	id[6] = (id[6] & 15) | 64
	id[8] = (id[8] & 63) | 128
	uuid := fmt.Sprintf("%x-%x-%x-%x-%x", id[0:4], id[4:6], id[6:8], id[8:10], id[10:16])
	ack := make(chan error, 1)
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return io.ErrClosedPipe
	}
	if ctx.Err() != nil {
		c.mu.Unlock()
		return ctx.Err()
	}
	c.pending[uuid] = ack
	// No human origin: interrupt active work rather than silently moving tools
	// into the background. The normal permission handler still applies.
	err := c.encoder.Encode(map[string]any{"type": "user", "uuid": uuid, "message": map[string]any{"role": "user", "content": prompt}, "parent_tool_use_id": nil, "priority": "now", "client_composed": true})
	if err != nil {
		delete(c.pending, uuid)
	}
	c.mu.Unlock()
	if err != nil {
		return err
	}
	select {
	case err := <-ack:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}
func (c *claudeInput) receipt(uuid string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if ch := c.pending[uuid]; ch != nil {
		select {
		case ch <- nil:
		default:
		}
	}
}
func (c *claudeInput) result(uuids []string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, id := range uuids {
		if ch := c.pending[id]; ch != nil {
			select {
			case ch <- nil:
			default:
			}
			delete(c.pending, id)
		}
	}
	if len(c.pending) > 0 {
		return false
	}
	c.closed = true
	_ = c.stdin.Close()
	return true
}
func (c *claudeInput) close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closed = true
	_ = c.stdin.Close()
	for id, ch := range c.pending {
		select {
		case ch <- io.ErrClosedPipe:
		default:
		}
		delete(c.pending, id)
	}
}
