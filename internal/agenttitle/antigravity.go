package agenttitle

import (
	"database/sql"
	"encoding/json"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	_ "modernc.org/sqlite"
)

// AntigravityTitles reads the CLI's generated conversation names without changing its files.
// The summaries database wins over metadata because /resume can rename only the database.
func AntigravityTitles(root string) map[string]string {
	titles := make(map[string]string)
	if f, err := os.Open(filepath.Join(root, "cache", "conversation_metadata.json")); err == nil {
		var metadata struct {
			Conversations map[string]struct {
				Summary struct {
					Title string `json:"Title"`
				} `json:"summary"`
			} `json:"conversations"`
		}
		if json.NewDecoder(io.LimitReader(f, 32*1024*1024)).Decode(&metadata) == nil {
			for id, item := range metadata.Conversations {
				if len(id) <= 512 {
					if title := cleanTitle(item.Summary.Title); title != "" {
						titles[id] = title
					}
				}
			}
		}
		f.Close()
	}
	path := filepath.Join(root, "conversation_summaries.db")
	if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
		return titles
	}
	path = filepath.ToSlash(path)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	uri := (&url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro&_pragma=busy_timeout%28250%29"}).String()
	db, err := sql.Open("sqlite", uri)
	if err != nil {
		return titles
	}
	defer db.Close()
	rows, err := db.Query(`SELECT conversation_id, title FROM conversation_summaries WHERE typeof(title)='text' AND length(CAST(title AS BLOB)) BETWEEN 1 AND 4096 LIMIT 10000`)
	if err != nil {
		return titles
	}
	defer rows.Close()
	for rows.Next() {
		var id, raw string
		if rows.Scan(&id, &raw) == nil && id != "" && len(id) <= 512 {
			if title := cleanTitle(raw); title != "" {
				titles[id] = title
			}
		}
	}
	return titles
}

func cleanTitle(value string) string {
	value = strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, value))
	if value == "" || len(value) > 4096 {
		return ""
	}
	return strings.Join(strings.Fields(value), " ")
}
