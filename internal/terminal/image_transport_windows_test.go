//go:build windows && bundled_conpty

package terminal

import (
	"bytes"
	"encoding/base64"
	"io"
	"testing"
	"time"
)

// A browser renderer alone is insufficient: Windows ConPTY must also preserve
// the graphics escape sequence emitted by a console application.
func TestConPTYPreservesSixelOutput(t *testing.T) {
	sequence := "\x1bPq\"1;1;12;6#0;2;100;0;0!12~\x1b\\"
	testConPTYGraphicsOutput(t, sequence)
}

func TestConPTYPreservesKittyOutput(t *testing.T) {
	testConPTYGraphicsOutput(t, "\x1b_Ga=q,i=1,f=100;AAAA\x1b\\")
}

func testConPTYGraphicsOutput(t *testing.T, sequence string) {
	t.Helper()
	command := `[Console]::Write([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('` + base64.StdEncoding.EncodeToString([]byte(sequence)) + `')))`
	process, err := startPlatformPTY("powershell", command, "", terminalEnvironment(nil), 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	defer process.Close()
	done := make(chan bool, 1)
	go func() {
		var output []byte
		buffer := make([]byte, 4096)
		for {
			n, err := process.Read(buffer)
			output = append(output, buffer[:n]...)
			if bytes.Contains(output, []byte(sequence)) {
				done <- true
				return
			}
			if err != nil {
				if err != io.EOF {
					t.Logf("read: %v", err)
				}
				done <- false
				return
			}
		}
	}()
	select {
	case found := <-done:
		if !found {
			t.Fatal("ConPTY did not preserve graphics output")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for graphics output through ConPTY")
	}
}
