package projects

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/tako-dev/tako/internal/config"
)

type Project struct {
	ID                    string  `json:"id"`
	Name                  string  `json:"name"`
	CanonicalPath         string  `json:"canonical_path"`
	DisplayPath           string  `json:"display_path"`
	DefaultCodexAccountID *string `json:"default_codex_account_id"`
	DefaultShell          *string `json:"default_shell,omitempty"`
	GitBranch             string  `json:"git_branch,omitempty"`
	GitDirty              bool    `json:"git_dirty"`
	RemoteAllowed         bool    `json:"remote_allowed"`
	SessionCount          int     `json:"session_count"`
	LastOpenedAt          string  `json:"last_opened_at,omitempty"`
	CreatedAt             string  `json:"created_at"`
	UpdatedAt             string  `json:"updated_at"`
}

type Service struct {
	db *sql.DB
}

func NewService(db *sql.DB) *Service {
	return &Service{db: db}
}

func (s *Service) List() ([]Project, error) {
	rows, err := s.db.Query(`
		SELECT p.id, p.name, p.canonical_path, p.display_path,
		       p.default_codex_account_id, p.default_shell,
		       COALESCE(p.git_branch,''), p.git_dirty, p.remote_allowed,
		       COALESCE(p.last_opened_at,''), p.created_at, p.updated_at,
		       (SELECT COUNT(*) FROM native_sessions ns WHERE ns.project_id = p.id) AS session_count
		FROM projects p
		ORDER BY COALESCE(p.last_opened_at, p.updated_at) DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []Project{}
	for rows.Next() {
		var p Project
		var dirty, remote int
		if err := rows.Scan(
			&p.ID, &p.Name, &p.CanonicalPath, &p.DisplayPath,
			&p.DefaultCodexAccountID, &p.DefaultShell,
			&p.GitBranch, &dirty, &remote,
			&p.LastOpenedAt, &p.CreatedAt, &p.UpdatedAt,
			&p.SessionCount,
		); err != nil {
			return nil, err
		}
		p.GitDirty = dirty == 1
		p.RemoteAllowed = remote == 1
		out = append(out, p)
	}
	return out, nil
}

func (s *Service) Get(id string) (*Project, error) {
	var p Project
	var dirty, remote int
	err := s.db.QueryRow(`
		SELECT p.id, p.name, p.canonical_path, p.display_path,
		       p.default_codex_account_id, p.default_shell,
		       COALESCE(p.git_branch,''), p.git_dirty, p.remote_allowed,
		       COALESCE(p.last_opened_at,''), p.created_at, p.updated_at,
		       (SELECT COUNT(*) FROM native_sessions ns WHERE ns.project_id = p.id) AS session_count
		FROM projects p WHERE p.id=?`, id).Scan(
		&p.ID, &p.Name, &p.CanonicalPath, &p.DisplayPath,
		&p.DefaultCodexAccountID, &p.DefaultShell,
		&p.GitBranch, &dirty, &remote,
		&p.LastOpenedAt, &p.CreatedAt, &p.UpdatedAt,
		&p.SessionCount,
	)
	if err != nil {
		return nil, err
	}
	p.GitDirty = dirty == 1
	p.RemoteAllowed = remote == 1
	return &p, nil
}

func (s *Service) EnsureByPath(ctx context.Context, rawPath string, name string, defaultAccID *string) (*Project, error) {
	cleanDisplay := config.CleanDisplayPath(rawPath)
	canon := config.CanonicalizePath(rawPath)
	if canon == "" {
		return nil, fmt.Errorf("invalid project path")
	}

	var existingID string
	if err := s.db.QueryRow(`SELECT id FROM projects WHERE canonical_path=?`, canon).Scan(&existingID); err == nil {
		return s.Get(existingID)
	}

	if strings.TrimSpace(name) == "" {
		name = filepath.Base(cleanDisplay)
		if name == "" || name == "." || name == `\` {
			name = cleanDisplay
		}
	}

	branch, dirty := detectGitInfo(ctx, cleanDisplay)
	id := "prj_" + uuid.NewString()[:8]
	now := time.Now().UTC().Format(time.RFC3339)
	dirtyInt := 0
	if dirty {
		dirtyInt = 1
	}

	_, err := s.db.Exec(`INSERT INTO projects(id, name, canonical_path, display_path, default_codex_account_id, git_branch, git_dirty, remote_allowed, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
		id, name, canon, cleanDisplay, defaultAccID, branch, dirtyInt, now, now)
	if err != nil {
		return nil, err
	}
	return s.Get(id)
}

func (s *Service) Update(id string, name *string, defaultAccID *string, clearDefaultAcc bool, defaultShell *string, remoteAllowed *bool) (*Project, error) {
	if _, err := s.Get(id); err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if name != nil && strings.TrimSpace(*name) != "" {
		if _, err := s.db.Exec(`UPDATE projects SET name=?, updated_at=? WHERE id=?`, strings.TrimSpace(*name), now, id); err != nil {
			return nil, err
		}
	}
	if clearDefaultAcc {
		if _, err := s.db.Exec(`UPDATE projects SET default_codex_account_id=NULL, updated_at=? WHERE id=?`, now, id); err != nil {
			return nil, err
		}
	} else if defaultAccID != nil {
		if _, err := s.db.Exec(`UPDATE projects SET default_codex_account_id=?, updated_at=? WHERE id=?`, *defaultAccID, now, id); err != nil {
			return nil, err
		}
	}
	if defaultShell != nil {
		if _, err := s.db.Exec(`UPDATE projects SET default_shell=?, updated_at=? WHERE id=?`, *defaultShell, now, id); err != nil {
			return nil, err
		}
	}
	if remoteAllowed != nil {
		v := 0
		if *remoteAllowed {
			v = 1
		}
		if _, err := s.db.Exec(`UPDATE projects SET remote_allowed=?, updated_at=? WHERE id=?`, v, now, id); err != nil {
			return nil, err
		}
	}
	return s.Get(id)
}

func (s *Service) Delete(id string) error {
	res, err := s.db.Exec(`DELETE FROM projects WHERE id=?`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func detectGitInfo(ctx context.Context, dir string) (branch string, dirty bool) {
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return "", false
	}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(cctx, "git", "-C", dir, "rev-parse", "--abbrev-ref", "HEAD").Output()
	if err != nil {
		return "", false
	}
	branch = strings.TrimSpace(string(out))
	st, err := exec.CommandContext(cctx, "git", "-C", dir, "status", "--porcelain").Output()
	if err == nil && len(strings.TrimSpace(string(st))) > 0 {
		dirty = true
	}
	return branch, dirty
}
