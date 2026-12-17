package history

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/agenttitle"
	"github.com/cianpixel/tako/internal/projects"
	"github.com/cianpixel/tako/internal/providers"
	"github.com/fsnotify/fsnotify"
	"github.com/google/uuid"
)

type AccountBadge struct {
	ID            string `json:"id"`
	DisplayName   string `json:"display_name"`
	IdentityLabel string `json:"identity_label,omitempty"`
	Status        string `json:"status"`
}

type SessionSummary struct {
	ID                             string        `json:"id"`
	Provider                       string        `json:"provider"`
	NativeSessionID                string        `json:"native_session_id"`
	ProjectID                      *string       `json:"project_id,omitempty"`
	ProjectName                    string        `json:"project_name,omitempty"`
	RawCWD                         string        `json:"raw_cwd,omitempty"`
	Title                          string        `json:"title"`
	Model                          string        `json:"model,omitempty"`
	TurnCount                      int           `json:"turn_count"`
	Availability                   string        `json:"availability"`
	Resumability                   string        `json:"resumability"`
	OwnerAccount                   *AccountBadge `json:"owner_account,omitempty"`
	LastAccount                    *AccountBadge `json:"last_account,omitempty"`
	WorkspaceDefaultAccountID      *string       `json:"workspace_default_account_id,omitempty"`
	AccountMatchesWorkspaceDefault *bool         `json:"account_matches_workspace_default,omitempty"`
	FirstPrompt                    string        `json:"first_prompt,omitempty"`
	LatestUserPrompt               string        `json:"latest_user_prompt,omitempty"`
	LatestPreview                  string        `json:"latest_preview,omitempty"`
	LastActiveAt                   string        `json:"last_active_at"`
}

type ResumeCandidate struct {
	Account            AccountBadge `json:"account"`
	IsLastUsed         bool         `json:"is_last_used"`
	IsWorkspaceDefault bool         `json:"is_workspace_default"`
	Mode               string       `json:"mode"` // native_resume | account_action_required | handoff_only | incompatible
	Recommended        bool         `json:"recommended"`
	Reason             string       `json:"reason"`
}

type ResumeOptions struct {
	Session struct {
		ID              string `json:"id"`
		NativeSessionID string `json:"native_session_id"`
		Provider        string `json:"provider"`
		Title           string `json:"title"`
		CWD             string `json:"cwd"`
		Availability    string `json:"availability"`
	} `json:"session"`
	LastAccountID             *string           `json:"last_account_id,omitempty"`
	WorkspaceDefaultAccountID *string           `json:"workspace_default_account_id,omitempty"`
	MismatchWarning           bool              `json:"mismatch_warning"`
	Candidates                []ResumeCandidate `json:"candidates"`
}

type LogEntry struct {
	Index     int    `json:"index"`
	Timestamp string `json:"timestamp,omitempty"`
	Kind      string `json:"kind"` // user | assistant | tool_call | tool_output
	Text      string `json:"text"`
	ToolName  string `json:"tool_name,omitempty"`
}

type Service struct {
	db       *sql.DB
	accounts *accounts.Service
	projects *projects.Service
	onUpdate func(projectID, sessionID string)

	mu            sync.Mutex
	watcher       *fsnotify.Watcher
	watched       map[string]struct{}
	scanning      bool
	repairOnce    sync.Once
	agyScanMu     sync.Mutex
	agySourcePath string
	agyMtime      int64
	agySize       int64
	agyIndexed    bool
}

func NewService(db *sql.DB, accSvc *accounts.Service, prjSvc *projects.Service, onUpdate func(projectID, sessionID string)) *Service {
	return &Service{
		db:       db,
		accounts: accSvc,
		projects: prjSvc,
		onUpdate: onUpdate,
		watched:  make(map[string]struct{}),
	}
}

// StartWatcher watches all registered Codex homes recursively (auto-registering new subdirectories on Windows)
// and runs periodic reconciliation scans.
func (s *Service) StartWatcher(ctx context.Context) error {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.watcher = w
	s.mu.Unlock()

	go func() {
		defer w.Close()
		debounce := time.NewTimer(time.Hour)
		debounce.Stop()
		pending := make(map[string]struct{})
		reconcile := time.NewTicker(45 * time.Second)
		defer reconcile.Stop()

		defer debounce.Stop()
		scanBusy := make(chan struct{}, 1)
		triggerScan := func() {
			select {
			case scanBusy <- struct{}{}:
				go func() {
					defer func() { <-scanBusy }()
					_ = s.ScanAllCodexAccounts(ctx)
				}()
			default:
				// A scan is already in flight
			}
		}

		for {
			select {
			case <-ctx.Done():
				return
			case ev, ok := <-w.Events:
				if !ok {
					return
				}
				if ev.Has(fsnotify.Create) {
					if info, err := os.Stat(ev.Name); err == nil && info.IsDir() {
						s.addWatchRecursive(ev.Name)
						// New date dir (e.g. sessions/2026/11/27) may already have a rollout .jsonl inside
						pending[ev.Name] = struct{}{}
						debounce.Reset(250 * time.Millisecond)
					}
				}
				if strings.HasSuffix(strings.ToLower(ev.Name), ".jsonl") {
					pending[ev.Name] = struct{}{}
					debounce.Reset(250 * time.Millisecond)
				}
			case <-debounce.C:
				if len(pending) > 0 {
					pending = make(map[string]struct{})
					triggerScan()
				}
			case <-reconcile.C:
				triggerScan()
			case _, ok := <-w.Errors:
				if !ok {
					return
				}
			}
		}
	}()

	return s.ScanAllCodexAccounts(ctx)
}

func (s *Service) addWatchRecursive(root string) {
	s.mu.Lock()
	w := s.watcher
	s.mu.Unlock()
	if w == nil {
		return
	}
	walkDirFollowRoot(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return nil
		}
		s.addWatchDirectory(p)
		return nil
	})
}

// Add directory watches during the indexing walk instead of walking the tree twice.
func (s *Service) addWatchDirectory(path string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.watcher == nil {
		return
	}
	if _, exists := s.watched[path]; !exists {
		if s.watcher.Add(path) == nil {
			s.watched[path] = struct{}{}
		}
	}
}

