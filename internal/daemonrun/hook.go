package daemonrun

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

const maxHookStdinBytes = 1 << 20 // 1 MiB

// RunHook is invoked by Codex CLI lifecycle hooks (`tako-desktop.exe --hook` or `tako.exe hook`).
// When running outside a Tako terminal (TAKO_TERMINAL_ID / TAKO_HOOK_URL unset), it exits
// immediately with nil so other tools sharing the same CODEX_HOME are completely unaffected.
func RunHook() error {
	hookURL := strings.TrimSpace(os.Getenv("TAKO_HOOK_URL"))
	termID := strings.TrimSpace(os.Getenv("TAKO_TERMINAL_ID"))
	token := strings.TrimSpace(os.Getenv("TAKO_HOOK_AUTH"))
	if token == "" {
		token = strings.TrimSpace(os.Getenv("TAKO_HOOK_TOKEN"))
	}
	if hookURL == "" || termID == "" {
		return nil
	}

	payload, err := io.ReadAll(io.LimitReader(os.Stdin, maxHookStdinBytes))
	if err != nil || len(bytes.TrimSpace(payload)) == 0 {
		return nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, hookURL, bytes.NewReader(payload))
	if err != nil {
		return nil
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Tako-Terminal-Id", termID)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	cli := &http.Client{Timeout: 2 * time.Second}
	resp, err := cli.Do(req)
	if err != nil {
		return nil
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()
	return nil
}
