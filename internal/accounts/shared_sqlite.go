package accounts

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
	_ "modernc.org/sqlite"
)

const sqliteGoalsMergeMarkerFile = ".tako-goals-merged.json"

// ensureSharedSqliteGoalsForHome merges any existing /goal SQLite rows (goals_*.sqlite and
// legacy thread_goals in state_*.sqlite) from a secondary CODEX_HOME into sharedSqliteDir.
// Once merged, a stamp marker records file size & mtime so subsequent startups cost zero SQLite I/O.
func (s *Service) ensureSharedSqliteGoalsForHome(codexHome string) {
	sharedDir := s.SharedCodexSqliteDir()
	if sharedDir == "" || strings.TrimSpace(codexHome) == "" {
		return
	}
	srcCanon := config.CanonicalizePath(codexHome)
	dstCanon := config.CanonicalizePath(sharedDir)
	if srcCanon == "" || dstCanon == "" || strings.EqualFold(srcCanon, dstCanon) {
		return
	}

	entries, err := os.ReadDir(codexHome)
	if err != nil {
		return
	}

	markerPath := filepath.Join(codexHome, sqliteGoalsMergeMarkerFile)
	mergedStamps := make(map[string]string)
	if raw, err := os.ReadFile(markerPath); err == nil {
		_ = json.Unmarshal(raw, &mergedStamps)
	}

	dirty := false
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		lower := strings.ToLower(name)
		isGoalsDB := strings.HasPrefix(lower, "goals_") && strings.HasSuffix(lower, ".sqlite")
		isLegacyStateDB := strings.HasPrefix(lower, "state_") && strings.HasSuffix(lower, ".sqlite")
		if !isGoalsDB && !isLegacyStateDB {
			continue
		}

		info, err := entry.Info()
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			continue
		}
		stamp := fmt.Sprintf("%d:%d", info.Size(), info.ModTime().UnixNano())
		if mergedStamps[name] == stamp {
			continue
		}

		srcFile := filepath.Join(codexHome, name)
		dstFile := filepath.Join(sharedDir, name)
		onlyTable := ""
		if isLegacyStateDB {
			onlyTable = "thread_goals"
		}
		if err := mergeCodexSqliteTables(srcFile, dstFile, onlyTable); err == nil {
			mergedStamps[name] = stamp
			dirty = true
		}
	}

	if dirty {
		if raw, err := json.MarshalIndent(mergedStamps, "", "  "); err == nil {
			_ = writeFileAtomic(markerPath, append(raw, '\n'), 0o600)
		}
	}
}

func quoteSqliteIdent(ident string) string {
	return `"` + strings.ReplaceAll(ident, `"`, `""`) + `"`
}

func quoteSqliteLiteral(val string) string {
	return `'` + strings.ReplaceAll(val, `'`, `''`) + `'`
}

// mergeCodexSqliteTables safely merges user tables from srcPath into dstPath without
// hardcoding column schemas or touching _sqlx_migrations.
func mergeCodexSqliteTables(srcPath, dstPath, onlyTable string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if _, err := os.Stat(dstPath); os.IsNotExist(err) {
		if onlyTable != "" {
			// Do not clone an entire multi-MB state_*.sqlite just for legacy thread_goals when target doesn't exist yet.
			return nil
		}
		if err := os.MkdirAll(filepath.Dir(dstPath), 0o700); err != nil {
			return err
		}
		srcDB, err := sql.Open("sqlite", srcPath+"?_pragma=busy_timeout(2500)")
		if err != nil {
			return err
		}
		defer srcDB.Close()
		_, err = srcDB.ExecContext(ctx, "VACUUM INTO "+quoteSqliteLiteral(dstPath))
		return err
	}

	dstDB, err := sql.Open("sqlite", dstPath+"?_pragma=busy_timeout(3000)&_pragma=journal_mode(WAL)")
	if err != nil {
		return err
	}
	defer dstDB.Close()

	conn, err := dstDB.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()

	if _, err := conn.ExecContext(ctx, "ATTACH DATABASE "+quoteSqliteLiteral(srcPath)+" AS tako_src"); err != nil {
		return err
	}
	defer func() {
		_, _ = conn.ExecContext(context.Background(), "DETACH DATABASE tako_src")
	}()

	rows, err := conn.QueryContext(ctx, `
		SELECT s.name
		FROM tako_src.sqlite_master s
		INNER JOIN main.sqlite_master m ON m.type = 'table' AND m.name = s.name
		WHERE s.type = 'table'
		  AND s.name NOT LIKE 'sqlite_%'
		  AND s.name NOT LIKE '_sqlx_%'
	`)
	if err != nil {
		return err
	}
	var tables []string
	for rows.Next() {
		var name string
		if rows.Scan(&name) == nil {
			if onlyTable == "" || strings.EqualFold(name, onlyTable) {
				tables = append(tables, name)
			}
		}
	}
	_ = rows.Close()

	for _, tbl := range tables {
		mainCols, err := readSqliteTableColumns(ctx, conn, "main", tbl)
		if err != nil || len(mainCols) == 0 {
			continue
		}
		srcCols, err := readSqliteTableColumns(ctx, conn, "tako_src", tbl)
		if err != nil || len(srcCols) == 0 {
			continue
		}
		srcSet := make(map[string]bool, len(srcCols))
		for _, c := range srcCols {
			srcSet[strings.ToLower(c)] = true
		}
		var commonQuoted []string
		for _, c := range mainCols {
			if srcSet[strings.ToLower(c)] {
				commonQuoted = append(commonQuoted, quoteSqliteIdent(c))
			}
		}
		if len(commonQuoted) == 0 {
			continue
		}
		colList := strings.Join(commonQuoted, ", ")
		qTbl := quoteSqliteIdent(tbl)
		stmt := fmt.Sprintf("INSERT OR IGNORE INTO main.%s (%s) SELECT %s FROM tako_src.%s", qTbl, colList, colList, qTbl)
		if _, err := conn.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

func readSqliteTableColumns(ctx context.Context, conn *sql.Conn, schema, table string) ([]string, error) {
	rows, err := conn.QueryContext(ctx, fmt.Sprintf("PRAGMA %s.table_info(%s)", schema, quoteSqliteIdent(table)))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var cols []string
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull int
		var dflt sql.NullString
		var pk int
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err == nil && name != "" {
			cols = append(cols, name)
		}
	}
	return cols, rows.Err()
}
