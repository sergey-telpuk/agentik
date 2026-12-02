package cli

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/sergey-telpuk/agentik/daemon/internal/agents/codex"
)

// Only public text deltas and activity metadata are forwarded. Thinking/signature
// blocks are never treated as answer text. Provider snapshots must not duplicate
// already streamed text.
type chatStream struct {
	agent         string
	message       string
	sequence      int
	streamed      map[string]bool
	cursorPartial bool
}

func (s *chatStream) accept(raw []byte, emit func(codex.Event)) {
	if emit == nil {
		return
	}
	var m struct {
		Type      string `json:"type"`
		Timestamp *int64 `json:"timestamp_ms"`
		ModelCall string `json:"model_call_id"`
		Message   struct {
			ID      string `json:"id"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"message"`
		Event struct {
			Type    string `json:"type"`
			Message struct {
				ID string `json:"id"`
			} `json:"message"`
			Block struct {
				Type string `json:"type"`
				Name string `json:"name"`
			} `json:"content_block"`
			Delta struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"delta"`
		} `json:"event"`
	}
	if json.Unmarshal(raw, &m) != nil {
		return
	}
	if s.streamed == nil {
		s.streamed = make(map[string]bool)
	}
	if s.message == "" {
		s.message = "response-0"
	}
	if m.Type == "stream_event" && s.agent == "claude" {
		switch m.Event.Type {
		case "message_start":
			s.sequence++
			s.message = m.Event.Message.ID
			if s.message == "" {
				s.message = fmt.Sprintf("response-%d", s.sequence)
			}
		case "content_block_start":
			label := ""
			if m.Event.Block.Type == "thinking" {
				label = "Thinking…"
			}
			if m.Event.Block.Type == "tool_use" {
				label = "Using " + m.Event.Block.Name
			}
			if label != "" {
				emit(codex.Event{Kind: codex.EventItem, Payload: map[string]any{"item_type": "activity", "label": label}})
			}
		case "content_block_delta":
			if m.Event.Delta.Type == "text_delta" && m.Event.Delta.Text != "" {
				s.streamed[s.message] = true
				emit(codex.Event{Kind: codex.EventDelta, Text: m.Event.Delta.Text, Payload: map[string]any{"item_id": s.message, "text": m.Event.Delta.Text}})
			}
		}
		return
	}
	if m.Type != "assistant" {
		return
	}
	var text strings.Builder
	for _, part := range m.Message.Content {
		if part.Type == "text" {
			text.WriteString(part.Text)
		}
	}
	body := text.String()
	if body == "" {
		return
	}
	if s.agent != "claude" {
		// Cursor documents timestamp-only frames as deltas; the other two forms
		// are duplicate buffered/final flushes once partial streaming has begun.
		if m.ModelCall != "" {
			return
		}
		if m.Timestamp != nil {
			s.cursorPartial = true
		} else if s.cursorPartial {
			return
		}
		emit(codex.Event{Kind: codex.EventDelta, Text: body, Payload: map[string]any{"item_id": "cursor-response", "text": body}})
		return
	}
	id := m.Message.ID
	if id == "" {
		id = s.message
	}
	if s.streamed[id] {
		emit(codex.Event{Kind: codex.EventItem, Text: body, Payload: map[string]any{"item_type": "agentMessage", "item_id": id, "text": body}})
	} else {
		emit(codex.Event{Kind: codex.EventDelta, Text: body, Payload: map[string]any{"item_id": id, "text": body}})
	}
}
