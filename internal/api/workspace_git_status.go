package api

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

var gitStatusReads = struct {
	sync.Mutex
	pending map[string]*gitStatusRead
}{pending: map[string]*gitStatusRead{}}

type gitStatusRead struct {
	done   chan struct{}
	status gitStatusResponse
}

var untrackedLineCache = struct {
	sync.Mutex
	entries map[string]untrackedLineCount
}{entries: map[string]untrackedLineCount{}}

type untrackedLineCount struct {
	size     int64
	modified time.Time
	lines    int
}

func countWorkspaceTextLines(name string) int {
	info, err := os.Stat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 4<<20 {
		return 0
	}
	untrackedLineCache.Lock()
	cached, ok := untrackedLineCache.entries[name]
	untrackedLineCache.Unlock()
	if ok && cached.size == info.Size() && cached.modified.Equal(info.ModTime()) {
		return cached.lines
	}
	data, err := os.ReadFile(name)
	if err != nil {
		return 0
	}
	lines := bytes.Count(data, []byte{'\n'})
	if len(data) > 0 && data[len(data)-1] != '\n' {
		lines++
	}
	if bytes.IndexByte(data, 0) >= 0 {
		lines = 0
	}
	untrackedLineCache.Lock()
	if len(untrackedLineCache.entries) > 20000 {
		untrackedLineCache.entries = map[string]untrackedLineCount{}
	}
	untrackedLineCache.entries[name] = untrackedLineCount{info.Size(), info.ModTime(), lines}
	untrackedLineCache.Unlock()
	return lines
}

func readWorkspaceGitStatus(ctx context.Context, cwd string) gitStatusResponse {
	key := filepath.Clean(cwd)
	gitStatusReads.Lock()
	if current := gitStatusReads.pending[key]; current != nil {
		gitStatusReads.Unlock()
		select {
		case <-current.done:
			return current.status
		case <-ctx.Done():
			return gitStatusResponse{Staged: []gitFileChange{}, Unstaged: []gitFileChange{}, Untracked: []gitFileChange{}, Conflicts: []gitFileChange{}, Error: ctx.Err().Error()}
		}
	}
	read := &gitStatusRead{done: make(chan struct{})}
	gitStatusReads.pending[key] = read
	gitStatusReads.Unlock()
	unlock := lockWorkspaceGit(cwd)
	read.status = probeWorkspaceGitStatus(ctx, cwd)
	unlock()
	gitStatusReads.Lock()
	delete(gitStatusReads.pending, key)
	close(read.done)
	gitStatusReads.Unlock()
	return read.status
}

func probeWorkspaceGitStatus(ctx context.Context, cwd string) gitStatusResponse {
	result := gitStatusResponse{Staged: []gitFileChange{}, Unstaged: []gitFileChange{}, Untracked: []gitFileChange{}, Conflicts: []gitFileChange{}}
	out, stderr, err := runGitReadOnlyCommand(ctx, cwd, "status", "--porcelain=v1", "-z", "-b", "-uall")
	if err != nil {
		_, _, repoErr := runGitReadOnlyCommand(ctx, cwd, "rev-parse", "--git-dir")
		if repoErr == nil {
			result.IsGit = true
			result.Error = strings.TrimSpace(stderr)
			if result.Error == "" {
				result.Error = err.Error()
			}
		}
		if result.Error == "" && !strings.Contains(strings.ToLower(stderr), "not a git repository") {
			result.Error = strings.TrimSpace(stderr)
			if result.Error == "" {
				result.Error = err.Error()
			}
		}
		return result
	}
	result.IsGit = true
	parts := strings.Split(out, "\x00")
	for index := 0; index < len(parts); index++ {
		line := parts[index]
		if strings.HasPrefix(line, "## ") {
			parseWorkspaceBranchHeader(strings.TrimPrefix(line, "## "), &result)
			continue
		}
		if len(line) < 4 {
			continue
		}
		x, y := line[0], line[1]
		path := filepath.ToSlash(line[3:])
		old := ""
		if x == 'R' || x == 'C' || y == 'R' || y == 'C' {
			if index+1 < len(parts) {
				index++
				old = filepath.ToSlash(parts[index])
			}
		}
		if isExplorerStagingPath(path) {
			continue
		}
		entry := gitFileChange{Path: path, OrigPath: old}
		if x == '?' && y == '?' {
			entry.Status = "?"
			result.Untracked = append(result.Untracked, entry)
			continue
		}
		if strings.Contains("|DD|AU|UD|UA|DU|AA|UU|", "|"+line[:2]+"|") {
			entry.Status = "U"
			entry.ConflictKind = line[:2]
			result.Conflicts = append(result.Conflicts, entry)
			continue
		}
		if info, err := os.Stat(filepath.Join(cwd, filepath.FromSlash(path))); err == nil && info.IsDir() {
			entry.Submodule = true
		}
		if x != ' ' && x != '?' {
			entry.Status = string(x)
			result.Staged = append(result.Staged, entry)
		}
		if y != ' ' && y != '?' {
			entry.Status = string(y)
			result.Unstaged = append(result.Unstaged, entry)
		}
	}
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); result.RemoteURL = getGitRemoteURLCached(ctx, cwd) }()
	if len(result.Staged) > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			stats := readWorkspaceNumstat(ctx, cwd, "diff", "--cached", "--numstat", "-z")
			decorateWorkspaceChanges(result.Staged, stats)
		}()
	}
	if len(result.Unstaged) > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			stats := readWorkspaceNumstat(ctx, cwd, "diff", "--numstat", "-z")
			decorateWorkspaceChanges(result.Unstaged, stats)
		}()
	}
	if len(result.Untracked) > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for index := range result.Untracked {
				result.Untracked[index].Additions = countWorkspaceTextLines(filepath.Join(cwd, filepath.FromSlash(result.Untracked[index].Path)))
			}
		}()
	}
	if result.Ahead > 0 && result.Upstream != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			result.Committed = readWorkspaceBranchChanges(ctx, cwd, result.Upstream+"...HEAD")
		}()
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		out, _, _ := runGitReadOnlyCommand(ctx, cwd, "rev-parse", "--absolute-git-dir", "HEAD")
		fields := strings.Split(strings.TrimSpace(out), "\n")
		if len(fields) == 0 {
			return
		}
		directory := strings.TrimSpace(fields[0])
		if len(fields) > 1 {
			oid := strings.TrimSpace(fields[1])
			if len(oid) >= 40 && !strings.ContainsAny(oid, "^ ") {
				result.HeadOID = oid
			}
		}
		for _, candidate := range []struct{ file, operation string }{{"rebase-merge", "rebase"}, {"rebase-apply", "rebase"}, {"MERGE_HEAD", "merge"}, {"CHERRY_PICK_HEAD", "cherry-pick"}, {"REVERT_HEAD", "revert"}} {
			if _, err := os.Stat(filepath.Join(directory, candidate.file)); err == nil {
				result.Operation = candidate.operation
				break
			}
		}
	}()
	wg.Wait()
	return result
}

