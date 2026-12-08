package accounts

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/storage"
	_ "modernc.org/sqlite"
)

func TestSharedCodexSqliteEnvAndGoalMigration(t *testing.T) {
	tmp := t.TempDir()
	db, err := storage.Open(filepath.Join(tmp, "tako.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	homesDir := filepath.Join(tmp, "homes", "codex")
	sharedCodexRoot := filepath.Join(tmp, "dot-codex")
	sharedSessions := filepath.Join(sharedCodexRoot, "sessions")

	svc := NewService(db.SQL, homesDir)
	ctx := context.Background()

	// Create two secondary Codex homes before enabling shared sessions/sqlite
	homeA := filepath.Join(tmp, "importA")
	homeB := filepath.Join(tmp, "importB")
	if err := os.MkdirAll(homeA, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(homeB, 0o700); err != nil {
		t.Fatal(err)
	}

	seedGoalsDB := func(dbPath string, rows [][3]string) {
		t.Helper()
		sq, err := sql.Open("sqlite", dbPath+"?_pragma=journal_mode(WAL)")
		if err != nil {
			t.Fatal(err)
		}
		defer sq.Close()
		_, err = sq.Exec(`
			CREATE TABLE _sqlx_migrations (version BIGINT PRIMARY KEY, description TEXT NOT NULL);
			INSERT INTO _sqlx_migrations VALUES (1, 'init_goals');
			CREATE TABLE thread_goals (
				thread_id TEXT PRIMARY KEY,
				objective TEXT NOT NULL,
				status TEXT NOT NULL
			);
		`)
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range rows {
			if _, err := sq.Exec(`INSERT INTO thread_goals(thread_id, objective, status) VALUES (?, ?, ?)`, r[0], r[1], r[2]); err != nil {
				t.Fatal(err)
			}
		}
	}

	// homeA has goal for thread-1 (active)
	seedGoalsDB(filepath.Join(homeA, "goals_1.sqlite"), [][3]string{
		{"thread-1", "Fix Playwright E2E suite", "active"},
	})
	// homeB has stale status for thread-1 ("paused") plus a unique goal for thread-2 ("active")
	seedGoalsDB(filepath.Join(homeB, "goals_1.sqlite"), [][3]string{
		{"thread-1", "Stale objective", "paused"},
		{"thread-2", "Optimize bundle size", "active"},
	})

	accA, err := svc.ImportCodexHome(ctx, "Acc A", homeA)
	if err != nil {
		t.Fatal(err)
	}
	accB, err := svc.ImportCodexHome(ctx, "Acc B", homeB)
	if err != nil {
		t.Fatal(err)
	}

	if err := svc.EnableSharedCodexSessions(sharedSessions); err != nil {
		t.Fatalf("EnableSharedCodexSessions: %v", err)
	}

	// 1. Verify CodexEnv isolates CODEX_HOME per account while sharing CODEX_SQLITE_HOME
	t.Setenv("CODEX_HOME", `C:\stale-home`)
	t.Setenv("CODEX_SQLITE_HOME", `C:\stale-sqlite`)
	envA := svc.CodexEnv(accA.HomePath)
	envB := svc.CodexEnv(accB.HomePath)

	findVar := func(env []string, key string) string {
		prefix := key + "="
		var val string
		for _, kv := range env {
			if strings.HasPrefix(strings.ToUpper(kv), strings.ToUpper(prefix)) {
				val = kv[len(prefix):]
			}
		}
		return val
	}
	if got := findVar(envA, "CODEX_HOME"); got != accA.HomePath {
		t.Fatalf("envA CODEX_HOME = %q, want %q", got, accA.HomePath)
	}
	if got := findVar(envB, "CODEX_HOME"); got != accB.HomePath {
		t.Fatalf("envB CODEX_HOME = %q, want %q", got, accB.HomePath)
	}
	if gotA, gotB := findVar(envA, "CODEX_SQLITE_HOME"), findVar(envB, "CODEX_SQLITE_HOME"); gotA == "" || gotA != gotB {
		t.Fatalf("expected matching non-empty CODEX_SQLITE_HOME, got %q vs %q", gotA, gotB)
	}

	// 2. Verify automatic SQLite merge is disabled during EnableSharedCodexSessions
	sharedGoalsPath := filepath.Join(sharedCodexRoot, "goals_1.sqlite")
	if _, err := os.Stat(sharedGoalsPath); !os.IsNotExist(err) {
		t.Fatalf("expected automatic SQLite merge to be disabled, but %s exists", sharedGoalsPath)
	}

	// 3. Verify manual helper ensureSharedSqliteGoalsForHome still merges cleanly when explicitly invoked
	svc.ensureSharedSqliteGoalsForHome(accA.HomePath)
	svc.ensureSharedSqliteGoalsForHome(accB.HomePath)

	sharedDB, err := sql.Open("sqlite", sharedGoalsPath)
	if err != nil {
		t.Fatal(err)
	}
	defer sharedDB.Close()

	gotGoals := make(map[string][2]string)
	rows, err := sharedDB.Query(`SELECT thread_id, objective, status FROM thread_goals`)
	if err != nil {
		t.Fatalf("query shared goals_1.sqlite: %v", err)
	}
	defer rows.Close()
	for rows.Next() {
		var tid, obj, st string
		if err := rows.Scan(&tid, &obj, &st); err != nil {
			t.Fatal(err)
		}
		gotGoals[tid] = [2]string{obj, st}
	}
	if len(gotGoals) != 2 {
		t.Fatalf("expected 2 merged goals in shared goals_1.sqlite, got %+v", gotGoals)
	}
	if gotGoals["thread-1"] != ([2]string{"Fix Playwright E2E suite", "active"}) {
		t.Fatalf("unexpected thread-1 goal: %+v", gotGoals["thread-1"])
	}
	if gotGoals["thread-2"] != ([2]string{"Optimize bundle size", "active"}) {
		t.Fatalf("unexpected thread-2 goal: %+v", gotGoals["thread-2"])
	}

	// 3. Verify merge stamp marker was written and re-running EnsureAllCodexSharedSessions is idempotent
	if _, err := os.Stat(filepath.Join(homeA, sqliteGoalsMergeMarkerFile)); err != nil {
		t.Fatalf("expected merge marker in homeA: %v", err)
	}
	if err := svc.EnsureAllCodexSharedSessions(); err != nil {
		t.Fatalf("second EnsureAllCodexSharedSessions: %v", err)
	}
}
