package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/tako-dev/tako/internal/config"
)

type workspaceTreeEntry struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	IsDir   bool   `json:"is_dir"`
	Size    int64  `json:"size"`
	Hidden  bool   `json:"hidden"`
	Ignored bool   `json:"ignored,omitempty"`
}

type workspaceFileContent struct {
	Path      string `json:"path"`
	Content   string `json:"content"`
	Size      int64  `json:"size"`
	IsBinary  bool   `json:"is_binary"`
	Truncated bool   `json:"truncated"`
}

type gitFileChange struct {
	Path      string `json:"path"`
	Status    string `json:"status"`
	OrigPath  string `json:"orig_path,omitempty"`
	Additions int    `json:"additions,omitempty"`
	Deletions int    `json:"deletions,omitempty"`
}

type gitStatusResponse struct {
	IsGit     bool            `json:"is_git"`
	Branch    string          `json:"branch"`
	Upstream  string          `json:"upstream,omitempty"`
	RemoteURL string          `json:"remote_url,omitempty"`
	Ahead     int             `json:"ahead"`
	Behind    int             `json:"behind"`
	Staged    []gitFileChange `json:"staged"`
	Unstaged  []gitFileChange `json:"unstaged"`
	Untracked []gitFileChange `json:"untracked"`
	Committed []gitFileChange `json:"committed,omitempty"`
}

type gitCommitSummary struct {
	Hash    string `json:"hash"`
	Subject string `json:"subject"`
	Author  string `json:"author"`
	RelTime string `json:"rel_time"`
}

type listeningPortInfo struct {
	Port    int    `json:"port"`
	Address string `json:"address"`
	PID     int    `json:"pid"`
}

type workspaceChecksResponse struct {
	IsGit         bool                `json:"is_git"`
	Branch        string              `json:"branch"`
	Upstream      string              `json:"upstream,omitempty"`
	Ahead         int                 `json:"ahead"`
	Behind        int                 `json:"behind"`
	DirtyCount    int                 `json:"dirty_count"`
	RecentCommits []gitCommitSummary  `json:"recent_commits"`
	Ports         []listeningPortInfo `json:"ports"`
}

func resolveSafeWorkspacePath(cwd, rel string) (string, string, error) {
	cwd = strings.TrimSpace(cwd)
	if cwd == "" {
		return "", "", errors.New("workspace cwd is required")
	}
	absRoot, err := filepath.Abs(cwd)
	if err != nil {
		return "", "", err
	}
	info, err := os.Stat(absRoot)
	if err != nil || !info.IsDir() {
		return "", "", errors.New("workspace directory does not exist")
	}
	realRoot, err := filepath.EvalSymlinks(absRoot)
	if err != nil {
		realRoot = absRoot
	}
	cleanRel := filepath.Clean(strings.TrimSpace(rel))
	if cleanRel == "." || cleanRel == "" {
		return absRoot, absRoot, nil
	}
	target := filepath.Join(absRoot, cleanRel)
	absTarget, err := filepath.Abs(target)
	if err != nil {
		return "", "", err
	}
	// Ensure target stays within absRoot (without falsely rejecting filenames like "..foo").
	relCheck, err := filepath.Rel(absRoot, absTarget)
	if err != nil || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
		return "", "", errors.New("path escapes workspace root")
	}
	// Also verify resolved symlinks stay inside realRoot (prevents symlink escape).
	if realTarget, symErr := filepath.EvalSymlinks(absTarget); symErr == nil {
		symRel, relErr := filepath.Rel(realRoot, realTarget)
		if relErr != nil || symRel == ".." || strings.HasPrefix(symRel, ".."+string(filepath.Separator)) {
			return "", "", errors.New("symlink escapes workspace root")
		}
	}
	return absRoot, absTarget, nil
}

func runGitCommand(ctx context.Context, cwd string, args ...string) (string, string, error) {
	return runGitCommandWithTimeout(ctx, 15*time.Second, cwd, args...)
}

// runGitReadOnlyCommand passes --no-optional-locks so read-only status/diff probes never contend
// with `.git/index.lock` held by concurrent agent or user git commands.
func runGitReadOnlyCommand(ctx context.Context, cwd string, args ...string) (string, string, error) {
	fullArgs := make([]string, 0, len(args)+1)
	fullArgs = append(fullArgs, "--no-optional-locks")
	fullArgs = append(fullArgs, args...)
	return runGitCommandWithTimeout(ctx, 15*time.Second, cwd, fullArgs...)
}

type cachedRemoteURL struct {
	url       string
	fetchedAt time.Time
}

