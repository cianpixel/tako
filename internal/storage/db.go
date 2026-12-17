package storage

import (
	"database/sql"
	"fmt"
	"io"
	"os"
	"time"

	_ "modernc.org/sqlite"
)

type DB struct {
	SQL *sql.DB
}

type migration struct {
	version int
	sql     string
}

var migrations = []migration{
	{
		version: 1,
		sql: `
CREATE TABLE IF NOT EXISTS providers (
    id                TEXT PRIMARY KEY,
    cli_path          TEXT,
    detected_version  TEXT,
    capabilities_json TEXT NOT NULL,
    probed_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
    id                TEXT PRIMARY KEY,
    provider          TEXT NOT NULL,
    display_name      TEXT NOT NULL,
    home_path         TEXT,
    source_type       TEXT NOT NULL,
    identity_label    TEXT,
    status            TEXT NOT NULL DEFAULT 'unknown',
    status_reason     TEXT,
    is_global_default INTEGER NOT NULL DEFAULT 0,
    last_checked_at   TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    UNIQUE(provider, home_path)
);

CREATE TABLE IF NOT EXISTS projects (
    id                       TEXT PRIMARY KEY,
    name                     TEXT NOT NULL,
    canonical_path           TEXT NOT NULL UNIQUE,
    display_path             TEXT NOT NULL,
    default_codex_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    default_shell            TEXT,
    git_branch               TEXT,
    git_dirty                INTEGER DEFAULT 0,
    remote_allowed           INTEGER NOT NULL DEFAULT 1,
    last_opened_at           TEXT,
    created_at               TEXT NOT NULL,
    updated_at               TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS native_sessions (
    id                TEXT PRIMARY KEY,
    provider          TEXT NOT NULL,
    owner_account_id  TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    last_account_id   TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    native_session_id TEXT NOT NULL,
    project_id        TEXT REFERENCES projects(id) ON DELETE SET NULL,
    raw_cwd           TEXT,
    title             TEXT NOT NULL,
    model             TEXT,
    turn_count        INTEGER NOT NULL DEFAULT 0,
    source_path       TEXT NOT NULL,
    source_mtime_ns   INTEGER NOT NULL DEFAULT 0,
    source_offset     INTEGER NOT NULL DEFAULT 0,
    availability      TEXT NOT NULL DEFAULT 'available',
    resumability      TEXT NOT NULL DEFAULT 'resumable',
    resumability_note TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    last_active_at    TEXT NOT NULL,
    UNIQUE(provider, owner_account_id, native_session_id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_project_active ON native_sessions(project_id, last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_last_account   ON native_sessions(last_account_id, last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_provider       ON native_sessions(provider, last_active_at DESC);

CREATE TABLE IF NOT EXISTS session_previews (
    session_id               TEXT PRIMARY KEY REFERENCES native_sessions(id) ON DELETE CASCADE,
    first_prompt             TEXT,
    latest_user_prompt       TEXT,
    latest_assistant_preview TEXT,
    updated_at               TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS session_fts USING fts5(
    session_id UNINDEXED,
    title,
    first_prompt,
    latest_preview,
    searchable_text,
    tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS terminal_sessions (
    id                   TEXT PRIMARY KEY,
    project_id           TEXT REFERENCES projects(id) ON DELETE SET NULL,
    account_id           TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    resumed_session_id   TEXT REFERENCES native_sessions(id) ON DELETE SET NULL,
    title                TEXT NOT NULL,
    shell                TEXT NOT NULL,
    command              TEXT,
    cwd                  TEXT NOT NULL,
    cols                 INTEGER NOT NULL,
    rows                 INTEGER NOT NULL,
    pid                  INTEGER,
    status               TEXT NOT NULL,
    exit_code            INTEGER,
    controller_client_id TEXT,
    created_at           TEXT NOT NULL,
    exited_at            TEXT
);

CREATE TABLE IF NOT EXISTS paired_devices (
    id            TEXT PRIMARY KEY,
    device_name   TEXT NOT NULL,
    token_hash    TEXT NOT NULL UNIQUE,
    permissions   TEXT NOT NULL,
    last_seen_at  TEXT,
    revoked_at    TEXT,
    created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key        TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
`,
	},
	{
		version: 2,
		sql: `
CREATE TABLE IF NOT EXISTS handoffs (
    id                 TEXT PRIMARY KEY,
    source_session_id  TEXT NOT NULL REFERENCES native_sessions(id) ON DELETE CASCADE,
    target_terminal_id TEXT,
    source_account_id  TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    target_account_id  TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    provider           TEXT NOT NULL,
    summary_prompt     TEXT NOT NULL,
    created_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_handoffs_source ON handoffs(source_session_id, created_at DESC);
`,
	},
	{
		version: 3,
		sql: `
CREATE INDEX IF NOT EXISTS idx_sessions_source_path ON native_sessions(source_path, owner_account_id);
`,
	},
	{
		version: 4,
		sql: `
CREATE TABLE IF NOT EXISTS workspace_tasks (
    id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspace_tasks_updated ON workspace_tasks(updated_at DESC);
`,
	},
	{
		version: 5,
		sql: `
CREATE TABLE IF NOT EXISTS activity_events (
    activity_key TEXT PRIMARY KEY,
    terminal_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    provider TEXT NOT NULL,
    title TEXT NOT NULL,
    preview TEXT NOT NULL,
    cwd TEXT NOT NULL,
    project_id TEXT,
    occurred_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_events_time ON activity_events(occurred_at DESC);
`,
	},
}

