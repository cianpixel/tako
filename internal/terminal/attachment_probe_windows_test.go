//go:build windows

package terminal

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// Opt-in diagnostic: starts an isolated CLI, edits its draft, never submits.
func TestAttachmentCLIProbe(t *testing.T) {
	if os.Getenv("TAKO_ATTACHMENT_PROBE") != "1" {
		t.Skip("manual CLI probe")
	}
	cwd, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	imagePath := filepath.Join(t.TempDir(), "attachment.png")
	f, err := os.Create(imagePath)
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(f, image.NewRGBA(image.Rect(0, 0, 4, 4))); err != nil {
		f.Close()
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	p, err := startPlatformPTY("powershell", "codex --no-alt-screen --dangerously-bypass-approvals-and-sandbox -c check_for_update_on_startup=false", cwd, terminalEnvironment(nil), 120, 38)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	var mu sync.Mutex
	var output []byte
	go func() {
		b := make([]byte, 32768)
		for {
			n, e := p.Read(b)
			mu.Lock()
			output = append(output, b[:n]...)
			mu.Unlock()
			if e != nil {
				return
			}
		}
	}()
	time.Sleep(8 * time.Second)
	frame := "\x1b[200~\"" + imagePath + "\"\x1b[201~"
	mgr := NewManager(nil, nil)
	mgr.sessions["probe"] = &ManagedTerminal{info: Info{ID: "probe", Status: "running", ControllerClientID: "probe"}, pty: p}
	if err := mgr.WriteAttachmentPaste(context.Background(), "probe", "probe", []string{frame, frame, " "}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(3 * time.Second)
	mu.Lock()
	captured := append([]byte(nil), output...)
	mu.Unlock()
	if !bytes.Contains(captured, []byte("[Image #1]")) || !bytes.Contains(captured, []byte("[Image #2]")) {
		t.Fatalf("actual Codex CLI did not attach both images: %q", captured)
	}
}
