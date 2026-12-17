package storage

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/terminal"
)

type ActivityEvent struct {
	ID          string  `json:"id"`
	ActivityKey string  `json:"activityKey"`
	Kind        string  `json:"kind"`
	Provider    string  `json:"provider"`
	Title       string  `json:"title"`
	Body        string  `json:"body"`
	CWD         string  `json:"cwd"`
	ProjectID   *string `json:"projectId,omitempty"`
	TerminalID  string  `json:"terminalId"`
	CreatedAt   int64   `json:"createdAt"`
	Read        bool    `json:"read"`
}

var activityExecutable = regexp.MustCompile(`(?i)^(?:&\s+|call\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;|&]+))`)

func (d *DB) RecordTerminalActivity(eventType string, info terminal.Info) error {
	if d == nil || d.SQL == nil || (eventType != "terminal.activity" && eventType != "terminal.turn_completed") {
		return nil
	}
	state := info.ActivityState
	if state != "done" && state != "failed" && state != "permission" && state != "unconfirmed" {
		return nil
	}
	if info.ID == "" || (state != "permission" && info.ActivityUpdatedAt == "" && info.ActivityTurnID == "") {
		return nil
	}
	provider := d.TerminalActivityProvider(info)
	if provider == "" {
		return nil
	}
	stamp := info.ActivityUpdatedAt
	if stamp == "" {
		stamp = info.LastActiveAt
	}
	if stamp == "" {
		stamp = info.CreatedAt
	}
	when, err := time.Parse(time.RFC3339Nano, stamp)
	if err != nil {
		return nil
	}
	turn := info.ActivityTurnID
	if turn == "" {
		turn = fmt.Sprint(when.UnixMilli())
	}
	key := fmt.Sprintf("terminal:%s:%s:%s", info.ID, turn, state)
	kind := state
	if state == "permission" {
		kind = "needs_input"
	}
	_, err = d.SQL.Exec(`INSERT INTO activity_events(activity_key,terminal_id,kind,provider,title,preview,cwd,project_id,occurred_at)
		VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(activity_key) DO UPDATE SET title=excluded.title,preview=excluded.preview,cwd=excluded.cwd,project_id=excluded.project_id,occurred_at=excluded.occurred_at`,
		key, info.ID, kind, provider, info.Title, info.LastPreview, info.CWD, info.ProjectID, when.UnixMilli())
	if err != nil {
		return err
	}
	_, err = d.SQL.Exec(`DELETE FROM activity_events WHERE activity_key NOT IN (SELECT activity_key FROM activity_events ORDER BY occurred_at DESC,activity_key DESC LIMIT 2000)`)
	return err
}

func (d *DB) TerminalActivityProvider(info terminal.Info) string {
	provider := ""
	command := strings.TrimSpace(info.Command)
	if match := activityExecutable.FindStringSubmatch(command); len(match) > 0 {
		name := match[1]
		if name == "" {
			name = match[2]
		}
		if name == "" {
			name = match[3]
		}
		name = strings.ToLower(filepath.Base(strings.ReplaceAll(name, `\`, "/")))
		for _, ext := range []string{".exe", ".cmd", ".bat"} {
			name = strings.TrimSuffix(name, ext)
		}
		switch name {
		case "codex":
			provider = "codex"
		case "agy", "antigravity":
			provider = "antigravity"
		}
	}
	if provider == "" && info.AccountID != nil {
		_ = d.SQL.QueryRow(`SELECT provider FROM accounts WHERE id=?`, *info.AccountID).Scan(&provider)
	}
	if provider == "" && command == "" {
		title := strings.ToLower(strings.TrimSpace(info.Title))
		if title == "codex" || strings.HasPrefix(title, "codex ") {
			provider = "codex"
		}
		if title == "agy" || strings.HasPrefix(title, "agy ") || title == "antigravity" || strings.HasPrefix(title, "antigravity ") {
			provider = "antigravity"
		}
	}
	if provider != "codex" && provider != "antigravity" {
		return ""
	}
	return provider
}

func (d *DB) ListActivityEvents() ([]ActivityEvent, error) {
	rows, err := d.SQL.Query(`SELECT activity_key, terminal_id, kind, provider, title, preview, cwd, project_id, occurred_at FROM activity_events ORDER BY occurred_at DESC,activity_key DESC LIMIT 2000`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []ActivityEvent{}
	for rows.Next() {
		var event ActivityEvent
		var project sql.NullString
		if err = rows.Scan(&event.ActivityKey, &event.TerminalID, &event.Kind, &event.Provider, &event.Title, &event.Body, &event.CWD, &project, &event.CreatedAt); err != nil {
			return nil, err
		}
		event.ID = event.ActivityKey
		if project.Valid {
			event.ProjectID = &project.String
		}
		result = append(result, event)
	}
	return result, rows.Err()
}
