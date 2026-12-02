package cli

import (
	"github.com/sergey-telpuk/agentik/daemon/internal/agents/codex"
	"testing"
)

func TestClaudePartialTextAndSnapshot(t *testing.T) {
	s := chatStream{agent: "claude"}
	var events []codex.Event
	emit := func(e codex.Event) { events = append(events, e) }
	for _, raw := range []string{
		`{"type":"stream_event","event":{"type":"message_start","message":{"id":"m1"}}}`,
		`{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"thinking"}}}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"private"}}}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello "}}}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"world"}}}`,
		`{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"Hello world"}]}}`,
	} {
		s.accept([]byte(raw), emit)
	}
	if len(events) != 4 || events[0].Payload["label"] != "Thinking…" || events[1].Text != "Hello " || events[2].Text != "world" || events[3].Kind != codex.EventItem || events[3].Payload["item_id"] != "m1" {
		t.Fatalf("unexpected events: %+v", events)
	}
}

func TestCursorDoesNotDuplicateBufferedAndFinalFlushes(t *testing.T) {
	s := chatStream{agent: "cursor-agent"}
	var text string
	emit := func(e codex.Event) { text += e.Text }
	for _, raw := range []string{
		`{"type":"assistant","timestamp_ms":1,"message":{"content":[{"type":"text","text":"Hello "}]}}`,
		`{"type":"assistant","timestamp_ms":2,"message":{"content":[{"type":"text","text":"world"}]}}`,
		`{"type":"assistant","timestamp_ms":2,"model_call_id":"call","message":{"content":[{"type":"text","text":"Hello world"}]}}`,
		`{"type":"assistant","message":{"content":[{"type":"text","text":"Hello world"}]}}`,
	} {
		s.accept([]byte(raw), emit)
	}
	if text != "Hello world" {
		t.Fatal(text)
	}
}