// walkDirFollowRoot behaves like filepath.WalkDir(root, fn) except that if root itself
// is a symlink or Windows NTFS Directory Junction, it still descends into root's entries
// (whereas filepath.WalkDir skips descending when Lstat(root) reports a reparse point).
func walkDirFollowRoot(root string, fn fs.WalkDirFunc) error {
	info, err := os.Stat(root)
	if err != nil {
		return fn(root, nil, err)
	}
	if !info.IsDir() {
		return filepath.WalkDir(root, fn)
	}
	if err := fn(root, fs.FileInfoToDirEntry(info), nil); err != nil {
		if err == filepath.SkipDir {
			return nil
		}
		return err
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return fn(root, fs.FileInfoToDirEntry(info), err)
	}
	for _, entry := range entries {
		childPath := filepath.Join(root, entry.Name())
		if entry.IsDir() {
			if err := filepath.WalkDir(childPath, fn); err != nil && err != filepath.SkipDir {
				return err
			}
		} else {
			if err := fn(childPath, entry, nil); err != nil && err != filepath.SkipDir {
				return err
			}
		}
	}
	return nil
}

func (s *Service) ScanAllCodexAccounts(ctx context.Context) error {
	s.mu.Lock()
	if s.scanning {
		s.mu.Unlock()
		return nil
	}
	s.scanning = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.scanning = false
		s.mu.Unlock()
	}()

	accs, err := s.accounts.List("codex")
	if err != nil {
		return err
	}
	s.repairOnce.Do(func() {
		// Clean and force re-parse of any sessions whose cached title or preview still contains raw system XML tags or raw rollout filenames
		_, _ = s.db.Exec(`DELETE FROM native_sessions WHERE provider='codex' AND (turn_count <= 0 OR title LIKE '<%' OR title LIKE '# AGENTS.md%' OR title LIKE 'rollout-%' OR id IN (SELECT session_id FROM session_previews WHERE first_prompt LIKE '<%' OR first_prompt LIKE '# AGENTS.md%' OR latest_user_prompt LIKE '<%'))`)
		_, _ = s.db.Exec(`DELETE FROM session_previews WHERE session_id NOT IN (SELECT id FROM native_sessions)`)
		_, _ = s.db.Exec(`DELETE FROM session_fts WHERE session_id NOT IN (SELECT id FROM native_sessions)`)

	})

	var seenInfos []os.FileInfo
	for _, acc := range accs {
		if acc.HomePath == "" {
			continue
		}
		for _, sub := range []string{"sessions", "archived_sessions"} {
			dir := filepath.Join(acc.HomePath, sub)
			if info, err := os.Stat(dir); err == nil && info.IsDir() {
				alreadySeen := false
				for _, prev := range seenInfos {
					if os.SameFile(prev, info) {
						alreadySeen = true
						break
					}
				}
				if alreadySeen {
					continue
				}
				seenInfos = append(seenInfos, info)
				_ = s.scanCodexDir(ctx, acc, dir, sub == "archived_sessions")
			}
		}
	}
	_ = s.ScanAntigravityHistory(ctx)
	return nil
}

// ScanAntigravityHistory reads %USERPROFILE%\.gemini\antigravity-cli\history.jsonl read-only
// (strictly avoiding conversation_summaries.db which is exclusively locked by AGY on Windows).
func (s *Service) ScanAntigravityHistory(ctx context.Context) error {
	s.agyScanMu.Lock()
	defer s.agyScanMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	histPath := filepath.Join(home, ".gemini", "antigravity-cli", "history.jsonl")
	info, err := os.Stat(histPath)
	if err != nil || info.IsDir() {
		return nil
	}
	if s.agyIndexed && s.agySourcePath == histPath && s.agyMtime == info.ModTime().UnixNano() && s.agySize == info.Size() {
		return nil
	}
	f, err := openWithRetry(histPath)
	if err != nil {
		return nil
	}
	defer f.Close()

	type agyAgg struct {
		convID     string
		workspace  string
		first      string
		latest     string
		turns      int
		firstTs    int64
		lastTs     int64
		searchText []string
	}
	byConv := make(map[string]*agyAgg)

	reader := bufio.NewReaderSize(f, 64*1024)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		line, rerr := reader.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := strings.TrimSpace(string(line))
			if trimmed != "" {
				var row struct {
					Display        string `json:"display"`
					Timestamp      int64  `json:"timestamp"`
					Workspace      string `json:"workspace"`
					ConversationID string `json:"conversationId"`
				}
				if json.Unmarshal([]byte(trimmed), &row) == nil && row.ConversationID != "" {
					agg, ok := byConv[row.ConversationID]
					if !ok {
						agg = &agyAgg{convID: row.ConversationID, firstTs: row.Timestamp, lastTs: row.Timestamp}
						byConv[row.ConversationID] = agg
					}
					agg.turns++
					if row.Workspace != "" {
						agg.workspace = row.Workspace
					}
					if row.Display != "" {
						if agg.first == "" {
							agg.first = truncateStr(row.Display, 600)
						}
						agg.latest = truncateStr(row.Display, 400)
						if len(agg.searchText) < 15 {
							agg.searchText = append(agg.searchText, truncateStr(row.Display, 300))
						}
					}
					if row.Timestamp > 0 {
						if agg.firstTs == 0 || row.Timestamp < agg.firstTs {
							agg.firstTs = row.Timestamp
						}
						if row.Timestamp > agg.lastTs {
							agg.lastTs = row.Timestamp
						}
					}
				}
			}
		}
		if rerr != nil {
			if rerr != io.EOF {
				return rerr
			}
			break
		}
	}

	mtimeNs := info.ModTime().UnixNano()
	now := time.Now().UTC().Format(time.RFC3339)
	namedTitles := agenttitle.AntigravityTitles(filepath.Dir(histPath))

	allCommitted := true
	anyCommitted := false
	for _, agg := range byConv {
		if err := ctx.Err(); err != nil {
			return err
		}
		var projID *string
		if agg.workspace != "" {
			if prj, err := s.projects.FindByPath(agg.workspace); err == nil && prj != nil {
				projID = &prj.ID
			}
		}
		title := truncateStr(firstLine(agg.first), 90)
		if named := namedTitles[agg.convID]; named != "" {
			title = named
		}
		if title == "" {
			shortID := agg.convID
			if len(shortID) > 8 {
				shortID = shortID[:8]
			}
			title = "Antigravity " + shortID
		}
		createdAt := now
		if agg.firstTs > 0 {
			createdAt = time.UnixMilli(agg.firstTs).UTC().Format(time.RFC3339)
		}
		lastActive := createdAt
		if agg.lastTs > 0 {
			lastActive = time.UnixMilli(agg.lastTs).UTC().Format(time.RFC3339)
		}

		var existingID string
		err := s.db.QueryRow(`SELECT id FROM native_sessions WHERE provider='antigravity' AND native_session_id=?`, agg.convID).Scan(&existingID)
		tx, txErr := s.db.Begin()
		if txErr != nil {
			allCommitted = false
			continue
		}
		if err == sql.ErrNoRows {
			existingID = "ses_" + uuid.NewString()[:8]
			_, err = tx.Exec(`INSERT INTO native_sessions(
				id, provider, owner_account_id, last_account_id, native_session_id, project_id, raw_cwd,
				title, turn_count, source_path, source_mtime_ns, availability, resumability, created_at, updated_at, last_active_at
			) VALUES (?, 'antigravity', NULL, NULL, ?, ?, ?, ?, ?, ?, ?, 'available', 'resumable', ?, ?, ?)`,
				existingID, agg.convID, projID, agg.workspace, title, agg.turns, histPath, mtimeNs, createdAt, now, lastActive)
		} else if err == nil {
			_, err = tx.Exec(`UPDATE native_sessions SET project_id=COALESCE(?, project_id), raw_cwd=?, title=?, turn_count=?, source_mtime_ns=?, updated_at=?, last_active_at=? WHERE id=?`,
				projID, agg.workspace, title, agg.turns, mtimeNs, now, lastActive, existingID)
		}
		if err != nil {
			_ = tx.Rollback()
			allCommitted = false
			continue
		}
		_, writeErr := tx.Exec(`INSERT INTO session_previews(session_id, first_prompt, latest_user_prompt, latest_assistant_preview, updated_at)
			VALUES (?, ?, ?, '', ?)
			ON CONFLICT(session_id) DO UPDATE SET first_prompt=excluded.first_prompt, latest_user_prompt=excluded.latest_user_prompt, updated_at=excluded.updated_at`,
			existingID, agg.first, agg.latest, now)
		if writeErr != nil {
			_ = tx.Rollback()
			allCommitted = false
			continue
		}
		_, writeErr = tx.Exec(`DELETE FROM session_fts WHERE session_id=?`, existingID)
		if writeErr != nil {
			_ = tx.Rollback()
			allCommitted = false
			continue
		}
		_, writeErr = tx.Exec(`INSERT INTO session_fts(session_id, title, first_prompt, latest_preview, searchable_text) VALUES (?, ?, ?, '', ?)`,
			existingID, title, agg.first, strings.Join(agg.searchText, "\n"))
		if writeErr != nil {
			_ = tx.Rollback()
			allCommitted = false
			continue
		}
		if err := tx.Commit(); err != nil {
			allCommitted = false
		} else {
			anyCommitted = true
		}
	}
	// The initial scan now happens after UI startup. Notify once per changed
	// file so an already-open history list sees newly indexed AGY conversations.
	if anyCommitted && s.onUpdate != nil {
		s.onUpdate("", "")
	}
	if allCommitted {
		s.agySourcePath = histPath
		s.agyMtime = info.ModTime().UnixNano()
		s.agySize = info.Size()
		s.agyIndexed = true
	}
	return nil
}