var (
	gitRemoteCacheMu sync.RWMutex
	gitRemoteCache   = map[string]cachedRemoteURL{}

	gitIgnoreCacheMu sync.RWMutex
	gitIgnoreCache   = map[string]cachedGitIgnoreDir{}
)

type cachedGitIgnoreDir struct {
	ignored    map[string]bool
	entryCount int
	fetchedAt  time.Time
}

func invalidateWorkspaceCaches(cwd string, invalidateIgnore bool) {
	prefix := strings.ToLower(filepath.Clean(cwd))
	invalidateWorkspaceFileIndexCache(cwd)
	if !invalidateIgnore {
		return
	}
	gitIgnoreCacheMu.Lock()
	for k := range gitIgnoreCache {
		if k == prefix || strings.HasPrefix(k, prefix+"|") {
			delete(gitIgnoreCache, k)
		}
	}
	gitIgnoreCacheMu.Unlock()
}

func invalidateWorkspaceIgnoreDir(cwd, dirRel string) {
	key := strings.ToLower(filepath.Clean(cwd)) + "|" + strings.ToLower(filepath.ToSlash(strings.TrimSpace(dirRel)))
	gitIgnoreCacheMu.Lock()
	delete(gitIgnoreCache, key)
	gitIgnoreCacheMu.Unlock()
}

func getGitRemoteURLCached(ctx context.Context, cwd string) string {
	key := strings.ToLower(filepath.Clean(cwd))
	gitRemoteCacheMu.RLock()
	entry, ok := gitRemoteCache[key]
	gitRemoteCacheMu.RUnlock()
	if ok && time.Since(entry.fetchedAt) < 30*time.Second {
		return entry.url
	}
	var url string
	if remoteOut, _, rErr := runGitReadOnlyCommand(ctx, cwd, "remote", "get-url", "origin"); rErr == nil {
		url = strings.TrimSpace(remoteOut)
	}
	gitRemoteCacheMu.Lock()
	gitRemoteCache[key] = cachedRemoteURL{url: url, fetchedAt: time.Now()}
	gitRemoteCacheMu.Unlock()
	return url
}

func runGitCommandWithTimeout(ctx context.Context, timeout time.Duration, cwd string, args ...string) (string, string, error) {
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := config.HideWindow(exec.CommandContext(cctx, "git", args...))
	cmd.Dir = cwd
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	return stdout.String(), stderr.String(), err
}

