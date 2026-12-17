package storage

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

// ListSettings returns all key/value JSON entries persisted in the SQLite settings table.
func (d *DB) ListSettings() (map[string]json.RawMessage, error) {
	out := make(map[string]json.RawMessage)
	if d == nil || d.SQL == nil {
		return out, nil
	}
	rows, err := d.SQL.Query(`SELECT key, value_json FROM settings`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		if json.Valid([]byte(v)) {
			out[k] = json.RawMessage(v)
		}
	}
	return out, rows.Err()
}

// GetSetting returns a single JSON value from the settings table.
func (d *DB) GetSetting(key string) (json.RawMessage, bool, error) {
	if d == nil || d.SQL == nil {
		return nil, false, nil
	}
	var raw string
	err := d.SQL.QueryRow(`SELECT value_json FROM settings WHERE key = ?`, key).Scan(&raw)
	if err == sql.ErrNoRows {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return json.RawMessage(raw), true, nil
}

// SetSetting upserts a single JSON value into the settings table.
func (d *DB) SetSetting(key string, value json.RawMessage) error {
	if d == nil || d.SQL == nil {
		return nil
	}
	key = strings.TrimSpace(key)
	if key == "" {
		return fmt.Errorf("setting key cannot be empty")
	}
	if !json.Valid(value) {
		return fmt.Errorf("setting value for %q must be valid JSON", key)
	}
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := d.SQL.Exec(`
		INSERT INTO settings(key, value_json, updated_at)
		VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET
			value_json = excluded.value_json,
			updated_at = excluded.updated_at
	`, key, string(value), now)
	return err
}

// MergeActivityMarks applies independent row updates atomically across clients.
func (d *DB) MergeActivityMarks(patch json.RawMessage) (json.RawMessage, error) {
	if d == nil || d.SQL == nil {
		return nil, fmt.Errorf("settings database unavailable")
	}
	_, err := d.SQL.Exec(`INSERT INTO settings(key,value_json,updated_at) VALUES('activity_marks',?,?)
		ON CONFLICT(key) DO UPDATE SET value_json=json_patch(settings.value_json,excluded.value_json), updated_at=excluded.updated_at`,
		string(patch), time.Now().UTC().Format(time.RFC3339Nano))
	if err != nil {
		return nil, err
	}
	value, _, err := d.GetSetting("activity_marks")
	return value, err
}

// MergeSleepingAgents atomically applies independent pane captures and removals.
func (d *DB) MergeSleepingAgents(patch json.RawMessage) (json.RawMessage, error) {
	if d == nil || d.SQL == nil {
		return nil, fmt.Errorf("settings database unavailable")
	}
	_, err := d.SQL.Exec(`INSERT INTO settings(key,value_json,updated_at) VALUES('sleeping_agents',json_patch('{}',?),?)
		ON CONFLICT(key) DO UPDATE SET value_json=json_patch(settings.value_json,?),updated_at=excluded.updated_at`, string(patch), time.Now().UTC().Format(time.RFC3339Nano), string(patch))
	if err != nil {
		return nil, err
	}
	value, _, err := d.GetSetting("sleeping_agents")
	return value, err
}

// MergeWorkspaceSleepStates updates workspace lifecycle state without replacing
// other workspaces' state when multiple clients act at the same time.
func (d *DB) MergeWorkspaceSleepStates(patch json.RawMessage) (json.RawMessage, error) {
	if d == nil || d.SQL == nil {
		return nil, fmt.Errorf("settings database unavailable")
	}
	_, err := d.SQL.Exec(`INSERT INTO settings(key,value_json,updated_at) VALUES('workspace_sleep_states',json_patch('{}',?),?)
		ON CONFLICT(key) DO UPDATE SET value_json=json_patch(settings.value_json,?),updated_at=excluded.updated_at`, string(patch), time.Now().UTC().Format(time.RFC3339Nano), string(patch))
	if err != nil {
		return nil, err
	}
	value, _, err := d.GetSetting("workspace_sleep_states")
	return value, err
}

// SetSettingsBatch upserts multiple settings atomically. When onlyIfMissing is true,
// existing keys in SQLite are preserved (used for one-time client localStorage migration).
func (d *DB) SetSettingsBatch(entries map[string]json.RawMessage, onlyIfMissing bool) (int, error) {
	if d == nil || d.SQL == nil || len(entries) == 0 {
		return 0, nil
	}
	tx, err := d.SQL.Begin()
	if err != nil {
		return 0, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	written := 0
	for rawKey, val := range entries {
		key := strings.TrimSpace(rawKey)
		if key == "" || !json.Valid(val) {
			continue
		}
		var res sql.Result
		if onlyIfMissing {
			res, err = tx.Exec(`
				INSERT OR IGNORE INTO settings(key, value_json, updated_at)
				VALUES (?, ?, ?)
			`, key, string(val), now)
		} else {
			res, err = tx.Exec(`
				INSERT INTO settings(key, value_json, updated_at)
				VALUES (?, ?, ?)
				ON CONFLICT(key) DO UPDATE SET
					value_json = excluded.value_json,
					updated_at = excluded.updated_at
			`, key, string(val), now)
		}
		if err != nil {
			_ = tx.Rollback()
			return 0, err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			written++
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return written, nil
}

// NormalizePathKey matches the UI's normalizePathKey helper for worktree path lookups.
func NormalizePathKey(p string) string {
	s := strings.TrimSpace(p)
	if s == "" {
		return ""
	}
	s = strings.ReplaceAll(s, "\\", "/")
	if s == "/" {
		return `\`
	}
	s = strings.TrimRight(s, "/")
	if wsl, ok := config.NormalizeWSLPath(s); ok {
		return wsl
	}
	if strings.HasPrefix(s, "/") && !strings.HasPrefix(s, "//") {
		return strings.ReplaceAll(s, "/", `\`)
	}
	return strings.ToLower(strings.ReplaceAll(s, "/", `\`))
}

// GetWorktreeCodexAccountID resolves the per-worktree Codex account override stored under
// the "worktree_meta" setting key, if present.
func (d *DB) GetWorktreeCodexAccountID(cwd string) string {
	key := NormalizePathKey(cwd)
	if key == "" {
		return ""
	}
	raw, ok, err := d.GetSetting("worktree_meta")
	if err != nil || !ok || len(raw) == 0 {
		return ""
	}
	var metaMap map[string]struct {
		AccountID string `json:"accountId"`
	}
	if err := json.Unmarshal(raw, &metaMap); err != nil {
		return ""
	}
	if entry, found := metaMap[key]; found && strings.TrimSpace(entry.AccountID) != "" {
		return strings.TrimSpace(entry.AccountID)
	}
	for path, entry := range metaMap {
		if NormalizePathKey(path) == key && strings.TrimSpace(entry.AccountID) != "" {
			return strings.TrimSpace(entry.AccountID)
		}
	}
	return ""
}

// IsAgentStatusHooksEnabled returns whether managed Codex lifecycle hooks are enabled
// in persisted app_settings (defaults to true when unset).
func (d *DB) IsAgentStatusHooksEnabled() bool {
	raw, ok, err := d.GetSetting("app_settings")
	if err != nil || !ok || len(raw) == 0 {
		return true
	}
	var parsed struct {
		AgentStatusHooksEnabled *bool `json:"agentStatusHooksEnabled"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || parsed.AgentStatusHooksEnabled == nil {
		return true
	}
	return *parsed.AgentStatusHooksEnabled
}

// IsLanAccessEnabled returns whether LAN Wi-Fi access (binding 0.0.0.0) is enabled
// in persisted app_settings (defaults to false for loopback-only safety).
func (d *DB) IsLanAccessEnabled() bool {
	raw, ok, err := d.GetSetting("app_settings")
	if err != nil || !ok || len(raw) == 0 {
		return false
	}
	var parsed struct {
		AllowLanAccess *bool `json:"allowLanAccess"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || parsed.AllowLanAccess == nil {
		return false
	}
	return *parsed.AllowLanAccess
}