func (s *Service) scanCodexDir(ctx context.Context, acc accounts.Account, dir string, archived bool) error {
	// One read per account/directory rather than a SQLite round trip per file.
	cachedMtimes := make(map[string]int64)
	rows, queryErr := s.db.QueryContext(ctx, `SELECT source_path,COALESCE(source_mtime_ns,0) FROM native_sessions WHERE provider='codex' AND owner_account_id=? AND source_path IS NOT NULL`, acc.ID)
	if queryErr == nil {
		for rows.Next() {
			var path string
			var mtime int64
			if err := rows.Scan(&path, &mtime); err != nil {
				queryErr = err
				break
			}
			cachedMtimes[path] = mtime
		}
		if err := rows.Err(); err != nil {
			queryErr = err
		}
		rows.Close()
	}
	if queryErr != nil {
		return queryErr
	}
	return walkDirFollowRoot(dir, func(p string, d fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			return nil
		}
		if d.IsDir() {
			s.addWatchDirectory(p)
			return nil
		}
		if !strings.HasSuffix(strings.ToLower(d.Name()), ".jsonl") {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		mtimeNs := info.ModTime().UnixNano()
		// Skip unchanged files
		if prevMtime, found := cachedMtimes[p]; found && prevMtime == mtimeNs {
			return nil
		}
		parsed, err := parseCodexRolloutReadOnly(p)
		if err != nil || parsed.NativeSessionID == "" || (parsed.TurnCount == 0 && parsed.FirstPrompt == "") {
			return nil
		}
		var projID *string
		if parsed.CWD != "" {
			if prj, err := s.projects.FindByPath(parsed.CWD); err == nil && prj != nil {
				projID = &prj.ID
			}
		}
		s.upsertSession(acc, parsed, projID, p, mtimeNs, archived)
		return nil
	})
}

type parsedRollout struct {
	NativeSessionID string
	CWD             string
	Title           string
	Model           string
	FirstPrompt     string
	LatestUser      string
	LatestAssistant string
	TurnCount       int
	CreatedAt       string
	LastActiveAt    string
	SearchText      string
}

func openWithRetry(path string) (*os.File, error) {
	var lastErr error
	for i := 0; i < 3; i++ {
		f, err := os.Open(path)
		if err == nil {
			return f, nil
		}
		lastErr = err
		time.Sleep(time.Duration(40*(i+1)) * time.Millisecond)
	}
	return nil, lastErr
}

