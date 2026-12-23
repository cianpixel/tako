package terminal

import (
	"bytes"
	"reflect"
	"strings"
	"testing"
)

func TestTruncatedReplayRestoresApplicationModes(t *testing.T) {
	m := NewManager(nil, nil)
	r := newRingBuffer(64)
	startup := "\x1b[?1000h\x1b[?1003h\x1b[?1006h\x1b[?1049h\x1b[?2004h"
	r.Write([]byte(startup + strings.Repeat("rendering transcript\r\n", 30)))
	mt := &ManagedTerminal{info: Info{ID: "t", Status: "running", Cols: 100, Rows: 30}, pty: &fakePTY{}, ring: r, subs: map[string]*Subscriber{}}
	m.sessions["t"] = mt
	sub, replay, seq, _, _, err := m.Attach("t", "browser", "desktop", 0, false)
	if err != nil {
		t.Fatal(err)
	}
	if sub.ReplayPrefix != "\x1b[?1003h\x1b[?1006h\x1b[?1049h\x1b[?2004h" {
		t.Fatalf("missing evicted modes: %q", sub.ReplayPrefix)
	}
	if len(replay) != 64 || seq != r.baseSeq+64 {
		t.Fatal("emulator prefix changed byte offsets or replay bound")
	}
	// An intact renderer reconnecting inside the retained range already has its
	// mode state; replaying alternate-screen entry would wipe its visible screen.
	resumed, tail, end, _, _, err := m.Attach("t", "browser", "desktop", seq-5, false)
	if err != nil {
		t.Fatal(err)
	}
	if resumed.ReplayPrefix != "" || len(tail) != 5 || end != seq {
		t.Fatal("incremental reconnect reinitialized the emulator")
	}
}

func TestReplayModeCheckpointAtEveryControlBoundary(t *testing.T) {
	for _, output := range []string{
		"\x1b[?1000;1006;1049htext\x1b[?1006lmore",
		"\x1b[?1000h\x1b]0;fake \x1b[?1006h\x07\x1b[?1049h",
		"\x1b[?1000h\x1b_Gfake \x1b[?1006h\x1b\\\x1b[?1049h",
		"\x1b[?1000h\x1bPfake \x1b[?1006h\x1b\\\x1bc\x1b[?1049h",
		"\x1b[?1003;1016;1049l\x1b[?1000;1006;47h",
	} {
		var expected replayModes
		expected.consume([]byte(output))
		for split := 1; split < len(output); split++ {
			r := newRingBuffer(len(output) - split)
			// Consume one byte at a time to cover fragmented control sequences.
			for _, b := range []byte(output) {
				r.Write([]byte{b})
			}
			replay, seq := r.Snapshot(0)
			if !bytes.Equal(replay, []byte(output[split:])) || seq != int64(len(output)) {
				t.Fatal("replay bytes changed")
			}
			var restored replayModes
			restored.consume(append([]byte(r.modes.prefix()), replay...))
			if !reflect.DeepEqual(expected.modes, restored.modes) || expected.state != restored.state {
				t.Fatalf("split %d of %q: got %#v, want %#v", split, output, restored, expected)
			}
		}
	}
}

func TestReplayModeCheckpointUsesEvictionState(t *testing.T) {
	r := newRingBuffer(12)
	r.Write([]byte("\x1b[?1006h" + strings.Repeat("x", 30) + "\x1b[?1006l"))
	if !strings.Contains(r.modes.prefix(), "\x1b[?1006h") {
		t.Fatal("checkpoint used latest modes instead of the replay boundary")
	}
	r.Write(bytes.Repeat([]byte("x"), 12))
	if !strings.Contains(r.modes.prefix(), "\x1b[?1006l") {
		t.Fatal("checkpoint did not track disabled mode")
	}
}