func (s *Server) handleWorkspaceTree(w http.ResponseWriter, r *http.Request) {
	cwd := r.URL.Query().Get("cwd")
	rel := r.URL.Query().Get("rel")
	absRoot, targetDir, err := resolveSafeWorkspacePath(cwd, rel)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	entries, err := os.ReadDir(targetDir)
	if err != nil {
		writeErr(w, 400, "READ_DIR_FAILED", err.Error())
		return
	}
	out := make([]workspaceTreeEntry, 0, len(entries))
	for _, e := range entries {
		name := e.Name()
		if name == ".git" || strings.HasPrefix(name, explorerStagingPrefix) {
			continue
		}
		full := filepath.Join(targetDir, name)
		relPath, _ := filepath.Rel(absRoot, full)
		relPath = filepath.ToSlash(relPath)
		var size int64
		if !e.IsDir() && r.URL.Query().Get("metadata") != "0" {
			if info, statErr := e.Info(); statErr == nil {
				size = info.Size()
			}
		}
		out = append(out, workspaceTreeEntry{
			Name:   name,
			Path:   relPath,
			IsDir:  e.IsDir(),
			Size:   size,
			Hidden: strings.HasPrefix(name, "."),
		})
	}
	// Batch-check .gitignore status for all entries in this directory (cached 30s, auto-invalidated by FS watcher).
	normRel := filepath.ToSlash(strings.TrimSpace(rel))
	if normRel == "." {
		normRel = ""
	}
	if len(out) > 0 {
		if _, gitErr := os.Stat(filepath.Join(absRoot, ".git")); gitErr == nil {
			ignoredSet := checkGitIgnoredBatchCached(r.Context(), absRoot, normRel, out)
			for i := range out {
				if ignoredSet[out[i].Path] {
					out[i].Ignored = true
				}
			}
		}
	}
	s.gitWatcher.EnsureDirectoryWatching(absRoot, normRel)
	sort.Slice(out, func(i, j int) bool {
		if out[i].IsDir != out[j].IsDir {
			return out[i].IsDir
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	writeJSON(w, 200, map[string]any{
		"root":  absRoot,
		"rel":   normRel,
		"items": out,
	})
}

func checkGitIgnoredBatchCached(ctx context.Context, absRoot, dirRel string, entries []workspaceTreeEntry) map[string]bool {
	cacheKey := strings.ToLower(filepath.Clean(absRoot)) + "|" + strings.ToLower(dirRel)
	gitIgnoreCacheMu.RLock()
	cached, ok := gitIgnoreCache[cacheKey]
	gitIgnoreCacheMu.RUnlock()
	if ok && cached.entryCount == len(entries) && time.Since(cached.fetchedAt) < 30*time.Second {
		return cached.ignored
	}
	ignored := checkGitIgnoredBatch(ctx, absRoot, entries)
	gitIgnoreCacheMu.Lock()
	// Bound cache size to avoid unbounded growth across many workspaces.
	if len(gitIgnoreCache) > 512 {
		gitIgnoreCache = map[string]cachedGitIgnoreDir{}
	}
	gitIgnoreCache[cacheKey] = cachedGitIgnoreDir{
		ignored:    ignored,
		entryCount: len(entries),
		fetchedAt:  time.Now(),
	}
	gitIgnoreCacheMu.Unlock()
	return ignored
}

func checkGitIgnoredBatch(ctx context.Context, absRoot string, entries []workspaceTreeEntry) map[string]bool {
	res := make(map[string]bool)
	var stdinBuf bytes.Buffer
	for _, e := range entries {
		stdinBuf.WriteString(e.Path)
		stdinBuf.WriteByte('\n')
	}
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	cmd := config.HideWindow(exec.CommandContext(cctx, "git", "--no-optional-locks", "check-ignore", "--stdin"))
	cmd.Dir = absRoot
	cmd.Stdin = &stdinBuf
	out, _ := cmd.Output()
	for _, line := range strings.Split(strings.ReplaceAll(string(out), "\r\n", "\n"), "\n") {
		p := strings.TrimSpace(line)
		if p != "" {
			res[filepath.ToSlash(p)] = true
		}
	}
	return res
}

func (s *Server) handleWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	cwd := r.URL.Query().Get("cwd")
	rel := r.URL.Query().Get("path")
	if strings.TrimSpace(rel) == "" {
		writeErr(w, 400, "INVALID_PATH", "file path is required")
		return
	}
	absRoot, targetFile, err := resolveSafeWorkspacePath(cwd, rel)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	s.gitWatcher.EnsureWatching(absRoot, nil)
	info, err := os.Stat(targetFile)
	if err != nil {
		writeErr(w, 404, "FILE_NOT_FOUND", err.Error())
		return
	}
	if info.IsDir() {
		writeErr(w, 400, "IS_DIRECTORY", "requested path is a directory")
		return
	}
	const maxBytes = 512 * 1024
	f, err := os.Open(targetFile)
	if err != nil {
		writeErr(w, 400, "READ_FILE_FAILED", err.Error())
		return
	}
	defer f.Close()

	buf := make([]byte, minInt64(info.Size(), maxBytes))
	n, _ := f.Read(buf)
	buf = buf[:n]
	truncated := info.Size() > maxBytes
	isBin := bytes.IndexByte(buf, 0) >= 0 || !utf8.Valid(buf)
	content := ""
	if !isBin {
		content = string(buf)
	}
	writeJSON(w, 200, workspaceFileContent{
		Path:      filepath.ToSlash(rel),
		Content:   content,
		Size:      info.Size(),
		IsBinary:  isBin,
		Truncated: truncated,
	})
}

func minInt64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}

func parseGitNumstat(ctx context.Context, cwd string, cached bool) map[string][2]int {
	args := []string{"diff", "--numstat"}
	if cached {
		args = []string{"diff", "--cached", "--numstat"}
	}
	stdout, _, err := runGitReadOnlyCommand(ctx, cwd, args...)
	res := map[string][2]int{}
	if err != nil {
		return res
	}
	for _, line := range strings.Split(strings.ReplaceAll(stdout, "\r\n", "\n"), "\n") {
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "\t", 3)
		if len(parts) < 3 {
			continue
		}
		add, _ := strconv.Atoi(parts[0])
		del, _ := strconv.Atoi(parts[1])
		p := filepath.ToSlash(strings.TrimSpace(parts[2]))
		res[p] = [2]int{add, del}
	}
	return res
}

func countTextLinesQuick(fullPath string) int {
	info, err := os.Stat(fullPath)
	if err != nil || info.IsDir() || info.Size() > 4*1024*1024 {
		return 0
	}
	b, err := os.ReadFile(fullPath)
	if err != nil || bytes.IndexByte(b, 0) >= 0 {
		return 0
	}
	if len(b) == 0 {
		return 0
	}
	return bytes.Count(b, []byte{'\n'}) + 1
}