func parseCodexRolloutReadOnly(path string) (*parsedRollout, error) {
	f, err := openWithRetry(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	res := &parsedRollout{}
	reader := bufio.NewReaderSize(f, 64*1024)
	var searchParts []string

	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := strings.TrimSpace(string(line))
			if trimmed != "" {
				var row struct {
					Timestamp string          `json:"timestamp"`
					Type      string          `json:"type"`
					Payload   json.RawMessage `json:"payload"`
				}
				if json.Unmarshal([]byte(trimmed), &row) == nil {
					if row.Timestamp != "" {
						if res.CreatedAt == "" {
							res.CreatedAt = row.Timestamp
						}
						res.LastActiveAt = row.Timestamp
					}
					switch row.Type {
					case "session_meta":
						var meta struct {
							ID        string `json:"id"`
							SessionID string `json:"session_id"`
							CWD       string `json:"cwd"`
							Timestamp string `json:"timestamp"`
						}
						if json.Unmarshal(row.Payload, &meta) == nil {
							if meta.SessionID != "" {
								res.NativeSessionID = meta.SessionID
							} else if meta.ID != "" {
								res.NativeSessionID = meta.ID
							}
							if meta.CWD != "" {
								res.CWD = meta.CWD
							}
							if meta.Timestamp != "" && res.CreatedAt == "" {
								res.CreatedAt = meta.Timestamp
							}
						}
					case "turn_context":
						var tc struct {
							Model string `json:"model"`
						}
						if json.Unmarshal(row.Payload, &tc) == nil && tc.Model != "" {
							res.Model = tc.Model
						}
					case "response_item":
						var item struct {
							Type    string `json:"type"`
							Role    string `json:"role"`
							Content []struct {
								Type string `json:"type"`
								Text string `json:"text"`
							} `json:"content"`
						}
						if json.Unmarshal(row.Payload, &item) == nil && item.Type == "message" {
							text := extractMessageText(item.Content)
							if text == "" {
								continue
							}
							if item.Role == "user" {
								res.TurnCount++
								if res.FirstPrompt == "" {
									res.FirstPrompt = truncateStr(text, 600)
								}
								res.LatestUser = truncateStr(text, 400)
								if len(searchParts) < 20 {
									searchParts = append(searchParts, truncateStr(text, 300))
								}
							} else if item.Role == "assistant" {
								res.LatestAssistant = truncateStr(text, 400)
							}
						}
					}
				}
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			break
		}
	}

	if res.Title == "" {
		if res.FirstPrompt != "" {
			fl := firstLine(res.FirstPrompt)
			if strings.HasPrefix(fl, "[CONTEXT HANDOFF from session ") {
				if openIdx := strings.Index(fl, "("); openIdx > 0 {
					if closeIdx := strings.Index(fl[openIdx+1:], ")"); closeIdx > 0 {
						if unwrapped := strings.TrimSpace(fl[openIdx+1 : openIdx+1+closeIdx]); unwrapped != "" {
							fl = unwrapped
						}
					}
				}
			}
			res.Title = truncateStr(fl, 90)
		} else {
			res.Title = filepath.Base(path)
		}
	}
	if res.CreatedAt == "" {
		if info, err := os.Stat(path); err == nil {
			res.CreatedAt = info.ModTime().UTC().Format(time.RFC3339)
		} else {
			res.CreatedAt = time.Now().UTC().Format(time.RFC3339)
		}
	}
	if res.LastActiveAt == "" {
		res.LastActiveAt = res.CreatedAt
	}
	res.SearchText = strings.Join(searchParts, "\n")
	return res, nil
}

func extractMessageText(parts []struct {
	Type string `json:"type"`
	Text string `json:"text"`
}) string {
	var b strings.Builder
	for _, p := range parts {
		cleaned := cleanCodexMessagePart(p.Text)
		if cleaned != "" {
			if b.Len() > 0 {
				b.WriteString("\n")
			}
			b.WriteString(cleaned)
		}
	}
	return strings.TrimSpace(b.String())
}

// cleanCodexMessagePart strips Codex CLI / IDE system-injected XML blocks
// (<environment_context>, <INSTRUCTIONS>, # AGENTS.md, <file>, <image>, <skill>, <codex_internal_context>, etc.)
// and unwraps <send_user_message_question_reply> JSON payloads into human-readable answers.
func cleanCodexMessagePart(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}

	// Unwrap <send_user_message_question_reply>[...]</send_user_message_question_reply>
	if strings.HasPrefix(s, "<send_user_message_question_reply>") {
		inner := strings.TrimPrefix(s, "<send_user_message_question_reply>")
		if endIdx := strings.Index(inner, "</send_user_message_question_reply>"); endIdx >= 0 {
			inner = inner[:endIdx]
		}
		inner = strings.TrimSpace(inner)
		var replies []struct {
			Answer   string `json:"answer"`
			Question string `json:"question"`
		}
		if json.Unmarshal([]byte(inner), &replies) == nil && len(replies) > 0 {
			var ans []string
			for _, r := range replies {
				if a := strings.TrimSpace(r.Answer); a != "" {
					ans = append(ans, a)
				}
			}
			if len(ans) > 0 {
				return strings.Join(ans, " · ")
			}
		}
		return ""
	}

	// Skip entire part if it is a known system/context block
	if strings.HasPrefix(s, "# AGENTS.md instructions") {
		if idx := strings.Index(s, "</INSTRUCTIONS>"); idx >= 0 {
			s = strings.TrimSpace(s[idx+len("</INSTRUCTIONS>"):])
		} else {
			return ""
		}
	}

	// Strip paired XML system blocks that Codex CLI injects as role="user"
	systemTags := []string{
		"environment_context",
		"permissions instructions",
		"permissions",
		"user_instructions",
		"collaboration_mode",
		"INSTRUCTIONS",
		"instructions",
		"codex_internal_context",
		"skill",
		"skills_instructions",
		"subagent_notification",
		"turn_aborted",
		"system_instruction",
		"user_shell_command",
		"file",
	}
	for _, tag := range systemTags {
		openPrefix := "<" + tag
		closeTag := "</" + strings.Fields(tag)[0] + ">"
		for {
			start := strings.Index(s, openPrefix)
			if start < 0 {
				break
			}
			// Ensure it's actually the tag (followed by '>', ' ', '\t', '\r', '\n')
			afterOpen := start + len(openPrefix)
			if afterOpen < len(s) {
				ch := s[afterOpen]
				if ch != '>' && ch != ' ' && ch != '\t' && ch != '\r' && ch != '\n' {
					break
				}
			}
			end := strings.Index(s[start:], closeTag)
			if end >= 0 {
				s = strings.TrimSpace(s[:start] + " " + s[start+end+len(closeTag):])
			} else if start == 0 {
				// Unclosed/truncated system block starting at 0
				return ""
			} else {
				break
			}
		}
	}

	// Strip standalone <image ...> and </image> tags
	for {
		idx := strings.Index(s, "<image")
		if idx < 0 {
			break
		}
		end := strings.Index(s[idx:], ">")
		if end < 0 {
			break
		}
		s = strings.TrimSpace(s[:idx] + " " + s[idx+end+1:])
	}
	s = strings.ReplaceAll(s, "</image>", "")
	s = strings.TrimSpace(s)

	// If after stripping system blocks, what remains is still an unclosed system tag like "<environment_context..."
	for _, prefix := range []string{
		"<environment_context",
		"<permissions",
		"<user_instructions",
		"<collaboration_mode",
		"<INSTRUCTIONS",
		"<codex_internal_context",
		"<skill",
		"<file ",
		"<subagent_notification",
		"<turn_aborted",
	} {
		if strings.HasPrefix(s, prefix) {
			return ""
		}
	}

	return s
}