func Open(dbPath string) (*DB, error) {
	dsn := dbPath + "?_pragma=journal_mode(WAL)&_pragma=foreign_keys(ON)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)"
	sqlDB, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// SQLite handles single-writer best with bounded pool
	sqlDB.SetMaxOpenConns(4)
	sqlDB.SetMaxIdleConns(2)

	db := &DB{SQL: sqlDB}
	if err := db.migrate(dbPath); err != nil {
		sqlDB.Close()
		return nil, err
	}
	if err := db.ensureIndependentSchemas(); err != nil {
		sqlDB.Close()
		return nil, err
	}
	return db, nil
}

// Some existing installations have migration versions from a different schema
// lineage. The two independent feature tables use idempotent CREATE statements,
// so ensure them even when a higher version number would skip their migrations.
func (d *DB) ensureIndependentSchemas() error {
	tx, err := d.SQL.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, m := range migrations {
		if m.version != 4 && m.version != 5 {
			continue
		}
		if _, err := tx.Exec(m.sql); err != nil {
			return fmt.Errorf("ensure schema v%d: %w", m.version, err)
		}
	}
	return tx.Commit()
}

func (d *DB) Close() error {
	if d == nil || d.SQL == nil {
		return nil
	}
	return d.SQL.Close()
}

func (d *DB) migrate(dbPath string) error {
	if _, err := d.SQL.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);`); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}

	var current int
	_ = d.SQL.QueryRow(`SELECT COALESCE(MAX(version), 0) FROM schema_migrations`).Scan(&current)

	needsMigration := false
	for _, m := range migrations {
		if m.version > current {
			needsMigration = true
			break
		}
	}
	if !needsMigration {
		return nil
	}

	// Backup existing non-empty DB file before applying migrations
	if info, err := os.Stat(dbPath); err == nil && info.Size() > 0 && current > 0 {
		_ = copyFile(dbPath, fmt.Sprintf("%s.bak.%s", dbPath, time.Now().Format("20060102-150405")))
	}

	for _, m := range migrations {
		if m.version <= current {
			continue
		}
		tx, err := d.SQL.Begin()
		if err != nil {
			return err
		}
		if _, err := tx.Exec(m.sql); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("migration v%d failed: %w", m.version, err)
		}
		if _, err := tx.Exec(`INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)`, m.version, time.Now().UTC().Format(time.RFC3339)); err != nil {
			_ = tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, in)
	return err
}