func parseGitPorcelainStatus(ctx context.Context, cwd string) gitStatusResponse {
	res := gitStatusResponse{
		Staged:    []gitFileChange{},
		Unstaged:  []gitFileChange{},
		Untracked: []gitFileChange{},
	}
	stdout, _, err := runGitReadOnlyCommand(ctx, cwd, "status", "--porcelain=v1", "-b", "-uall")
	if err != nil {
		return res
	}
	res.IsGit = true

	// Pass 1: parse branch header and file lists first so we only spawn numstat/committed
	// git subprocesses that are actually needed, and run all of them in parallel.
	lines := strings.Split(strings.ReplaceAll(stdout, "\r\n", "\n"), "\n")
	for _, line := range lines {
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "## ") {
			header := strings.TrimPrefix(line, "## ")
			if idx := strings.Index(header, "..."); idx >= 0 {
				res.Branch = header[:idx]
				rest := header[idx+3:]
				if bIdx := strings.Index(rest, " ["); bIdx >= 0 {
					res.Upstream = strings.TrimSpace(rest[:bIdx])
					bracket := strings.TrimSuffix(rest[bIdx+2:], "]")
					for _, part := range strings.Split(bracket, ",") {
						p := strings.TrimSpace(part)
						if strings.HasPrefix(p, "ahead ") {
							res.Ahead, _ = strconv.Atoi(strings.TrimPrefix(p, "ahead "))
						} else if strings.HasPrefix(p, "behind ") {
							res.Behind, _ = strconv.Atoi(strings.TrimPrefix(p, "behind "))
						}
					}
				} else {
					res.Upstream = strings.TrimSpace(rest)
				}
			} else {
				res.Branch = strings.TrimPrefix(header, "No commits yet on ")
			}
			continue
		}
		if len(line) < 4 {
			continue
		}
		x := line[0]
		y := line[1]
		rawPath := strings.TrimSpace(line[3:])
		rawPath = strings.Trim(rawPath, `"`)
		origPath := ""
		if arrow := strings.Index(rawPath, " -> "); arrow >= 0 {
			origPath = strings.Trim(rawPath[:arrow], `"`)
			rawPath = strings.Trim(rawPath[arrow+4:], `"`)
		}
		normPath := filepath.ToSlash(rawPath)
		if x == '?' && y == '?' {
			res.Untracked = append(res.Untracked, gitFileChange{
				Path:   normPath,
				Status: "?",
			})
			continue
		}
		if x != ' ' && x != '?' {
			res.Staged = append(res.Staged, gitFileChange{
				Path:     normPath,
				Status:   string(x),
				OrigPath: origPath,
			})
		}
		if y != ' ' && y != '?' {
			res.Unstaged = append(res.Unstaged, gitFileChange{
				Path:     normPath,
				Status:   string(y),
				OrigPath: origPath,
			})
		}
	}

	// Pass 2: fan out only the needed secondary queries in parallel.
	var (
		wg            sync.WaitGroup
		remoteURL     string
		stagedStats   map[string][2]int
		unstagedStats map[string][2]int
		committed     []gitFileChange
	)

	wg.Add(1)
	go func() {
		defer wg.Done()
		remoteURL = getGitRemoteURLCached(ctx, cwd)
	}()

	if len(res.Staged) > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			stagedStats = parseGitNumstat(ctx, cwd, true)
		}()
	}
	if len(res.Unstaged) > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			unstagedStats = parseGitNumstat(ctx, cwd, false)
		}()
	}
	if res.Ahead > 0 && res.Upstream != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			committed = parseGitCommittedOnBranch(ctx, cwd, res.Upstream)
		}()
	}
	if len(res.Untracked) > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range res.Untracked {
				res.Untracked[i].Additions = countTextLinesQuick(filepath.Join(cwd, filepath.FromSlash(res.Untracked[i].Path)))
			}
		}()
	}

	wg.Wait()

	res.RemoteURL = remoteURL
	res.Committed = committed
	if stagedStats != nil {
		for i := range res.Staged {
			st := stagedStats[res.Staged[i].Path]
			res.Staged[i].Additions = st[0]
			res.Staged[i].Deletions = st[1]
		}
	}
	if unstagedStats != nil {
		for i := range res.Unstaged {
			st := unstagedStats[res.Unstaged[i].Path]
			res.Unstaged[i].Additions = st[0]
			res.Unstaged[i].Deletions = st[1]
		}
	}
	return res
}