func parseWorkspaceBranchHeader(header string, status *gitStatusResponse) {
	if strings.HasPrefix(header, "HEAD (no branch)") {
		status.Branch = "HEAD"
		status.Detached = true
		return
	}
	header = strings.TrimPrefix(strings.TrimPrefix(header, "No commits yet on "), "Initial commit on ")
	branch, upstream, has := strings.Cut(header, "...")
	status.Branch = branch
	if !has {
		return
	}
	upstream, counts, _ := strings.Cut(upstream, " [")
	status.Upstream = upstream
	for _, part := range strings.Split(strings.TrimSuffix(counts, "]"), ",") {
		part = strings.TrimSpace(part)
		if strings.HasPrefix(part, "ahead ") {
			status.Ahead, _ = strconv.Atoi(strings.TrimPrefix(part, "ahead "))
		}
		if strings.HasPrefix(part, "behind ") {
			status.Behind, _ = strconv.Atoi(strings.TrimPrefix(part, "behind "))
		}
	}
}

func readWorkspaceNumstat(ctx context.Context, cwd string, args ...string) map[string][2]int {
	out, _, err := runGitReadOnlyCommand(ctx, cwd, args...)
	if err != nil {
		return map[string][2]int{}
	}
	return parseWorkspaceNumstat(out)
}
func parseWorkspaceNumstat(out string) map[string][2]int {
	result := map[string][2]int{}
	parts := strings.Split(out, "\x00")
	for index := 0; index < len(parts); index++ {
		fields := strings.SplitN(parts[index], "\t", 3)
		if len(fields) != 3 {
			continue
		}
		name := fields[2]
		if name == "" && index+2 < len(parts) {
			index += 2
			name = parts[index]
		}
		added, _ := strconv.Atoi(fields[0])
		deleted, _ := strconv.Atoi(fields[1])
		result[filepath.ToSlash(name)] = [2]int{added, deleted}
	}
	return result
}
func decorateWorkspaceChanges(entries []gitFileChange, stats map[string][2]int) {
	for index := range entries {
		counts := stats[entries[index].Path]
		entries[index].Additions = counts[0]
		entries[index].Deletions = counts[1]
	}
}
func parseWorkspaceNameStatus(out string) []gitFileChange {
	result := []gitFileChange{}
	parts := strings.Split(out, "\x00")
	for index := 0; index+1 < len(parts); index++ {
		code := parts[index]
		if code == "" {
			continue
		}
		index++
		entry := gitFileChange{Status: code[:1], Path: filepath.ToSlash(parts[index])}
		if code[0] == 'R' || code[0] == 'C' {
			if index+1 >= len(parts) {
				break
			}
			entry.OrigPath = entry.Path
			index++
			entry.Path = filepath.ToSlash(parts[index])
		}
		result = append(result, entry)
	}
	return result
}
func readWorkspaceBranchChanges(ctx context.Context, cwd, rangeSpec string) []gitFileChange {
	out, _, err := runGitReadOnlyCommand(ctx, cwd, "diff", "--name-status", "-z", rangeSpec)
	if err != nil {
		return nil
	}
	entries := parseWorkspaceNameStatus(out)
	decorateWorkspaceChanges(entries, readWorkspaceNumstat(ctx, cwd, "diff", "--numstat", "-z", rangeSpec))
	return entries
}
func verifyWorkspaceGitRef(ctx context.Context, cwd, ref string) (string, error) {
	if ref == "" || strings.HasPrefix(ref, "-") {
		return "", errors.New("a Git commit or branch is required")
	}
	out, stderr, err := runGitReadOnlyCommand(ctx, cwd, "rev-parse", "--verify", "--end-of-options", ref+"^{commit}")
	if err != nil {
		return "", fmt.Errorf("invalid Git ref: %s", strings.TrimSpace(stderr))
	}
	return strings.TrimSpace(out), nil
}
