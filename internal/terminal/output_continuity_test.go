package terminal

import (
	"bytes"
	"testing"
	"time"
)

type outputReaderPTY struct {
	fakePTY
	source *bytes.Reader
}

func (p *outputReaderPTY) Read(data []byte) (int, error) { return p.source.Read(data) }

func TestSlowPhoneCannotStallPTYOrHideOutputGap(t *testing.T) {
	// More than three pump batches. The blocked phone can retain just one;
	// another subscriber must still receive every byte without stalling the PTY.
	payload := bytes.Repeat([]byte("live-output\n"), 12000)
	m := NewManager(nil, nil)
	slow := &Subscriber{Out: make(chan []byte, 1), Ctrl: make(chan ControlEvent, 16)}
	healthy := &Subscriber{Out: make(chan []byte, 32), Ctrl: make(chan ControlEvent, 16)}
	mt := &ManagedTerminal{info: Info{ID: "t", Status: "running"}, pty: &outputReaderPTY{source: bytes.NewReader(payload)}, ring: newRingBuffer(len(payload)), subs: map[string]*Subscriber{"phone": slow, "desktop": healthy}}
	m.sessions["t"] = mt
	done := make(chan struct{})
	go func() { m.pumpOutput(mt); close(done) }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("slow phone stalled PC output")
	}
	if !slow.NeedsReplay() || healthy.NeedsReplay() {
		t.Fatal("gap detection did not distinguish slow and healthy subscribers")
	}
	sawGap := false
	for len(slow.Ctrl) > 0 {
		if (<-slow.Ctrl).Type == "output_gap" {
			sawGap = true
		}
	}
	if !sawGap {
		t.Fatal("slow phone was not told to replay")
	}
	var live []byte
	for len(healthy.Out) > 0 {
		live = append(live, (<-healthy.Out)...)
	}
	if !bytes.Equal(live, payload) {
		t.Fatal("healthy desktop lost output")
	}
	prefix := <-slow.Out
	replay, _ := mt.ring.Snapshot(int64(len(prefix)))
	if !bytes.Equal(append(prefix, replay...), payload) {
		t.Fatal("replay did not recover the contiguous output after the phone gap")
	}
}
