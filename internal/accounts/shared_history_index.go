package accounts

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/providers"
	"github.com/google/uuid"
)

const codexIndexPendingDir = ".tako-history-index-pending"

var codexRolloutName = regexp.MustCompile(`(?i)^rollout-.+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl(?:\.zst)?$`)
var codexIndexMarker = regexp.MustCompile(`(?i)^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[0-9a-f-]{36}$`)

func markCodexHistoryIndexPending(store, name string) error {
	match := codexRolloutName.FindStringSubmatch(name)
	if len(match) != 2 {
		return nil
	}
	dir := filepath.Join(store, codexIndexPendingDir)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if isReparsePoint(dir) {
		return fmt.Errorf("untrusted Codex index queue: %s", dir)
	}
	f, err := os.OpenFile(filepath.Join(dir, strings.ToLower(match[1])+"."+uuid.NewString()), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	return f.Close()
}

func (s *Service) healCodexHistoryIndex(store string) {
	if !s.historyIndexMu.TryLock() {
		return
	}
	repeat := false
	defer func() {
		s.historyIndexMu.Unlock()
		if repeat {
			go s.healCodexHistoryIndex(store)
		}
	}()
	dir := filepath.Join(store, codexIndexPendingDir)
	if isReparsePoint(dir) {
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) == 0 {
		return
	}
	codex, err := exec.LookPath("codex")
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	cmd := codexCommand(ctx, codex, "-c", "approval_policy=never", "-c", "features.plugins=false", "app-server")
	cmd.Dir = store
	cmd.Env = providers.FilteredEnvWithCodexHomeAndSqlite(store, store)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return
	}
	cmd.Stderr = io.Discard
	if err = cmd.Start(); err != nil {
		return
	}
	defer func() { _ = stdin.Close(); _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	reader := bufio.NewScanner(stdout)
	reader.Buffer(make([]byte, 4096), 4<<20)
	request := func(id int, method string, params any) error {
		b, err := json.Marshal(map[string]any{"id": id, "method": method, "params": params})
		if err != nil {
			return err
		}
		if _, err = fmt.Fprintf(stdin, "%s\n", b); err != nil {
			return err
		}
		for reader.Scan() {
			var msg struct {
				ID    *int            `json:"id"`
				Error json.RawMessage `json:"error"`
			}
			if json.Unmarshal(reader.Bytes(), &msg) == nil && msg.ID != nil && *msg.ID == id {
				if len(msg.Error) > 0 && string(msg.Error) != "null" {
					return fmt.Errorf("Codex %s failed", method)
				}
				return nil
			}
		}
		if err := reader.Err(); err != nil {
			return err
		}
		return io.EOF
	}
	if err = request(1, "initialize", map[string]any{"clientInfo": map[string]string{"name": "tako", "title": "Tako", "version": "1.0"}}); err != nil {
		return
	}
	if _, err = fmt.Fprintln(stdin, `{"method":"initialized","params":{}}`); err != nil {
		return
	}
	count := 0
	succeeded := 0
	for _, entry := range entries {
		match := codexIndexMarker.FindStringSubmatch(entry.Name())
		if len(match) != 2 || !entry.Type().IsRegular() {
			continue
		}
		count++
		if count > 200 || ctx.Err() != nil {
			repeat = succeeded > 0
			break
		}
		if err = request(count+1, "thread/read", map[string]any{"threadId": match[1]}); err != nil {
			log.Printf("[codex-history] index read deferred: %v", err)
			continue
		}
		if os.Remove(filepath.Join(dir, entry.Name())) == nil {
			succeeded++
		}
	}
}
