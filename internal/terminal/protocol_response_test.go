package terminal

import (
	"bytes"
	"runtime"
	"testing"
)

type protocolPTY struct {
	fakePTY
	input bytes.Buffer
}

func (p *protocolPTY) Write(data []byte) (int, error) { return p.input.Write(data) }

func TestProtocolResponsesCannotBecomeConPTYKeysOrPromptText(t *testing.T) {
	mgr := NewManager(nil, nil)
	pty := &protocolPTY{}
	mt := &ManagedTerminal{info: Info{ID: "t", Status: "running", ControllerClientID: "phone", ActivityState: "done", Title: "Resume"}, pty: pty, ring: newRingBuffer(4096), subs: map[string]*Subscriber{}}
	mgr.sessions["t"] = mt
	replies := []string{"\x1b[1;1R", "\x1b[?62;4;9;22c", "\x1b]10;rgb:e6e6/e8e8/ecec\x1b\\", "\x1b]11;rgb:2828/2c2c/3434\x1b\\"}
	for _, reply := range replies {
		if err := mgr.WriteProtocolResponse("t", "phone", []byte(reply)); err != nil {
			t.Fatal(err)
		}
	}
	if runtime.GOOS == "windows" {
		if pty.input.Len() != 0 {
			t.Fatalf("ConPTY received automatic replies: %q", pty.input.String())
		}
	} else if pty.input.Len() == 0 {
		t.Fatal("Unix PTY lost live browser replies")
	}
	if mt.info.ActivityState != "done" || mt.info.ActivityRevision != 0 || mt.info.Title != "Resume" {
		t.Fatal("query responses changed agent activity/title")
	}
	pty.input.Reset()
	if err := mgr.WriteProtocolResponse("t", "viewer", []byte(replies[0])); err != ErrNotController {
		t.Fatalf("viewer protocol reply: %v", err)
	}
	if pty.input.Len() != 0 {
		t.Fatal("viewer response reached PTY")
	}
	// Intentional Escape, F3 and literal pasted text must remain real input.
	deliberate := "\x1b\x1b[13~ pasted ]11;rgb:2828/2c2c/3434"
	if err := mgr.WriteInput("t", "phone", []byte(deliberate)); err != nil {
		t.Fatal(err)
	}
	if pty.input.String() != deliberate {
		t.Fatalf("user input was modified: %q", pty.input.String())
	}
}
