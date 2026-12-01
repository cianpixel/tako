package terminal

import (
	"bytes"
	"encoding/base64"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func testPTYCommand(windowsScript, unixScript string) (string, string) {
	if runtime.GOOS != "windows" {
		return "/bin/sh", unixScript
	}
	encoded := base64.StdEncoding.EncodeToString([]byte(windowsScript))
	return "powershell", `Invoke-Expression ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('` + encoded + `')))`
}

func readPTYToEOF(t *testing.T, process PTYProcess) []byte {
	t.Helper()
	type result struct {
		data []byte
		err  error
	}
	done := make(chan result, 1)
	go func() {
		data, err := io.ReadAll(process)
		done <- result{data, err}
	}()
	select {
	case got := <-done:
		if got.err != nil {
			t.Fatalf("read PTY: %v", got.err)
		}
		return got.data
	case <-time.After(15 * time.Second):
		t.Fatal("PTY output did not reach EOF")
		return nil
	}
}

func TestPTYExitDrainsOutputAndPreservesContext(t *testing.T) {
	cwd := filepath.Join(t.TempDir(), "working directory")
	if err := os.Mkdir(cwd, 0o700); err != nil {
		t.Fatal(err)
	}
	testPTYExitDrainsOutputAndPreservesContext(t, cwd)
}

func testPTYExitDrainsOutputAndPreservesContext(t *testing.T, cwd string) {
	t.Helper()
	shell, command := testPTYCommand(
		`[Console]::Write('VALUE:' + $env:TAKO_TEST_VALUE + '|CWD:' + (Get-Location).Path + '|FINAL:Tiếng Việt'); exit 7`,
		`printf 'VALUE:%s|CWD:%s|FINAL:Tiếng Việt' "$TAKO_TEST_VALUE" "$PWD"; exit 7`,
	)
	t.Setenv("TAKO_TEST_VALUE", "custom value")
	process, err := startPlatformPTY(shell, command, cwd, terminalEnvironment(nil), 90, 28)
	if err != nil {
		t.Fatal(err)
	}
	defer process.Close()
	output := readPTYToEOF(t, process)
	for _, expected := range []string{"VALUE:custom value", "FINAL:Tiếng Việt"} {
		if !bytes.Contains(output, []byte(expected)) {
			t.Fatalf("missing %q in %q", expected, output)
		}
	}
	_, cwdAndFinal, hasCWD := bytes.Cut(output, []byte("|CWD:"))
	reportedCWD, _, hasFinal := bytes.Cut(cwdAndFinal, []byte("|FINAL:"))
	if !hasCWD || !hasFinal {
		t.Fatalf("missing working directory in %q", output)
	}
	expectedDir, err := os.Stat(cwd)
	if err != nil {
		t.Fatal(err)
	}
	actualDir, err := os.Stat(string(reportedCWD))
	if err != nil {
		t.Fatalf("stat reported working directory %q: %v", reportedCWD, err)
	}
	// Windows shells may expand 8.3 aliases (RUNNER~1 -> runneradmin).
	// Compare directory identity so spelling changes pass, but a wrong cwd fails.
	if !os.SameFile(expectedDir, actualDir) {
		t.Fatalf("working directory = %q; want the same directory as %q", reportedCWD, cwd)
	}
	for i := 0; i < 2; i++ {
		if code, err := process.Wait(); err != nil || code != 7 {
			t.Fatalf("Wait = %d, %v; want 7, nil", code, err)
		}
	}
	for i := 0; i < 2; i++ {
		if err := process.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
	}
}

func TestPTYResizeAndInput(t *testing.T) {
	shell, command := testPTYCommand(
		`$line = [Console]::ReadLine(); [Console]::Write('REPLY:' + $line); exit 0`,
		`read line; printf 'REPLY:%s' "$line"; exit 0`,
	)
	process, err := startPlatformPTY(shell, command, "", terminalEnvironment(nil), 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	defer process.Close()
	if err := process.Resize(110, 33); err != nil {
		t.Fatal(err)
	}
	if _, err := process.Write([]byte("ping\r\n")); err != nil {
		t.Fatal(err)
	}
	output := readPTYToEOF(t, process)
	if !strings.Contains(string(output), "REPLY:ping") {
		t.Fatalf("unexpected echo: %q", output)
	}
	if code, err := process.Wait(); code != 0 || err != nil {
		t.Fatalf("Wait = %d, %v", code, err)
	}
}

func TestPTYExitDrainsLargeOutput(t *testing.T) {
	shell, command := testPTYCommand(
		`[Console]::Write(('x' * 262144)); [Console]::Write('<FINAL-OUTPUT>'); exit 0`,
		`i=0; while [ "$i" -lt 4096 ]; do printf 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'; i=$((i+1)); done; printf '<FINAL-OUTPUT>'; exit 0`,
	)
	process, err := startPlatformPTY(shell, command, "", terminalEnvironment(nil), 120, 36)
	if err != nil {
		t.Fatal(err)
	}
	defer process.Close()
	output := readPTYToEOF(t, process)
	if !bytes.Contains(output, []byte("<FINAL-OUTPUT>")) {
		t.Fatalf("final output was lost; received %d bytes", len(output))
	}
	if code, err := process.Wait(); code != 0 || err != nil {
		t.Fatalf("Wait = %d, %v", code, err)
	}
}
