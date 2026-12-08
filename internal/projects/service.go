package projects

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/cianpixel/tako/internal/config"
	"github.com/google/uuid"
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
	worktreeMu    sync.Mutex
	worktreeLocks map[string]chan struct{}
	db            *sql.DB
	prepMu        sync.Mutex
	prepTrimMu    sync.Mutex
	preparations  map[string]*preparedWorktreeEntry
	baseFetches   map[string]time.Time
	scanMu        sync.Mutex
	inflight      map[string]*inflightWorktreeScan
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

// FindByPath looks up an already-registered project matching rawPath (never auto-creates one).
func (s *Service) FindByPath(rawPath string) (*Project, error) {
	canon := config.CanonicalizePath(rawPath)
	if canon == "" {
		return nil, nil
	}
	var existingID string
	if err := s.db.QueryRow(`SELECT id FROM projects WHERE canonical_path=?`, canon).Scan(&existingID); err == nil {
		return s.Get(existingID)
	}
	return nil, nil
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
	// Link any previously indexed unattached sessions matching this project's path.
	_, _ = s.db.Exec(`UPDATE native_sessions SET project_id=? WHERE project_id IS NULL AND lower(rtrim(replace(raw_cwd, '/', '\'), '\')) = lower(rtrim(replace(?, '/', '\'), '\'))`, id, cleanDisplay)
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
	release, err := s.lockWorktreeOperations(context.Background(), id)
	if err != nil {
		return err
	}
	defer release()
	s.discardProjectPreparations(context.Background(), id)
	res, err := s.db.Exec(`DELETE FROM projects WHERE id=?`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return sql.ErrNoRows
	}
	_, _ = s.db.Exec(`UPDATE native_sessions SET project_id=NULL WHERE project_id=?`, id)
	return nil
}

func detectGitInfo(ctx context.Context, dir string) (branch string, dirty bool) {
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return "", false
	}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := config.HideWindow(projectGitCommand(cctx, "-C", dir, "rev-parse", "--abbrev-ref", "HEAD")).Output()
	if err != nil {
		return "", false
	}
	branch = strings.TrimSpace(string(out))
	st, err := config.HideWindow(projectGitCommand(cctx, "-C", dir, "status", "--porcelain")).Output()
	if err == nil && len(strings.TrimSpace(string(st))) > 0 {
		dirty = true
	}
	return branch, dirty
}

type NestedRepoCandidate struct {
	Path        string `json:"path"`
	DisplayName string `json:"display_name"`
	Depth       int    `json:"depth"`
}

type InspectFolderResult struct {
	SelectedPath     string                `json:"selected_path"`
	SelectedPathKind string                `json:"selected_path_kind"` // "git_repo" | "non_git_folder"
	Repos            []NestedRepoCandidate `json:"repos"`
}

type CloneTargetCheckResult struct {
	Status              string `json:"status"` // "free" | "taken"
	FolderName          string `json:"folder_name"`
	Reason              string `json:"reason,omitempty"` // "other-repository" | "not-empty"
	SuggestedFolderName string `json:"suggested_folder_name,omitempty"`
}

func isGitRepoDir(ctx context.Context, dir string) bool {
	if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
		return true
	}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return config.HideWindow(projectGitCommand(cctx, "-C", dir, "rev-parse", "--git-dir")).Run() == nil
}

var ignoredNestedDirs = map[string]bool{
	".git":            true,
	"node_modules":    true,
	"vendor":          true,
	"dist":            true,
	"build":           true,
	".next":           true,
	".nuxt":           true,
	".svelte-kit":     true,
	".turbo":          true,
	"target":          true,
	"out":             true,
	"bin":             true,
	"obj":             true,
	".venv":           true,
	"venv":            true,
	"__pycache__":     true,
	".tako-worktrees": true,
}

