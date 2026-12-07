package terminal

import (
	"context"
	"errors"
	"runtime"
	"testing"
	"time"
)

type attachmentPTY struct {
	fakePTY
	writes  []string
	at      []time.Time
	onWrite func()
}

func (p *attachmentPTY) Write(data []byte) (int, error) {
	p.writes = append(p.writes, string(data))
	p.at = append(p.at, time.Now())
	if p.onWrite != nil {
		p.onWrite()
	}
	return len(data), nil
}
func attachmentManager() (*Manager, *ManagedTerminal, *attachmentPTY) {
	m := NewManager(nil, nil)
	p := &attachmentPTY{}
	mt := &ManagedTerminal{info: Info{ID: "t", Status: "running", ControllerClientID: "phone"}, pty: p}
	m.sessions["t"] = mt
	return m, mt, p
}
func TestAttachmentPastePreservesBurstBoundariesAndTrailingSpace(t *testing.T) {
	m, _, p := attachmentManager()
	chunks := []string{"\x1b[200~C:\\one.png\x1b[201~", "\x1b[200~C:\\two.png\x1b[201~", " "}
	if err := m.WriteAttachmentPaste(context.Background(), "t", "phone", chunks); err != nil {
		t.Fatal(err)
	}
	if len(p.writes) != len(chunks) {
		t.Fatalf("writes: %q", p.writes)
	}
	for i, chunk := range chunks {
		if p.writes[i] != chunk {
			t.Fatalf("write %d changed", i)
		}
		if runtime.GOOS == "windows" && i > 0 && p.at[i].Sub(p.at[i-1]) < attachmentPasteSettle {
			t.Fatal("image bursts merged")
		}
	}
}
func TestAttachmentPasteStopsAfterReclaimOrCancellation(t *testing.T) {
	for _, cancelled := range []bool{false, true} {
		t.Run(map[bool]string{false: "reclaim", true: "cancel"}[cancelled], func(t *testing.T) {
			m, mt, p := attachmentManager()
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			p.onWrite = func() {
				if cancelled {
					cancel()
				} else {
					mt.mu.Lock()
					mt.info.ControllerClientID = "desktop"
					mt.mu.Unlock()
				}
			}
			err := m.WriteAttachmentPaste(ctx, "t", "phone", []string{"\x1b[200~C:\\one.png\x1b[201~", "\x1b[200~C:\\two.png\x1b[201~", " "})
			expected := ErrNotController
			if cancelled {
				expected = context.Canceled
			}
			if !errors.Is(err, expected) || len(p.writes) != 1 {
				t.Fatalf("err=%v writes=%q", err, p.writes)
			}
		})
	}
}