func parseGitCommittedOnBranch(ctx context.Context, cwd, upstream string) []gitFileChange {
	rangeSpec := upstream + "...HEAD"
	var (
		wg      sync.WaitGroup
		numOut  string
		nErr    error
		nameOut string
		err     error
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		numOut, _, nErr = runGitReadOnlyCommand(ctx, cwd, "diff", "--numstat", rangeSpec)
	}()
	go func() {
		defer wg.Done()
		nameOut, _, err = runGitReadOnlyCommand(ctx, cwd, "diff", "--name-status", rangeSpec)
	}()
	wg.Wait()

	if err != nil || strings.TrimSpace(nameOut) == "" {
		return nil
	}
	numStats := map[string][2]int{}
	if nErr == nil {
		for _, line := range strings.Split(strings.ReplaceAll(numOut, "\r\n", "\n"), "\n") {
			if line == "" {
				continue
			}
			parts := strings.SplitN(line, "\t", 3)
			if len(parts) < 3 {
				continue
			}
			add, _ := strconv.Atoi(parts[0])
			del, _ := strconv.Atoi(parts[1])
			rawP := strings.TrimSpace(parts[2])
			if idx := strings.Index(rawP, " => "); idx >= 0 {
				if lbrace := strings.Index(rawP, "{"); lbrace >= 0 {
					if rbrace := strings.Index(rawP, "}"); rbrace > idx {
						rawP = rawP[:lbrace] + rawP[idx+4:rbrace] + rawP[rbrace+1:]
					}
				} else {
					rawP = rawP[idx+4:]
				}
			}
			p := filepath.ToSlash(strings.ReplaceAll(rawP, "//", "/"))
			numStats[p] = [2]int{add, del}
		}
	}
	var out []gitFileChange
	for _, line := range strings.Split(strings.ReplaceAll(nameOut, "\r\n", "\n"), "\n") {
		if line == "" {
			continue
		}
		parts := strings.Split(line, "\t")
		if len(parts) < 2 {
			continue
		}
		code := strings.TrimSpace(parts[0])
		if len(code) > 1 {
			code = code[:1]
		}
		var normPath, origPath string
		if (code == "R" || code == "C") && len(parts) >= 3 {
			origPath = filepath.ToSlash(strings.TrimSpace(parts[1]))
			normPath = filepath.ToSlash(strings.TrimSpace(parts[2]))
		} else {
			normPath = filepath.ToSlash(strings.TrimSpace(parts[1]))
		}
		st := numStats[normPath]
		out = append(out, gitFileChange{
			Path:      normPath,
			Status:    code,
			OrigPath:  origPath,
			Additions: st[0],
			Deletions: st[1],
		})
	}
	return out
}

