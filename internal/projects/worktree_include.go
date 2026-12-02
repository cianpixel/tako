package projects

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/tako-dev/tako/internal/config"
)

const (
	WorktreeIncludeFileName   = ".worktreeinclude"
	worktreeIncludeMaxBytes   = 256 * 1024
	worktreeIncludeMaxEntries = 1000
)

// ParseWorktreeIncludeContent parses literal repo-relative paths from a .worktreeinclude file.
// Mirrors Orca's parseWorktreeIncludeFile.
func ParseWorktreeIncludeContent(content string) []string {
	seen := make(map[string]bool)
	var entries []string
	for _, rawLine := range strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		norm := strings.ReplaceAll(line, `\`, "/")
		norm = strings.TrimPrefix(norm, "./")
		norm = strings.TrimRight(norm, "/")
		if norm == "" || seen[norm] {
			continue
		}
		seen[norm] = true
		entries = append(entries, norm)
	}
	return entries
}

func isUnsupportedWorktreeIncludePattern(entry string) bool {
	return strings.HasPrefix(entry, "!") || strings.ContainsAny(entry, "*?")
}

func isSafeRepoRelativePath(rel string) bool {
	if rel == "" || filepath.IsAbs(rel) || strings.HasPrefix(rel, "/") || strings.Contains(rel, ":") {
		return false
	}
	segs := strings.Split(rel, "/")
	if len(segs) == 0 || segs[0] == ".git" {
		return false
	}
	for _, seg := range segs {
		if seg == "" || seg == "." || seg == ".." {
			return false
		}
	}
	return true
}

func resolveGitIgnoredRepoPaths(ctx context.Context, repoPath string, candidates []string) map[string]bool {
	if len(candidates) == 0 {
		return nil
	}
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	args := append(gitLongPathArgs(), "-C", repoPath, "check-ignore", "-z", "--stdin")
	cmd := config.HideWindow(exec.CommandContext(cctx, "git", args...))
	var stdin bytes.Buffer
	for _, c := range candidates {
		stdin.WriteString(c)
		stdin.WriteByte(0)
	}
	cmd.Stdin = &stdin
	out, err := cmd.Output()
	// git check-ignore exits with status 1 when none of the paths are ignored; only non-empty stdout matters.
	if err != nil && len(out) == 0 {
		return nil
	}
	ignored := make(map[string]bool)
	for _, part := range bytes.Split(out, []byte{0}) {
		if len(part) == 0 {
			continue
		}
		norm := strings.TrimRight(strings.ReplaceAll(string(part), `\`, "/"), "/")
		if norm != "" {
			ignored[norm] = true
		}
	}
	return ignored
}

// ResolveWorktreeIncludePaths returns sorted, existing, gitignored repo-relative paths from .worktreeinclude.
func ResolveWorktreeIncludePaths(ctx context.Context, repoPath string) []string {
	incFile := filepath.Join(repoPath, WorktreeIncludeFileName)
	info, err := os.Lstat(incFile)
	if err != nil || !info.Mode().IsRegular() || info.Size() > worktreeIncludeMaxBytes {
		return nil
	}
	raw, err := os.ReadFile(incFile)
	if err != nil {
		return nil
	}
	var existing []string
	for _, entry := range ParseWorktreeIncludeContent(string(raw)) {
		if len(existing) >= worktreeIncludeMaxEntries {
			break
		}
		if isUnsupportedWorktreeIncludePattern(entry) || !isSafeRepoRelativePath(entry) {
			continue
		}
		if _, err := os.Lstat(filepath.Join(repoPath, filepath.FromSlash(entry))); err == nil {
			existing = append(existing, entry)
		}
	}
	if len(existing) == 0 {
		return nil
	}
	ignored := resolveGitIgnoredRepoPaths(ctx, repoPath, existing)
	if len(ignored) == 0 {
		return nil
	}
	var out []string
	for _, rel := range existing {
		if ignored[rel] {
			out = append(out, rel)
		}
	}
	sort.Strings(out)
	return out
}

type worktreeHooksConfig struct {
	Worktree struct {
		SharedDirectories []string `json:"sharedDirectories"`
	} `json:"worktree"`
	SharedDirectories []string `json:"sharedDirectories"`
}

func loadConfiguredSharedDirectories(repoPath string) []string {
	candidates := []string{
		filepath.Join(repoPath, ".tako", "worktree.json"),
		filepath.Join(repoPath, ".tako", "hooks.json"),
		filepath.Join(repoPath, ".orca", "hooks.json"),
	}
	seen := make(map[string]bool)
	var out []string
	for _, p := range candidates {
		info, err := os.Lstat(p)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 128*1024 {
			continue
		}
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var cfg worktreeHooksConfig
		if json.Unmarshal(raw, &cfg) != nil {
			continue
		}
		for _, item := range append(cfg.Worktree.SharedDirectories, cfg.SharedDirectories...) {
			norm := strings.TrimRight(strings.TrimPrefix(strings.ReplaceAll(strings.TrimSpace(item), `\`, "/"), "./"), "/")
			if isSafeRepoRelativePath(norm) && !seen[norm] {
				seen[norm] = true
				out = append(out, norm)
			}
		}
	}
	return out
}

func resolveWorktreeSharedDirectories(ctx context.Context, repoPath string) []string {
	configured := loadConfiguredSharedDirectories(repoPath)
	if len(configured) == 0 {
		return nil
	}
	var existingDirs []string
	for _, rel := range configured {
		st, err := os.Stat(filepath.Join(repoPath, filepath.FromSlash(rel)))
		if err == nil && st.IsDir() {
			existingDirs = append(existingDirs, rel)
		}
	}
	if len(existingDirs) == 0 {
		return nil
	}
	ignored := resolveGitIgnoredRepoPaths(ctx, repoPath, existingDirs)
	var out []string
	for _, rel := range existingDirs {
		if ignored[rel] {
			out = append(out, rel)
		}
	}
	sort.Strings(out)
	return out
}

// applyWorktreeMaterializedPaths links configured gitignored shared directories and copies .worktreeinclude entries.
// Failures are best-effort so they never block worktree creation.
func applyWorktreeMaterializedPaths(ctx context.Context, repoPath, targetPath string) {
	repoCanon := config.CanonicalizePath(repoPath)
	sharedSet := make(map[string]bool)

	for _, rel := range resolveWorktreeSharedDirectories(ctx, repoPath) {
		src := filepath.Join(repoPath, filepath.FromSlash(rel))
		dst := filepath.Join(targetPath, filepath.FromSlash(rel))
		if _, err := os.Lstat(dst); err == nil {
			continue
		}
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			continue
		}
		if linkWorktreeSharedDir(ctx, src, dst) == nil {
			sharedSet[rel] = true
		}
	}

	for _, rel := range ResolveWorktreeIncludePaths(ctx, repoPath) {
		if sharedSet[rel] {
			continue
		}
		src := filepath.Join(repoPath, filepath.FromSlash(rel))
		dst := filepath.Join(targetPath, filepath.FromSlash(rel))
		_ = copyWorktreeIncludedEntry(repoCanon, src, dst)
	}
}

func linkWorktreeSharedDir(ctx context.Context, src, dst string) error {
	if err := os.Symlink(src, dst); err == nil {
		return nil
	}
	if runtime.GOOS == "windows" {
		// Directory junction works without SeCreateSymbolicLinkPrivilege / Developer Mode on Windows.
		cctx, cancel := context.WithTimeout(ctx, 4*time.Second)
		defer cancel()
		return config.HideWindow(exec.CommandContext(cctx, "cmd", "/c", "mklink", "/J", dst, src)).Run()
	}
	return os.ErrPermission
}

func copyWorktreeIncludedEntry(repoCanon, src, dst string) error {
	info, err := os.Lstat(src)
	if err != nil {
		return err
	}
	// Skip symlinks pointing outside the source repository for safety.
	if info.Mode()&os.ModeSymlink != 0 {
		resolved, err := filepath.EvalSymlinks(src)
		if err != nil {
			return nil
		}
		resCanon := config.CanonicalizePath(resolved)
		if repoCanon == "" || (!strings.EqualFold(resCanon, repoCanon) && !strings.HasPrefix(strings.ToLower(resCanon), strings.ToLower(repoCanon)+string(filepath.Separator))) {
			return nil
		}
		info, err = os.Stat(resolved)
		if err != nil {
			return nil
		}
		src = resolved
	}
	if info.IsDir() {
		if err := os.MkdirAll(dst, info.Mode().Perm()|0o700); err != nil {
			return err
		}
		entries, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if entry.Name() == ".git" {
				continue
			}
			_ = copyWorktreeIncludedEntry(repoCanon, filepath.Join(src, entry.Name()), filepath.Join(dst, entry.Name()))
		}
		return nil
	}
	if !info.Mode().IsRegular() {
		return nil
	}
	// Never clobber files already checked out by Git.
	if _, err := os.Lstat(dst); err == nil {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_EXCL, info.Mode().Perm())
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		_ = os.Remove(dst)
		return copyErr
	}
	return closeErr
}
