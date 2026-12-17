package api

import (
	"sync"
	"time"

	"github.com/google/uuid"
)

type EventEnvelope struct {
	Replay    bool   `json:"replay,omitempty"`
	EventID   string `json:"event_id"`
	Sequence  int64  `json:"sequence"`
	Timestamp string `json:"timestamp"`
	Type      string `json:"type"`
	Payload   any    `json:"payload"`
}

type EventBus struct {
	mu      sync.Mutex
	seq     int64
	history []EventEnvelope
	subs    map[string]chan EventEnvelope
}

func NewEventBus() *EventBus {
	return &EventBus{
		subs: make(map[string]chan EventEnvelope),
	}
}

func (b *EventBus) Publish(eventType string, payload any) {
	b.mu.Lock()
	b.seq++
	ev := EventEnvelope{
		EventID:   "evt_" + uuid.NewString()[:8],
		Sequence:  b.seq,
		Timestamp: time.Now().UTC().Format(time.RFC3339),
		Type:      eventType,
		Payload:   payload,
	}
	b.history = append(b.history, ev)
	if len(b.history) > 200 {
		b.history = b.history[len(b.history)-200:]
	}
	for _, ch := range b.subs {
		select {
		case ch <- ev:
		default:
		}
	}
	b.mu.Unlock()
}

func (b *EventBus) Subscribe(afterSeq int64) (string, []EventEnvelope, chan EventEnvelope) {
	b.mu.Lock()
	defer b.mu.Unlock()
	id := uuid.NewString()
	ch := make(chan EventEnvelope, 64)
	b.subs[id] = ch

	var replay []EventEnvelope
	for _, ev := range b.history {
		if ev.Sequence > afterSeq {
			replay = append(replay, ev)
		}
	}
	return id, replay, ch
}

func (b *EventBus) Unsubscribe(id string) {
	b.mu.Lock()
	if ch, ok := b.subs[id]; ok {
		delete(b.subs, id)
		close(ch)
	}
	b.mu.Unlock()
}

func (b *EventBus) hasOtherSubscribers(id string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	for subscriber := range b.subs {
		if subscriber != id {
			return true
		}
	}
	return false
}