// InspectFolder checks if rawPath is a Git repository or a non-git folder (and scans up to 3 levels deep for nested Git repositories).
func (s *Service) InspectFolder(ctx context.Context, rawPath string) (*InspectFolderResult, error) {
	cleanPath := config.CleanDisplayPath(rawPath)
	info, err := os.Stat(cleanPath)
	if err != nil || !info.IsDir() {
		return nil, fmt.Errorf("folder does not exist: %s", cleanPath)
	}
	if isGitRepoDir(ctx, cleanPath) {
		return &InspectFolderResult{
			SelectedPath:     cleanPath,
			SelectedPathKind: "git_repo",
			Repos:            []NestedRepoCandidate{},
		}, nil
	}

	type queueItem struct {
		path  string
		depth int
	}
	queue := []queueItem{{path: cleanPath, depth: 0}}
	var repos []NestedRepoCandidate
	const maxDepth = 3
	const maxRepos = 64

	for len(queue) > 0 && len(repos) < maxRepos {
		cur := queue[0]
		queue = queue[1:]
		if cur.depth >= maxDepth {
			continue
		}
		entries, err := os.ReadDir(cur.path)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !e.IsDir() {
				continue
			}
			name := e.Name()
			if strings.HasPrefix(name, ".") || ignoredNestedDirs[strings.ToLower(name)] {
				continue
			}
			childPath := filepath.Join(cur.path, name)
			if _, err := os.Stat(filepath.Join(childPath, ".git")); err == nil {
				repos = append(repos, NestedRepoCandidate{
					Path:        childPath,
					DisplayName: name,
					Depth:       cur.depth + 1,
				})
				if len(repos) >= maxRepos {
					break
				}
				continue
			}
			queue = append(queue, queueItem{path: childPath, depth: cur.depth + 1})
		}
	}

	if repos == nil {
		repos = []NestedRepoCandidate{}
	}
	return &InspectFolderResult{
		SelectedPath:     cleanPath,
		SelectedPathKind: "non_git_folder",
		Repos:            repos,
	}, nil
}

