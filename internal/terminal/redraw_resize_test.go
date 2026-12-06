package terminal

import (
	"testing"
	"time"
)

type trackedResizePTY struct {
	fakePTY
	resizes chan [2]int
}

func (p *trackedResizePTY) Resize(cols, rows int) error {
	p.resizes <- [2]int{cols, rows}
	return nil
}

func TestReconnectRedrawDoesNotUndoPhoneResize(t *testing.T) {
	mgr := NewManager(nil, nil)
	pty := &trackedResizePTY{resizes: make(chan [2]int, 8)}
	mgr.sessions["test"] = &ManagedTerminal{
		info: Info{ID: "test", Status: "running", Cols: 120, Rows: 36},
		pty:  pty, ring: newRingBuffer(4096), subs: map[string]*Subscriber{},
	}
	if _, _, _, _, _, err := mgr.Attach("test", "phone", "mobile", 0, true); err != nil {
		t.Fatal(err)
	}
	select {
	case size := <-pty.resizes:
		if size != [2]int{119, 36} {
			t.Fatalf("unexpected redraw nudge: %v", size)
		}
	case <-time.After(time.Second):
		t.Fatal("redraw did not start")
	}
	if err := mgr.Resize("test", "phone", 42, 70); err != nil {
		t.Fatal(err)
	}
	if size := <-pty.resizes; size != [2]int{42, 70} {
		t.Fatalf("phone fit not applied: %v", size)
	}
	select {
	case size := <-pty.resizes:
		t.Fatalf("delayed redraw overwrote the phone grid: %v", size)
	case <-time.After(150 * time.Millisecond):
	}
	info, _ := mgr.Get("test")
	if info.Cols != 42 || info.Rows != 70 {
		t.Fatalf("unexpected stored dimensions: %dx%d", info.Cols, info.Rows)
	}
}