func (s *Server) handleWorkspaceGitStatus(w http.ResponseWriter, r *http.Request) {
	cwd := r.URL.Query().Get("cwd")
	absRoot, _, err := resolveSafeWorkspacePath(cwd, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	status := parseGitPorcelainStatus(r.Context(), absRoot)
	if status.IsGit {
		s.gitWatcher.EnsureWatching(absRoot, &status)
	}
	writeJSON(w, 200, status)
}

func (s *Server) handleWorkspaceGitDiff(w http.ResponseWriter, r *http.Request) {
	cwd := r.URL.Query().Get("cwd")
	filePath := strings.TrimSpace(r.URL.Query().Get("path"))
	staged := r.URL.Query().Get("staged") == "true"
	untracked := r.URL.Query().Get("untracked") == "true"
	committed := r.URL.Query().Get("committed") == "true"
	absRoot, targetFile, err := resolveSafeWorkspacePath(cwd, filePath)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	if committed {
		upOut, _, uErr := runGitCommand(r.Context(), absRoot, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")
		upstream := strings.TrimSpace(upOut)
		if uErr != nil || upstream == "" {
			writeJSON(w, 200, map[string]any{"path": filePath, "diff": ""})
			return
		}
		args := []string{"diff", upstream + "...HEAD"}
		label := "Committed on Branch"
		if filePath != "" {
			args = append(args, "--", filePath)
			label = filePath
		}
		stdout, stderr, dErr := runGitCommand(r.Context(), absRoot, args...)
		if dErr != nil && stdout == "" {
			writeErr(w, 400, "GIT_DIFF_FAILED", strings.TrimSpace(stderr))
			return
		}
		writeJSON(w, 200, map[string]any{"path": label, "diff": stdout})
		return
	}
	if filePath == "" {
		if staged {
			outStaged, _, _ := runGitCommand(r.Context(), absRoot, "diff", "--cached")
			writeJSON(w, 200, map[string]any{"path": "Staged changes", "diff": outStaged})
			return
		}
		var combined strings.Builder
		if outStaged, _, _ := runGitCommand(r.Context(), absRoot, "diff", "--cached"); strings.TrimSpace(outStaged) != "" {
			combined.WriteString(outStaged)
			if !strings.HasSuffix(outStaged, "\n") {
				combined.WriteString("\n")
			}
		}
		if outUnstaged, _, _ := runGitCommand(r.Context(), absRoot, "diff"); strings.TrimSpace(outUnstaged) != "" {
			combined.WriteString(outUnstaged)
		}
		if combined.Len() == 0 {
			if upOut, _, uErr := runGitCommand(r.Context(), absRoot, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"); uErr == nil {
				if upstream := strings.TrimSpace(upOut); upstream != "" {
					if outCommitted, _, _ := runGitCommand(r.Context(), absRoot, "diff", upstream+"...HEAD"); strings.TrimSpace(outCommitted) != "" {
						combined.WriteString(outCommitted)
					}
				}
			}
		}
		writeJSON(w, 200, map[string]any{"path": "All changes", "diff": combined.String()})
		return
	}
	if untracked {
		f, openErr := os.Open(targetFile)
		if openErr != nil {
			writeErr(w, 400, "READ_FILE_FAILED", openErr.Error())
			return
		}
		b, readErr := io.ReadAll(io.LimitReader(f, 256*1024))
		_ = f.Close()
		if readErr != nil {
			writeErr(w, 400, "READ_FILE_FAILED", readErr.Error())
			return
		}
		if bytes.IndexByte(b, 0) >= 0 || !utf8.Valid(b) {
			writeJSON(w, 200, map[string]any{"path": filePath, "diff": "Binary file (untracked)"})
			return
		}
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("--- /dev/null\n+++ b/%s\n", filepath.ToSlash(filePath)))
		for _, ln := range strings.Split(strings.ReplaceAll(string(b), "\r\n", "\n"), "\n") {
			sb.WriteString("+" + ln + "\n")
		}
		writeJSON(w, 200, map[string]any{"path": filePath, "diff": sb.String()})
		return
	}
	args := []string{"diff"}
	if staged {
		args = append(args, "--cached")
	}
	args = append(args, "--", filePath)
	stdout, stderr, err := runGitCommand(r.Context(), absRoot, args...)
	if err != nil && stdout == "" {
		writeErr(w, 400, "GIT_DIFF_FAILED", strings.TrimSpace(stderr))
		return
	}
	writeJSON(w, 200, map[string]any{"path": filePath, "diff": stdout})
}

func (s *Server) handleWorkspaceGitStage(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Cwd   string   `json:"cwd"`
		Paths []string `json:"paths"`
		All   bool     `json:"all"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return
	}
	absRoot, _, err := resolveSafeWorkspacePath(body.Cwd, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	args := []string{"add"}
	if body.All || len(body.Paths) == 0 {
		args = append(args, "-A")
	} else {
		safePaths := make([]string, 0, len(body.Paths))
		for _, p := range body.Paths {
			if _, _, pErr := resolveSafeWorkspacePath(absRoot, p); pErr != nil {
				writeErr(w, 400, "INVALID_PATH", pErr.Error())
				return
			}
			safePaths = append(safePaths, p)
		}
		args = append(args, "--")
		args = append(args, safePaths...)
	}
	if _, stderr, err := runGitCommand(r.Context(), absRoot, args...); err != nil {
		writeErr(w, 400, "GIT_STAGE_FAILED", strings.TrimSpace(stderr))
		return
	}
	status := parseGitPorcelainStatus(r.Context(), absRoot)
	s.gitWatcher.NotifyLocalMutation(absRoot, status)
	writeJSON(w, 200, status)
}

func (s *Server) handleWorkspaceGitUnstage(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Cwd   string   `json:"cwd"`
		Paths []string `json:"paths"`
		All   bool     `json:"all"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return
	}
	absRoot, _, err := resolveSafeWorkspacePath(body.Cwd, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	args := []string{"reset", "HEAD"}
	if !body.All && len(body.Paths) > 0 {
		safePaths := make([]string, 0, len(body.Paths))
		for _, p := range body.Paths {
			if _, _, pErr := resolveSafeWorkspacePath(absRoot, p); pErr != nil {
				writeErr(w, 400, "INVALID_PATH", pErr.Error())
				return
			}
			safePaths = append(safePaths, p)
		}
		args = append(args, "--")
		args = append(args, safePaths...)
	}
	if _, stderr, err := runGitCommand(r.Context(), absRoot, args...); err != nil {
		writeErr(w, 400, "GIT_UNSTAGE_FAILED", strings.TrimSpace(stderr))
		return
	}
	status := parseGitPorcelainStatus(r.Context(), absRoot)
	s.gitWatcher.NotifyLocalMutation(absRoot, status)
	writeJSON(w, 200, status)
}

func (s *Server) handleWorkspaceGitDiscard(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Cwd       string `json:"cwd"`
		Path      string `json:"path"`
		Untracked bool   `json:"untracked"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return
	}
	if strings.TrimSpace(body.Path) == "" {
		writeErr(w, 400, "INVALID_PATH", "file path is required")
		return
	}
	absRoot, targetFile, err := resolveSafeWorkspacePath(body.Cwd, body.Path)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	if strings.EqualFold(filepath.Clean(targetFile), filepath.Clean(absRoot)) {
		writeErr(w, 400, "INVALID_PATH", "cannot discard workspace root directory")
		return
	}
	if body.Untracked {
		if err := os.RemoveAll(targetFile); err != nil {
			writeErr(w, 400, "DISCARD_FAILED", err.Error())
			return
		}
	} else {
		if _, stderr, err := runGitCommand(r.Context(), absRoot, "checkout", "--", body.Path); err != nil {
			writeErr(w, 400, "DISCARD_FAILED", strings.TrimSpace(stderr))
			return
		}
	}
	status := parseGitPorcelainStatus(r.Context(), absRoot)
	s.gitWatcher.NotifyLocalMutation(absRoot, status)
	writeJSON(w, 200, status)
}

func (s *Server) handleWorkspaceGitCommit(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Cwd     string `json:"cwd"`
		Message string `json:"message"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return
	}
	msg := strings.TrimSpace(body.Message)
	if msg == "" {
		writeErr(w, 400, "EMPTY_MESSAGE", "commit message cannot be empty")
		return
	}
	absRoot, _, err := resolveSafeWorkspacePath(body.Cwd, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	stdout, stderr, err := runGitCommand(r.Context(), absRoot, "commit", "-m", msg)
	if err != nil {
		errText := strings.TrimSpace(stderr)
		if errText == "" {
			errText = strings.TrimSpace(stdout)
		}
		writeErr(w, 400, "GIT_COMMIT_FAILED", errText)
		return
	}
	status := parseGitPorcelainStatus(r.Context(), absRoot)
	s.gitWatcher.NotifyLocalMutation(absRoot, status)
	writeJSON(w, 200, map[string]any{
		"ok":     true,
		"output": strings.TrimSpace(stdout),
		"status": status,
	})
}

func (s *Server) handleWorkspaceGitSync(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Cwd    string `json:"cwd"`
		Action string `json:"action"` // fetch | pull | push
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return
	}
	absRoot, _, err := resolveSafeWorkspacePath(body.Cwd, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	var args []string
	switch body.Action {
	case "fetch":
		args = []string{"fetch", "--all", "--prune"}
	case "pull":
		args = []string{"pull"}
	case "push":
		args = []string{"push"}
	case "force_push":
		args = []string{"push", "--force-with-lease"}
	case "publish":
		args = []string{"push", "-u", "origin", "HEAD"}
	case "sync":
		if _, pullErrOut, pullErr := runGitCommand(r.Context(), absRoot, "pull"); pullErr != nil {
			writeErr(w, 400, "GIT_SYNC_FAILED", strings.TrimSpace(pullErrOut))
			return
		}
		args = []string{"push"}
	default:
		writeErr(w, 400, "INVALID_ACTION", "action must be fetch, pull, push, publish, or sync")
		return
	}
	stdout, stderr, err := runGitCommand(r.Context(), absRoot, args...)
	if err != nil {
		errText := strings.TrimSpace(stderr)
		if errText == "" {
			errText = strings.TrimSpace(stdout)
		}
		writeErr(w, 400, "GIT_SYNC_FAILED", errText)
		return
	}
	status := parseGitPorcelainStatus(r.Context(), absRoot)
	s.gitWatcher.NotifyLocalMutation(absRoot, status)
	writeJSON(w, 200, map[string]any{
		"ok":     true,
		"output": strings.TrimSpace(stdout + "\n" + stderr),
		"status": status,
	})
}

type gitBranchItem struct {
	Name     string `json:"name"`
	Current  bool   `json:"current"`
	Upstream string `json:"upstream,omitempty"`
}

func (s *Server) handleWorkspaceGitBranches(w http.ResponseWriter, r *http.Request) {
	cwd := r.URL.Query().Get("cwd")
	absRoot, _, err := resolveSafeWorkspacePath(cwd, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	stdout, stderr, err := runGitCommand(r.Context(), absRoot, "for-each-ref", "--sort=-committerdate", "--format=%(HEAD)|%(refname:short)|%(upstream:short)", "refs/heads")
	if err != nil {
		writeErr(w, 400, "GIT_BRANCHES_FAILED", strings.TrimSpace(stderr))
		return
	}
	items := make([]gitBranchItem, 0, 16)
	current := ""
	for _, line := range strings.Split(strings.ReplaceAll(stdout, "\r\n", "\n"), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		parts := strings.SplitN(line, "|", 3)
		if len(parts) < 2 {
			continue
		}
		isCur := strings.TrimSpace(parts[0]) == "*"
		name := strings.TrimSpace(parts[1])
		upstream := ""
		if len(parts) >= 3 {
			upstream = strings.TrimSpace(parts[2])
		}
		if isCur {
			current = name
		}
		items = append(items, gitBranchItem{
			Name:     name,
			Current:  isCur,
			Upstream: upstream,
		})
	}
	writeJSON(w, 200, map[string]any{
		"current":  current,
		"branches": items,
	})
}

func (s *Server) handleWorkspaceGitCheckout(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Cwd    string `json:"cwd"`
		Branch string `json:"branch"`
		Create bool   `json:"create"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return
	}
	branch := strings.TrimSpace(body.Branch)
	if branch == "" || strings.HasPrefix(branch, "-") {
		writeErr(w, 400, "INVALID_BRANCH", "invalid branch name")
		return
	}
	absRoot, _, err := resolveSafeWorkspacePath(body.Cwd, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	args := []string{"checkout"}
	if body.Create {
		args = append(args, "-b")
	}
	args = append(args, branch)
	stdout, stderr, err := runGitCommand(r.Context(), absRoot, args...)
	if err != nil {
		errText := strings.TrimSpace(stderr)
		if errText == "" {
			errText = strings.TrimSpace(stdout)
		}
		writeErr(w, 400, "GIT_CHECKOUT_FAILED", errText)
		return
	}
	status := parseGitPorcelainStatus(r.Context(), absRoot)
	s.gitWatcher.NotifyLocalMutation(absRoot, status)
	writeJSON(w, 200, map[string]any{
		"ok":     true,
		"branch": branch,
		"status": status,
	})
}

func scanListeningDevPorts(ctx context.Context) []listeningPortInfo {
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	cmd := config.HideWindow(exec.CommandContext(cctx, "netstat", "-ano", "-p", "TCP"))
	out, err := cmd.Output()
	if err != nil {
		return []listeningPortInfo{}
	}
	seen := map[int]bool{}
	ports := make([]listeningPortInfo, 0, 16)
	for _, line := range strings.Split(strings.ReplaceAll(string(out), "\r\n", "\n"), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 || fields[0] != "TCP" || fields[3] != "LISTENING" {
			continue
		}
		localAddr := fields[1]
		lastColon := strings.LastIndex(localAddr, ":")
		if lastColon < 0 {
			continue
		}
		port, err := strconv.Atoi(localAddr[lastColon+1:])
		if err != nil || port < 1024 || port > 65535 || seen[port] {
			continue
		}
		// Skip ephemeral Windows RPC high ports above 49151 except common dev ports.
		if port >= 49152 {
			continue
		}
		pid, _ := strconv.Atoi(fields[4])
		seen[port] = true
		ports = append(ports, listeningPortInfo{
			Port:    port,
			Address: localAddr[:lastColon],
			PID:     pid,
		})
	}
	sort.Slice(ports, func(i, j int) bool { return ports[i].Port < ports[j].Port })
	if len(ports) > 24 {
		ports = ports[:24]
	}
	return ports
}

func (s *Server) handleWorkspaceChecks(w http.ResponseWriter, r *http.Request) {
	cwd := r.URL.Query().Get("cwd")
	resp := workspaceChecksResponse{
		RecentCommits: []gitCommitSummary{},
		Ports:         scanListeningDevPorts(r.Context()),
	}
	if absRoot, _, err := resolveSafeWorkspacePath(cwd, ""); err == nil {
		st := parseGitPorcelainStatus(r.Context(), absRoot)
		resp.IsGit = st.IsGit
		resp.Branch = st.Branch
		resp.Upstream = st.Upstream
		resp.Ahead = st.Ahead
		resp.Behind = st.Behind
		resp.DirtyCount = len(st.Staged) + len(st.Unstaged) + len(st.Untracked)
		if st.IsGit {
			if logOut, _, logErr := runGitCommand(r.Context(), absRoot, "log", "-n", "6", "--pretty=format:%h\t%s\t%an\t%cr"); logErr == nil {
				for _, line := range strings.Split(strings.ReplaceAll(logOut, "\r\n", "\n"), "\n") {
					if strings.TrimSpace(line) == "" {
						continue
					}
					parts := strings.SplitN(line, "\t", 4)
					if len(parts) == 4 {
						resp.RecentCommits = append(resp.RecentCommits, gitCommitSummary{
							Hash:    parts[0],
							Subject: parts[1],
							Author:  parts[2],
							RelTime: parts[3],
						})
					}
				}
			}
		}
	}
	writeJSON(w, 200, resp)
}
