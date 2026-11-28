package daemonrun

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

const maxHookStdinBytes = 1 << 20 // 1 MiB

func parseAgyEventFlag(args []string) string {
	for i := 0; i < len(args); i++ {
		if args[i] == "--agy-event" && i+1 < len(args) {
			return strings.TrimSpace(args[i+1])
		}
		if strings.HasPrefix(args[i], "--agy-event=") {
			return strings.TrimSpace(strings.TrimPrefix(args[i], "--agy-event="))
		}
	}
	return ""
}

// RunHook is invoked by Codex or Antigravity CLI lifecycle hooks (`tako.exe hook [--agy-event <Event>]`).
// When running outside a Tako terminal (TAKO_TERMINAL_ID / TAKO_HOOK_URL unset), it still emits
// any required Antigravity stdout contract and exits immediately with nil.
func RunHook() error {
	agyEvent := parseAgyEventFlag(os.Args[1:])
	if agyEvent != "" {
		// Antigravity stdout contract:
		// - Stop must emit {"decision":""} so agy is never blocked.
		// - PreToolUse must emit empty stdout (any JSON, even {}, overrides agy's reviewer).
		// - All other events emit {}.
		if strings.EqualFold(agyEvent, "Stop") {
			_, _ = fmt.Fprintln(os.Stdout, `{"decision":""}`)
		} else if !strings.EqualFold(agyEvent, "PreToolUse") {
			_, _ = fmt.Fprintln(os.Stdout, `{}`)
		}
	}

	hookURL := strings.TrimSpace(os.Getenv("TAKO_HOOK_URL"))
	termID := strings.TrimSpace(os.Getenv("TAKO_TERMINAL_ID"))
	token := strings.TrimSpace(os.Getenv("TAKO_HOOK_AUTH"))
	if token == "" {
		token = strings.TrimSpace(os.Getenv("TAKO_HOOK_TOKEN"))
	}
	if hookURL == "" || termID == "" {
		return nil
	}

	payloadCh := make(chan []byte, 1)
	go func() {
		b, _ := io.ReadAll(io.LimitReader(os.Stdin, maxHookStdinBytes))
		payloadCh <- b
	}()
	var payload []byte
	select {
	case payload = <-payloadCh:
	case <-time.After(300 * time.Millisecond):
	}
	if len(bytes.TrimSpace(payload)) == 0 {
		if agyEvent == "" {
			return nil
		}
		payload = []byte(`{}`)
	}

	if agyEvent == "" {
		payload = identifyCodexHookTurn(payload)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, hookURL, bytes.NewReader(payload))
	if err != nil {
		return nil
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Tako-Terminal-Id", termID)
	if agyEvent != "" {
		req.Header.Set("X-Tako-Hook-Event", agyEvent)
	}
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