func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if idx := strings.IndexAny(s, "\r\n"); idx >= 0 {
		s = s[:idx]
	}
	return strings.TrimSpace(s)
}

func truncateStr(s string, maxRunes int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= maxRunes {
		return string(r)
	}
	return string(r[:maxRunes]) + "…"
}

func (s *Service) upsertSession(acc accounts.Account, p *parsedRollout, projID *string, sourcePath string, mtimeNs int64, archived bool) {
	now := time.Now().UTC().Format(time.RFC3339)
	avail := "available"
	resumability := "resumable"
	if archived {
		avail = "archived"
	}
	if acc.Status != "ready" {
		resumability = "account_unavailable"
	}

	var existingID string
	err := s.db.QueryRow(`SELECT id FROM native_sessions WHERE provider='codex' AND owner_account_id=? AND native_session_id=?`, acc.ID, p.NativeSessionID).Scan(&existingID)
	tx, txErr := s.db.Begin()
	if txErr != nil {
		return
	}
	if err == sql.ErrNoRows {
		existingID = "ses_" + uuid.NewString()[:8]
		_, err = tx.Exec(`INSERT INTO native_sessions(
			id, provider, owner_account_id, last_account_id, native_session_id, project_id, raw_cwd,
			title, model, turn_count, source_path, source_mtime_ns, availability, resumability, created_at, updated_at, last_active_at
		) VALUES (?, 'codex', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			existingID, acc.ID, acc.ID, p.NativeSessionID, projID, p.CWD,
			p.Title, p.Model, p.TurnCount, sourcePath, mtimeNs, avail, resumability, p.CreatedAt, now, p.LastActiveAt)
	} else if err == nil {
		_, err = tx.Exec(`UPDATE native_sessions SET
			project_id=COALESCE(?, project_id),
			raw_cwd=CASE WHEN ? != '' THEN ? ELSE raw_cwd END,
			title=CASE WHEN title LIKE '<%' OR title LIKE '# AGENTS.md%' OR title LIKE 'rollout-%' OR title LIKE '[CONTEXT HANDOFF from session%' OR title = '' THEN ? ELSE title END,
			model=COALESCE(NULLIF(?,''), model),
			turn_count=CASE WHEN ? > turn_count THEN ? ELSE turn_count END,
			source_path=?, source_mtime_ns=?, availability=?, resumability=?, updated_at=?,
			last_active_at=CASE WHEN ? > last_active_at THEN ? ELSE last_active_at END
			WHERE id=?`,
			projID,
			p.CWD, p.CWD,
			p.Title,
			p.Model,
			p.TurnCount, p.TurnCount,
			sourcePath, mtimeNs, avail, resumability, now,
			p.LastActiveAt, p.LastActiveAt,
			existingID)
	}
	if err != nil {
		_ = tx.Rollback()
		return
	}

	_, _ = tx.Exec(`INSERT INTO session_previews(session_id, first_prompt, latest_user_prompt, latest_assistant_preview, updated_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(session_id) DO UPDATE SET
			first_prompt=CASE WHEN session_previews.first_prompt LIKE '<%' OR session_previews.first_prompt LIKE '# AGENTS.md%' OR session_previews.first_prompt = '' THEN excluded.first_prompt ELSE session_previews.first_prompt END,
			latest_user_prompt=CASE WHEN excluded.latest_user_prompt != '' THEN excluded.latest_user_prompt ELSE session_previews.latest_user_prompt END,
			latest_assistant_preview=CASE WHEN excluded.latest_assistant_preview != '' THEN excluded.latest_assistant_preview ELSE session_previews.latest_assistant_preview END,
			updated_at=excluded.updated_at`,
		existingID, p.FirstPrompt, p.LatestUser, p.LatestAssistant, now)

	_, _ = tx.Exec(`DELETE FROM session_fts WHERE session_id=?`, existingID)
	_, _ = tx.Exec(`INSERT INTO session_fts(session_id, title, first_prompt, latest_preview, searchable_text) VALUES (?, ?, ?, ?, ?)`,
		existingID, p.Title, p.FirstPrompt, p.LatestAssistant, p.SearchText)

	if tx.Commit() == nil && s.onUpdate != nil {
		pid := ""
		if projID != nil {
			pid = *projID
		}
		s.onUpdate(pid, existingID)
	}
}

func (s *Service) List(projectID, provider, accountID, queryStr string, limit int) ([]SessionSummary, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	var where []string
	var args []any

	joinFTS := ""
	if strings.TrimSpace(queryStr) != "" {
		joinFTS = ` JOIN session_fts f ON f.session_id = ns.id`
		where = append(where, `session_fts MATCH ?`)
		args = append(args, sanitizeFTSQuery(queryStr))
	}
	if projectID != "" {
		where = append(where, `ns.project_id = ?`)
		args = append(args, projectID)
	}
	if provider != "" {
		where = append(where, `ns.provider = ?`)
		args = append(args, provider)
	}
	if accountID != "" {
		where = append(where, `(ns.last_account_id = ? OR ns.owner_account_id = ?)`)
		args = append(args, accountID, accountID)
	}

	sqlStr := `
		SELECT ns.id, ns.provider, ns.native_session_id, ns.project_id, COALESCE(p.name,''), COALESCE(ns.raw_cwd,''),
		       ns.title, COALESCE(ns.model,''), ns.turn_count, ns.availability, ns.resumability,
		       ns.owner_account_id, COALESCE(oa.display_name,''), COALESCE(oa.identity_label,''), COALESCE(oa.status,'unknown'),
		       ns.last_account_id, COALESCE(la.display_name,''), COALESCE(la.identity_label,''), COALESCE(la.status,'unknown'),
		       p.default_codex_account_id,
		       COALESCE(sp.first_prompt,''), COALESCE(sp.latest_user_prompt,''), COALESCE(sp.latest_assistant_preview,''),
		       ns.last_active_at
		FROM native_sessions ns` + joinFTS + `
		LEFT JOIN projects p ON p.id = ns.project_id
		LEFT JOIN accounts oa ON oa.id = ns.owner_account_id
		LEFT JOIN accounts la ON la.id = ns.last_account_id
		LEFT JOIN session_previews sp ON sp.session_id = ns.id`

	if len(where) > 0 {
		sqlStr += ` WHERE ` + strings.Join(where, " AND ")
	}
	sqlStr += ` ORDER BY ns.last_active_at DESC LIMIT ?`
	args = append(args, limit)

	rows, err := s.db.Query(sqlStr, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	agyMeta := providers.ReadAntigravityIdentity()
	var agyBadge *AccountBadge
	if agyMeta.Email != "" {
		agyBadge = &AccountBadge{
			ID:            "agy_global",
			DisplayName:   agyMeta.Email,
			IdentityLabel: agyMeta.IdentityLabel,
			Status:        "active",
		}
	}

	out := []SessionSummary{}
	for rows.Next() {
		var item SessionSummary
		var oaID, laID, wsDefID sql.NullString
		var oaName, oaLabel, oaStatus, laName, laLabel, laStatus string
		if err := rows.Scan(
			&item.ID, &item.Provider, &item.NativeSessionID, &item.ProjectID, &item.ProjectName, &item.RawCWD,
			&item.Title, &item.Model, &item.TurnCount, &item.Availability, &item.Resumability,
			&oaID, &oaName, &oaLabel, &oaStatus,
			&laID, &laName, &laLabel, &laStatus,
			&wsDefID,
			&item.FirstPrompt, &item.LatestUserPrompt, &item.LatestPreview,
			&item.LastActiveAt,
		); err != nil {
			return nil, err
		}
		if oaID.Valid {
			item.OwnerAccount = &AccountBadge{ID: oaID.String, DisplayName: oaName, IdentityLabel: oaLabel, Status: oaStatus}
		}
		if laID.Valid {
			item.LastAccount = &AccountBadge{ID: laID.String, DisplayName: laName, IdentityLabel: laLabel, Status: laStatus}
		} else if item.Provider == "antigravity" && agyBadge != nil {
			cp := *agyBadge
			item.LastAccount = &cp
		}
		if wsDefID.Valid {
			v := wsDefID.String
			item.WorkspaceDefaultAccountID = &v
			if laID.Valid {
				matches := laID.String == v
				item.AccountMatchesWorkspaceDefault = &matches
			}
		}
		out = append(out, item)
	}
	return out, nil
}

func sanitizeFTSQuery(q string) string {
	// Wrap each whitespace-separated token in quotes to avoid FTS5 syntax errors on special chars
	fields := strings.Fields(q)
	for i, f := range fields {
		clean := strings.ReplaceAll(f, `"`, "")
		fields[i] = `"` + clean + `"`
	}
	return strings.Join(fields, " ")
}

// GetResumeOptions computes exact account compatibility, last-used badge, and workspace-default badge.
func (s *Service) GetResumeOptions(sessionID string, workspaceProjectID string) (*ResumeOptions, error) {
	var ownerAccID, lastAccID, projID sql.NullString
	var nativeID, provider, title, rawCWD, sourcePath, avail string
	err := s.db.QueryRow(`SELECT provider, owner_account_id, last_account_id, native_session_id, project_id, COALESCE(raw_cwd,''), title, source_path, availability FROM native_sessions WHERE id=?`, sessionID).
		Scan(&provider, &ownerAccID, &lastAccID, &nativeID, &projID, &rawCWD, &title, &sourcePath, &avail)
	if err != nil {
		return nil, err
	}

	// Verify source file still exists
	if _, statErr := os.Stat(sourcePath); statErr != nil {
		avail = "source_missing"
		_, _ = s.db.Exec(`UPDATE native_sessions SET availability='source_missing', resumability='history_only' WHERE id=?`, sessionID)
	}

	// Determine workspace default account (prefer explicitly active workspace on UI, else session's project)
	targetProjID := workspaceProjectID
	if targetProjID == "" && projID.Valid {
		targetProjID = projID.String
	}
	var wsDefAccID *string
	if targetProjID != "" {
		if prj, err := s.projects.Get(targetProjID); err == nil && prj != nil {
			wsDefAccID = prj.DefaultCodexAccountID
		}
	}

	opts := &ResumeOptions{
		WorkspaceDefaultAccountID: wsDefAccID,
		Candidates:                []ResumeCandidate{},
	}
	opts.Session.ID = sessionID
	opts.Session.NativeSessionID = nativeID
	opts.Session.Provider = provider
	opts.Session.Title = title
	opts.Session.CWD = rawCWD
	opts.Session.Availability = avail

	if lastAccID.Valid {
		v := lastAccID.String
		opts.LastAccountID = &v
	}
	if opts.LastAccountID != nil && opts.WorkspaceDefaultAccountID != nil && *opts.LastAccountID != *opts.WorkspaceDefaultAccountID {
		opts.MismatchWarning = true
	}

	if provider == "antigravity" {
		agyMeta := providers.ReadAntigravityIdentity()
		agyAccounts, _ := s.accounts.List("antigravity")
		if len(agyAccounts) > 0 {
			for _, acc := range agyAccounts {
				var isActive bool
				if agyMeta.Email != "" {
					isActive = strings.EqualFold(acc.Email, agyMeta.Email) || strings.EqualFold(acc.DisplayName, agyMeta.Email)
				} else {
					isActive = acc.IsGlobalDefault
				}
				reason := fmt.Sprintf("Switches active Antigravity account to %s and runs `agy --conversation`.", acc.DisplayName)
				if isActive {
					reason = "Currently active Antigravity account — runs `agy --conversation` directly."
				}
				opts.Candidates = append(opts.Candidates, ResumeCandidate{
					Account: AccountBadge{
						ID:            acc.ID,
						DisplayName:   acc.DisplayName,
						IdentityLabel: acc.IdentityLabel,
						Status:        acc.Status,
					},
					IsLastUsed:  isActive,
					Mode:        "native_resume",
					Recommended: isActive && avail != "source_missing",
					Reason:      reason,
				})
			}
			return opts, nil
		}

		disp := "Antigravity Active Runtime (Global)"
		if agyMeta.Email != "" {
			disp = agyMeta.Email
		}
		opts.Candidates = append(opts.Candidates, ResumeCandidate{
			Account: AccountBadge{
				ID:            "agy_global",
				DisplayName:   disp,
				IdentityLabel: agyMeta.IdentityLabel,
				Status:        "active",
			},
			IsLastUsed:  true,
			Mode:        "native_resume",
			Recommended: avail != "source_missing",
			Reason:      "Runs `agy --conversation` directly on the shared Antigravity runtime.",
		})
		return opts, nil
	}

	allAccounts, err := s.accounts.List(provider)
	if err != nil {
		return nil, err
	}

	var ownerHome string
	if ownerAccID.Valid {
		for _, a := range allAccounts {
			if a.ID == ownerAccID.String {
				ownerHome = a.HomePath
				break
			}
		}
	}

	for _, acc := range allAccounts {
		isLast := lastAccID.Valid && acc.ID == lastAccID.String
		isWSDef := wsDefAccID != nil && acc.ID == *wsDefAccID
		isOwner := ownerAccID.Valid && acc.ID == ownerAccID.String
		sharesSessions := isOwner || (ownerHome != "" && accounts.SharesCodexSessions(ownerHome, acc.HomePath))

		cand := ResumeCandidate{
			Account: AccountBadge{
				ID:            acc.ID,
				DisplayName:   acc.DisplayName,
				IdentityLabel: acc.IdentityLabel,
				Status:        acc.Status,
			},
			IsLastUsed:         isLast,
			IsWorkspaceDefault: isWSDef,
		}

		if avail == "source_missing" {
			cand.Mode = "incompatible"
			cand.Reason = "The original session history file no longer exists on disk."
		} else if isOwner {
			if acc.Status == "ready" {
				cand.Mode = "native_resume"
				cand.Recommended = true
				cand.Reason = "Matches the session's original CODEX_HOME — supports full Native Resume."
			} else {
				cand.Mode = "account_action_required"
				cand.Reason = "The original account is expired or unavailable. Please sign in again before using Native Resume."
			}
		} else if sharesSessions {
			if acc.Status == "ready" {
				cand.Mode = "native_resume"
				cand.Reason = "Shares the same Codex sessions directory — supports direct Native Resume with this account."
			} else {
				cand.Mode = "account_action_required"
				cand.Reason = "Shares Codex sessions, but this account needs sign-in before resuming."
			}
		} else if acc.Status == "ready" {
			cand.Mode = "handoff_only"
			if isWSDef {
				cand.Reason = "Workspace default account, but uses a different CODEX_HOME — select Context Handoff to start a new session with a context summary (not a Native Resume)."
			} else {
				cand.Reason = "Uses a different CODEX_HOME — select Context Handoff to start a new session with a context summary (not a Native Resume)."
			}
		} else {
			cand.Mode = "incompatible"
			cand.Reason = "Uses a different CODEX_HOME and this account is not ready."
		}
		opts.Candidates = append(opts.Candidates, cand)
	}
	return opts, nil
}

// BuildHandoffPrompt constructs a transparent Context Handoff summary from the source session.
func (s *Service) BuildHandoffPrompt(sessionID string) (summaryPrompt, title, cwd, ownerAccID, provider string, err error) {
	var owner sql.NullString
	var nativeID, firstP, latestU, latestA string
	err = s.db.QueryRow(`
		SELECT ns.provider, ns.native_session_id, ns.owner_account_id, ns.title, COALESCE(ns.raw_cwd,''),
		       COALESCE(sp.first_prompt,''), COALESCE(sp.latest_user_prompt,''), COALESCE(sp.latest_assistant_preview,'')
		FROM native_sessions ns
		LEFT JOIN session_previews sp ON sp.session_id = ns.id
		WHERE ns.id=?`, sessionID).
		Scan(&provider, &nativeID, &owner, &title, &cwd, &firstP, &latestU, &latestA)
	if err != nil {
		return
	}
	if owner.Valid {
		ownerAccID = owner.String
	}
	var b strings.Builder
	b.WriteString(fmt.Sprintf("[CONTEXT HANDOFF from session %s (%s)]\n", nativeID, title))
	if firstP != "" {
		b.WriteString("Original Goal: " + truncateStr(firstP, 400) + "\n")
	}
	if latestU != "" && latestU != firstP {
		b.WriteString("Latest Request: " + truncateStr(latestU, 300) + "\n")
	}
	if latestA != "" {
		b.WriteString("Last Assistant Summary: " + truncateStr(latestA, 300) + "\n")
	}
	b.WriteString("Please review the workspace state and continue from here.")
	summaryPrompt = b.String()
	return
}

func (s *Service) RecordHandoff(sourceSessionID, targetTerminalID, sourceAccountID, targetAccountID, provider, summaryPrompt string) (string, error) {
	id := "hof_" + uuid.NewString()[:8]
	now := time.Now().UTC().Format(time.RFC3339)
	var srcAcc *string
	if sourceAccountID != "" {
		srcAcc = &sourceAccountID
	}
	var tgtAcc *string
	if targetAccountID != "" {
		tgtAcc = &targetAccountID
	}
	_, err := s.db.Exec(`INSERT INTO handoffs(id, source_session_id, target_terminal_id, source_account_id, target_account_id, provider, summary_prompt, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		id, sourceSessionID, targetTerminalID, srcAcc, tgtAcc, provider, summaryPrompt, now)
	return id, err
}

func (s *Service) GetSessionForResume(sessionID string) (nativeID, provider, ownerAccID, cwd, title, sourcePath string, err error) {
	var owner sql.NullString
	err = s.db.QueryRow(`SELECT native_session_id, provider, owner_account_id, COALESCE(raw_cwd,''), title, source_path FROM native_sessions WHERE id=?`, sessionID).
		Scan(&nativeID, &provider, &owner, &cwd, &title, &sourcePath)
	if owner.Valid {
		ownerAccID = owner.String
	}
	return
}

func (s *Service) MarkResumed(sessionID, accountID string) {
	now := time.Now().UTC().Format(time.RFC3339)
	_, _ = s.db.Exec(`UPDATE native_sessions SET last_account_id=?, last_active_at=?, updated_at=? WHERE id=?`, accountID, now, now, sessionID)
}

// GetLog lazily reads turns and tool calls from the original native JSONL file.
func (s *Service) GetLog(sessionID string, offset, limit int) ([]LogEntry, error) {
	if limit <= 0 || limit > 300 {
		limit = 100
	}
	var provider, nativeSessionID, sourcePath string
	if err := s.db.QueryRow(`SELECT provider, native_session_id, source_path FROM native_sessions WHERE id=?`, sessionID).Scan(&provider, &nativeSessionID, &sourcePath); err != nil {
		return nil, err
	}
	if provider == "antigravity" {
		return s.getAntigravityLog(nativeSessionID, sourcePath, offset, limit)
	}
	f, err := openWithRetry(sourcePath)
	if err != nil {
		return nil, fmt.Errorf("source log unavailable: %w", err)
	}
	defer f.Close()

	entries := []LogEntry{}
	reader := bufio.NewReaderSize(f, 64*1024)
	idx := 0
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := strings.TrimSpace(string(line))
			if trimmed != "" {
				var row struct {
					Timestamp string          `json:"timestamp"`
					Type      string          `json:"type"`
					Payload   json.RawMessage `json:"payload"`
				}
				if json.Unmarshal([]byte(trimmed), &row) == nil && row.Type == "response_item" {
					var item struct {
						Type    string `json:"type"`
						Role    string `json:"role"`
						Name    string `json:"name"`
						Input   string `json:"input"`
						Output  string `json:"output"`
						Content []struct {
							Type string `json:"type"`
							Text string `json:"text"`
						} `json:"content"`
					}
					if json.Unmarshal(row.Payload, &item) == nil {
						var entry *LogEntry
						switch item.Type {
						case "message":
							if item.Role == "user" || item.Role == "assistant" {
								if txt := extractMessageText(item.Content); txt != "" {
									entry = &LogEntry{Timestamp: row.Timestamp, Kind: item.Role, Text: txt}
								}
							}
						case "custom_tool_call":
							entry = &LogEntry{Timestamp: row.Timestamp, Kind: "tool_call", ToolName: item.Name, Text: truncateStr(item.Input, 1000)}
						case "custom_tool_call_output":
							entry = &LogEntry{Timestamp: row.Timestamp, Kind: "tool_output", Text: truncateStr(item.Output, 1000)}
						}
						if entry != nil {
							if idx >= offset && len(entries) < limit {
								entry.Index = idx
								entries = append(entries, *entry)
							}
							idx++
							if len(entries) >= limit {
								return entries, nil
							}
						}
					}
				}
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			break
		}
	}
	return entries, nil
}

func extractAntigravityUserText(raw string) string {
	s := strings.TrimSpace(raw)
	if start := strings.Index(s, "<USER_REQUEST>"); start >= 0 {
		s = s[start+len("<USER_REQUEST>"):]
		if end := strings.Index(s, "</USER_REQUEST>"); end >= 0 {
			s = s[:end]
		}
		return strings.TrimSpace(s)
	}
	return s
}

func (s *Service) getAntigravityLog(convID, historyPath string, offset, limit int) ([]LogEntry, error) {
	if convID == "" || strings.ContainsAny(convID, `/\`) || strings.Contains(convID, "..") {
		return []LogEntry{}, nil
	}
	home, _ := os.UserHomeDir()
	transcriptPath := filepath.Join(home, ".gemini", "antigravity-cli", "brain", convID, ".system_generated", "logs", "transcript.jsonl")
	if f, err := openWithRetry(transcriptPath); err == nil {
		defer f.Close()
		all := []LogEntry{}
		reader := bufio.NewReaderSize(f, 128*1024)
		idx := 0
		for {
			line, rErr := reader.ReadBytes('\n')
			if len(line) > 0 {
				trimmed := strings.TrimSpace(string(line))
				if trimmed != "" {
					var row struct {
						Type      string `json:"type"`
						CreatedAt string `json:"created_at"`
						Content   string `json:"content"`
					}
					if json.Unmarshal([]byte(trimmed), &row) == nil {
						var kind, text string
						switch row.Type {
						case "USER_INPUT":
							kind = "user"
							text = extractAntigravityUserText(row.Content)
						case "PLANNER_RESPONSE":
							kind = "assistant"
							text = strings.TrimSpace(row.Content)
						}
						if kind != "" && text != "" {
							all = append(all, LogEntry{
								Index:     idx,
								Timestamp: row.CreatedAt,
								Kind:      kind,
								Text:      text,
							})
							idx++
						}
					}
				}
			}
			if rErr == io.EOF {
				break
			}
			if rErr != nil {
				break
			}
		}
		if len(all) > 0 {
			if offset > 0 {
				if offset >= len(all) {
					return []LogEntry{}, nil
				}
				all = all[offset:]
			}
			if len(all) > limit {
				// Return the most recent entries so Latest Turns always reflects recent conversation.
				all = all[len(all)-limit:]
			}
			return all, nil
		}
	}

	// Fallback: read user prompts for this conversation from history.jsonl.
	f, err := openWithRetry(historyPath)
	if err != nil {
		return []LogEntry{}, nil
	}
	defer f.Close()
	all := []LogEntry{}
	reader := bufio.NewReaderSize(f, 64*1024)
	idx := 0
	for {
		line, rErr := reader.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := strings.TrimSpace(string(line))
			if trimmed != "" {
				var row struct {
					ConversationID     string `json:"conversationId"`
					LegacyConversation string `json:"conversation_id"`
					Display            string `json:"display"`
					Prompt             string `json:"prompt"`
					Text               string `json:"text"`
					Timestamp          int64  `json:"timestamp"`
				}
				if json.Unmarshal([]byte(trimmed), &row) == nil {
					cid := row.ConversationID
					if cid == "" {
						cid = row.LegacyConversation
					}
					if cid == convID {
						txt := strings.TrimSpace(row.Display)
						if txt == "" {
							txt = strings.TrimSpace(row.Prompt)
						}
						if txt == "" {
							txt = strings.TrimSpace(row.Text)
						}
						if txt != "" {
							ts := ""
							if row.Timestamp > 0 {
								ts = time.UnixMilli(row.Timestamp).UTC().Format(time.RFC3339)
							}
							all = append(all, LogEntry{Index: idx, Timestamp: ts, Kind: "user", Text: txt})
							idx++
						}
					}
				}
			}
		}
		if rErr == io.EOF || rErr != nil {
			break
		}
	}
	if len(all) > limit {
		all = all[len(all)-limit:]
	}
	return all, nil
}