// ResolveDroppedFolder resolves a folder dropped onto the sidebar into its full host path and inspects it.
// If rawPath is already an absolute path, it inspects it directly. Otherwise, it locates the directory
// matching folderName (and childNames fingerprint) under common workspace roots (Desktop, Home, known project parents).
func (s *Service) ResolveDroppedFolder(ctx context.Context, rawPath, folderName string, childNames []string) (*InspectFolderResult, error) {
	p := strings.TrimSpace(rawPath)
	if p != "" && filepath.IsAbs(p) {
		if info, err := os.Stat(p); err == nil && info.IsDir() {
			return s.InspectFolder(ctx, p)
		}
	}

	name := strings.TrimSpace(folderName)
	if name == "" && p != "" {
		name = filepath.Base(p)
	}
	if name == "" || name == "." || name == ".." {
		return nil, fmt.Errorf("could not resolve dropped folder path")
	}

	// Build candidate parent directories to search
	var searchRoots []string
	seenRoot := map[string]bool{}
	addRoot := func(dir string) {
		clean := config.CleanDisplayPath(dir)
		if clean == "" {
			return
		}
		key := strings.ToLower(clean)
		if seenRoot[key] {
			return
		}
		if info, err := os.Stat(clean); err == nil && info.IsDir() {
			seenRoot[key] = true
			searchRoots = append(searchRoots, clean)
		}
	}

	// 1. Parents of already registered projects
	if prjs, err := s.List(); err == nil {
		for _, prj := range prjs {
			if prj.DisplayPath != "" {
				addRoot(filepath.Dir(prj.DisplayPath))
			}
		}
	}

	// 2. User Home, Desktop, OneDrive Desktop, Documents, Downloads, tako/projects
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		addRoot(filepath.Join(home, "Desktop"))
		addRoot(filepath.Join(home, "OneDrive", "Desktop"))
		addRoot(home)
		addRoot(filepath.Join(home, "tako", "projects"))
		addRoot(filepath.Join(home, "Projects"))
		addRoot(filepath.Join(home, "Repos"))
		addRoot(filepath.Join(home, "source", "repos"))
		addRoot(filepath.Join(home, "Documents"))
		addRoot(filepath.Join(home, "Downloads"))
	}

	// 3. Root of active drives (C:\ through Z:\)
	for letter := 'C'; letter <= 'Z'; letter++ {
		drv := fmt.Sprintf(`%c:\`, letter)
		if info, err := os.Stat(drv); err != nil || !info.IsDir() {
			continue
		}
		addRoot(drv)
		addRoot(filepath.Join(drv, "Projects"))
		addRoot(filepath.Join(drv, "Repos"))
		addRoot(filepath.Join(drv, "Workspace"))
		addRoot(filepath.Join(drv, "Work"))
		addRoot(filepath.Join(drv, "Dev"))
	}

	var candidates []string
	seenCand := map[string]bool{}
	addCand := func(cand string) {
		key := strings.ToLower(cand)
		if !seenCand[key] {
			seenCand[key] = true
			candidates = append(candidates, cand)
		}
	}

	for _, root := range searchRoots {
		direct := filepath.Join(root, name)
		if info, err := os.Stat(direct); err == nil && info.IsDir() {
			addCand(direct)
		}
		// Also check 1 level deeper inside Desktop / Home
		entries, err := os.ReadDir(root)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
				continue
			}
			sub := filepath.Join(root, e.Name(), name)
			if info, err := os.Stat(sub); err == nil && info.IsDir() {
				addCand(sub)
			}
		}
	}

	if len(candidates) == 0 {
		return nil, fmt.Errorf("could not resolve full path for dropped folder %q", name)
	}

	bestPath := candidates[0]
	if len(candidates) > 1 && len(childNames) > 0 {
		bestScore := -1
		for _, cand := range candidates {
			score := 0
			for _, cn := range childNames {
				if _, err := os.Stat(filepath.Join(cand, cn)); err == nil {
					score++
				}
			}
			if score > bestScore {
				bestScore = score
				bestPath = cand
			}
		}
	}

	return s.InspectFolder(ctx, bestPath)
}

func deriveRepoNameFromURL(rawURL string) (name string, owner string) {
	u := strings.TrimSpace(rawURL)
	u = strings.TrimSuffix(u, "/")
	u = strings.TrimSuffix(u, ".git")
	u = strings.TrimSuffix(u, "/")
	if idx := strings.Index(u, ":"); idx > 0 && !strings.Contains(u, "://") {
		u = u[idx+1:]
	}
	u = strings.ReplaceAll(u, `\`, "/")
	parts := strings.Split(u, "/")
	var cleanParts []string
	for _, p := range parts {
		if t := strings.TrimSpace(p); t != "" {
			cleanParts = append(cleanParts, t)
		}
	}
	if len(cleanParts) == 0 {
		return "repository", ""
	}
	name = cleanParts[len(cleanParts)-1]
	if len(cleanParts) >= 2 {
		candOwner := cleanParts[len(cleanParts)-2]
		if !strings.Contains(candOwner, ":") && !strings.Contains(candOwner, ".") {
			owner = candOwner
		}
	}
	return name, owner
}

func isDirNonEmpty(p string) (exists bool, nonEmpty bool) {
	info, err := os.Stat(p)
	if err != nil {
		return false, false
	}
	if !info.IsDir() {
		return true, true
	}
	entries, err := os.ReadDir(p)
	if err != nil {
		return true, true
	}
	return true, len(entries) > 0
}

// CheckCloneTarget checks whether destination/folderName is available or taken, and suggests an alternative name if taken.
func (s *Service) CheckCloneTarget(rawURL, destination, customFolderName string) (*CloneTargetCheckResult, error) {
	dest := config.CleanDisplayPath(destination)
	if dest == "" {
		return nil, fmt.Errorf("destination folder is required")
	}
	derivedName, owner := deriveRepoNameFromURL(rawURL)
	folderName := strings.TrimSpace(customFolderName)
	if folderName == "" {
		folderName = derivedName
	}
	if folderName == "" || folderName == "." || folderName == ".." || strings.ContainsAny(folderName, `/\`) {
		return nil, fmt.Errorf("invalid repository folder name")
	}

	targetPath := filepath.Join(dest, folderName)
	exists, nonEmpty := isDirNonEmpty(targetPath)
	if !exists || !nonEmpty {
		return &CloneTargetCheckResult{
			Status:     "free",
			FolderName: folderName,
		}, nil
	}

	reason := "not-empty"
	if _, err := os.Stat(filepath.Join(targetPath, ".git")); err == nil {
		reason = "other-repository"
	}

	var candidates []string
	if owner != "" {
		candidates = append(candidates, fmt.Sprintf("%s-%s", folderName, owner))
	}
	for i := 2; i <= 21; i++ {
		candidates = append(candidates, fmt.Sprintf("%s-%d", folderName, i))
	}
	suggested := ""
	for _, cand := range candidates {
		_, candNonEmpty := isDirNonEmpty(filepath.Join(dest, cand))
		if !candNonEmpty {
			suggested = cand
			break
		}
	}

	return &CloneTargetCheckResult{
		Status:              "taken",
		FolderName:          folderName,
		Reason:              reason,
		SuggestedFolderName: suggested,
	}, nil
}

// CloneFromURL clones a Git repository into destination/folderName and registers it as a Tako Project.
func (s *Service) CloneFromURL(ctx context.Context, rawURL, destination, customFolderName string) (*Project, error) {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return nil, fmt.Errorf("Git URL is required")
	}
	dest := config.CleanDisplayPath(destination)
	if dest == "" {
		return nil, fmt.Errorf("parent folder is required")
	}
	derivedName, _ := deriveRepoNameFromURL(rawURL)
	folderName := strings.TrimSpace(customFolderName)
	if folderName == "" {
		folderName = derivedName
	}
	if folderName == "" || folderName == "." || folderName == ".." || strings.ContainsAny(folderName, `/\`) {
		return nil, fmt.Errorf("invalid folder name: %q", folderName)
	}

	if err := os.MkdirAll(dest, 0o755); err != nil {
		return nil, fmt.Errorf("failed to create parent folder: %w", err)
	}
	targetPath := filepath.Join(dest, folderName)
	if _, nonEmpty := isDirNonEmpty(targetPath); nonEmpty {
		return nil, fmt.Errorf("folder %q already exists and is not empty", targetPath)
	}

	cctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	cmd := config.HideWindow(projectGitCommand(cctx, "clone", "--", rawURL, targetPath))
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	if out, err := cmd.CombinedOutput(); err != nil {
		return nil, fmt.Errorf("git clone failed: %s", strings.TrimSpace(string(out)))
	}

	return s.EnsureByPath(ctx, targetPath, folderName, nil)
}

// CreateNewRepo creates a new project folder at parentPath/name, initializes Git with an empty initial commit, and registers it.
func (s *Service) CreateNewRepo(ctx context.Context, parentPath, name string) (*Project, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, fmt.Errorf("project name is required")
	}
	if name == "." || name == ".." || strings.ContainsAny(name, `/\`) {
		return nil, fmt.Errorf("invalid project name: %q", name)
	}
	parent := config.CleanDisplayPath(parentPath)
	if parent == "" {
		return nil, fmt.Errorf("parent location is required")
	}
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return nil, fmt.Errorf("failed to create parent directory: %w", err)
	}

	targetPath := filepath.Join(parent, name)
	canon := config.CanonicalizePath(targetPath)
	var existingID string
	if err := s.db.QueryRow(`SELECT id FROM projects WHERE canonical_path=?`, canon).Scan(&existingID); err == nil {
		return s.Get(existingID)
	}

	exists, nonEmpty := isDirNonEmpty(targetPath)
	if exists && nonEmpty {
		return nil, fmt.Errorf("folder %q already exists and is not empty", name)
	}
	createdDir := false
	if !exists {
		if err := os.MkdirAll(targetPath, 0o755); err != nil {
			return nil, fmt.Errorf("failed to create directory: %w", err)
		}
		createdDir = true
	}

	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if out, err := config.HideWindow(projectGitCommand(cctx, "-C", targetPath, "init")).CombinedOutput(); err != nil {
		if createdDir {
			_ = os.RemoveAll(targetPath)
		}
		return nil, fmt.Errorf("git init failed: %s", strings.TrimSpace(string(out)))
	}

	commitCmd := config.HideWindow(projectGitCommand(cctx, "-C", targetPath, "commit", "--allow-empty", "-m", "Initial commit"))
	if out, err := commitCmd.CombinedOutput(); err != nil {
		msg := strings.TrimSpace(string(out))
		if strings.Contains(strings.ToLower(msg), "please tell me who you are") || strings.Contains(strings.ToLower(msg), "user.email") {
			fallbackCmd := config.HideWindow(exec.CommandContext(
				cctx,
				"git",
				"-C", targetPath,
				"-c", "user.name=Tako",
				"-c", "user.email=tako@localhost",
				"commit", "--allow-empty", "-m", "Initial commit",
			))
			if out2, err2 := fallbackCmd.CombinedOutput(); err2 != nil {
				if createdDir {
					_ = os.RemoveAll(targetPath)
				}
				return nil, fmt.Errorf("git initial commit failed: %s", strings.TrimSpace(string(out2)))
			}
		} else {
			if createdDir {
				_ = os.RemoveAll(targetPath)
			}
			return nil, fmt.Errorf("git initial commit failed: %s", msg)
		}
	}

	return s.EnsureByPath(ctx, targetPath, name, nil)
}
