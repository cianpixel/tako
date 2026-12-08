package api

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

const (
	catFileIdleTTL          = 60 * time.Second
	maxCatFileDrainBytes    = 16 * 1024 * 1024
	maxCatFilePooledWorkers = 12
)

type resolvedGitDirs struct {
	worktreeGitDir string
	commonGitDir   string
}

// resolveGitDirs inspects <repoRoot>/.git in pure Go without spawning git.exe.
// Handles both standard repositories (.git directory) and linked worktrees (.git file).
func resolveGitDirs(repoRoot string) (resolvedGitDirs, bool) {
	dotGit := filepath.Join(repoRoot, ".git")
	info, err := os.Stat(dotGit)
	if err != nil {
		return resolvedGitDirs{}, false
	}
	if info.IsDir() {
		clean := filepath.Clean(dotGit)
		return resolvedGitDirs{worktreeGitDir: clean, commonGitDir: clean}, true
	}
	raw, err := os.ReadFile(dotGit)
	if err != nil {
		return resolvedGitDirs{}, false
	}
	line := strings.TrimSpace(string(raw))
	if !strings.HasPrefix(strings.ToLower(line), "gitdir:") {
		return resolvedGitDirs{}, false
	}
	gitDirSpec := strings.TrimSpace(line[len("gitdir:"):])
	if !filepath.IsAbs(gitDirSpec) {
		gitDirSpec = filepath.Join(repoRoot, filepath.FromSlash(gitDirSpec))
	}
	wtGitDir := filepath.Clean(gitDirSpec)
	commonDir := wtGitDir
	if commonRaw, cErr := os.ReadFile(filepath.Join(wtGitDir, "commondir")); cErr == nil {
		relCommon := strings.TrimSpace(string(commonRaw))
		if relCommon != "" {
			if !filepath.IsAbs(relCommon) {
				commonDir = filepath.Clean(filepath.Join(wtGitDir, filepath.FromSlash(relCommon)))
			} else {
				commonDir = filepath.Clean(relCommon)
			}
		}
	}
	return resolvedGitDirs{worktreeGitDir: wtGitDir, commonGitDir: commonDir}, true
}

func isFullHexOID(s string) bool {
	if len(s) != 40 && len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}

// readRefOIDFast resolves a ref (like "HEAD" or "refs/heads/main") in pure Go without spawning git.exe.
func readRefOIDFast(dirs resolvedGitDirs, ref string) (string, bool) {
	if isFullHexOID(ref) {
		return strings.ToLower(ref), true
	}
	cur := ref
	for depth := 0; depth < 6; depth++ {
		var raw []byte
		var err error
		if cur == "HEAD" || strings.HasPrefix(cur, "worktrees/") {
			raw, err = os.ReadFile(filepath.Join(dirs.worktreeGitDir, filepath.FromSlash(cur)))
		} else {
			cand := cur
			if !strings.HasPrefix(cand, "refs/") {
				cand = "refs/heads/" + cur
			}
			raw, err = os.ReadFile(filepath.Join(dirs.commonGitDir, filepath.FromSlash(cand)))
			if err != nil && !strings.HasPrefix(cur, "refs/") {
				raw, err = os.ReadFile(filepath.Join(dirs.commonGitDir, "refs", "remotes", filepath.FromSlash(cur)))
			}
			if err != nil {
				if oid, ok := lookupPackedRefOID(dirs.commonGitDir, cand); ok {
					return oid, true
				}
				if !strings.HasPrefix(cur, "refs/") {
					if oid, ok := lookupPackedRefOID(dirs.commonGitDir, "refs/remotes/"+cur); ok {
						return oid, true
					}
				}
				return "", false
			}
		}
		if err != nil {
			return "", false
		}
		text := strings.TrimSpace(string(raw))
		if strings.HasPrefix(text, "ref:") {
			cur = strings.TrimSpace(text[len("ref:"):])
			continue
		}
		if isFullHexOID(text) {
			return strings.ToLower(text), true
		}
		return "", false
	}
	return "", false
}

func lookupPackedRefOID(commonGitDir, fullRef string) (string, bool) {
	f, err := os.Open(filepath.Join(commonGitDir, "packed-refs"))
	if err != nil {
		return "", false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || line[0] == '#' || line[0] == '^' {
			continue
		}
		oid, name, ok := strings.Cut(line, " ")
		if ok && strings.TrimSpace(name) == fullRef && isFullHexOID(oid) {
			return strings.ToLower(oid), true
		}
	}
	return "", false
}

type indexStamp struct {
	mtimeNs int64
	size    int64
}

func statGitIndex(worktreeGitDir string) indexStamp {
	info, err := os.Stat(filepath.Join(worktreeGitDir, "index"))
	if err != nil {
		return indexStamp{}
	}
	return indexStamp{mtimeNs: info.ModTime().UnixNano(), size: info.Size()}
}

type catFileWorker struct {
	mu          sync.Mutex
	worktreeDir string
	indexAtOpen indexStamp
	cmd         *exec.Cmd
	stdin       io.WriteCloser
	stdout      *bufio.Reader
	lastUsed    time.Time
	dead        bool
}

func startCatFileWorker(dirs resolvedGitDirs) (*catFileWorker, error) {
	idxStamp := statGitIndex(dirs.worktreeGitDir)
	cmd := config.HideWindow(exec.Command(
		"git",
		"--no-optional-locks",
		"--git-dir="+dirs.worktreeGitDir,
		"cat-file",
		"--batch",
	))
	// Run with CWD in system temp dir so Windows never holds a directory lock on the user's worktree.
	cmd.Dir = os.TempDir()
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return nil, err
	}
	return &catFileWorker{
		worktreeDir: dirs.worktreeGitDir,
		indexAtOpen: idxStamp,
		cmd:         cmd,
		stdin:       stdin,
		stdout:      bufio.NewReaderSize(stdout, 64*1024),
		lastUsed:    time.Now(),
	}, nil
}

func (w *catFileWorker) killLocked() {
	if w.dead {
		return
	}
	w.dead = true
	if w.stdin != nil {
		_ = w.stdin.Close()
	}
	if w.cmd != nil && w.cmd.Process != nil {
		_ = w.cmd.Process.Kill()
		_ = w.cmd.Wait()
	}
}

func (w *catFileWorker) Close() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.killLocked()
}

var errCatFileProtocolBroken = errors.New("cat-file protocol out of sync")

func (w *catFileWorker) readBlob(spec string, maxBytes int) ([]byte, bool, error) {
	if strings.ContainsAny(spec, "\r\n\x00") {
		return nil, false, errors.New("invalid object spec")
	}
	w.mu.Lock()
	defer w.mu.Unlock()

	if w.dead {
		return nil, false, errCatFileProtocolBroken
	}
	w.lastUsed = time.Now()

	if _, err := io.WriteString(w.stdin, spec+"\n"); err != nil {
		w.killLocked()
		return nil, false, errCatFileProtocolBroken
	}

	headerLine, err := w.stdout.ReadString('\n')
	if err != nil {
		w.killLocked()
		return nil, false, errCatFileProtocolBroken
	}
	header := strings.TrimRight(headerLine, "\r\n")
	if strings.HasSuffix(header, " missing") {
		return nil, false, os.ErrNotExist
	}

	// Expected format: "<oid> <type> <size>"
	parts := strings.Fields(header)
	if len(parts) < 3 {
		w.killLocked()
		return nil, false, errCatFileProtocolBroken
	}
	objType := parts[1]
	size, parseErr := strconv.ParseInt(parts[2], 10, 64)
	if parseErr != nil || size < 0 {
		w.killLocked()
		return nil, false, errCatFileProtocolBroken
	}

	// Over maxBytes: drain if reasonably small so worker stays reusable; otherwise kill worker immediately.
	if maxBytes > 0 && size > int64(maxBytes) {
		if size <= maxCatFileDrainBytes {
			if _, dErr := io.CopyN(io.Discard, w.stdout, size+1); dErr != nil {
				w.killLocked()
			}
		} else {
			w.killLocked()
		}
		return nil, true, nil
	}

	buf := make([]byte, size)
	if _, err := io.ReadFull(w.stdout, buf); err != nil {
		w.killLocked()
		return nil, false, errCatFileProtocolBroken
	}
	// Consume trailing LF delimiter
	if _, err := w.stdout.ReadByte(); err != nil {
		w.killLocked()
		return nil, false, errCatFileProtocolBroken
	}

	if objType != "blob" {
		return nil, false, os.ErrNotExist
	}
	return buf, false, nil
}

type gitCatFilePool struct {
	mu      sync.Mutex
	workers map[string]*catFileWorker
	closed  bool
}

var defaultCatFilePool = &gitCatFilePool{
	workers: make(map[string]*catFileWorker),
}

func (p *gitCatFilePool) evictIdleLocked(now time.Time) {
	for k, w := range p.workers {
		w.mu.Lock()
		idle := w.dead || now.Sub(w.lastUsed) > catFileIdleTTL
		if idle {
			w.killLocked()
			delete(p.workers, k)
		}
		w.mu.Unlock()
	}
	for len(p.workers) >= maxCatFilePooledWorkers {
		var oldestKey string
		var oldestTime time.Time
		for k, w := range p.workers {
			w.mu.Lock()
			lu := w.lastUsed
			w.mu.Unlock()
			if oldestKey == "" || lu.Before(oldestTime) {
				oldestKey = k
				oldestTime = lu
			}
		}
		if oldestKey == "" {
			break
		}
		if victim := p.workers[oldestKey]; victim != nil {
			victim.Close()
		}
		delete(p.workers, oldestKey)
	}
}

func (p *gitCatFilePool) InvalidateRepo(repoRoot string) {
	dirs, ok := resolveGitDirs(repoRoot)
	if !ok {
		return
	}
	key := strings.ToLower(dirs.worktreeGitDir)
	p.mu.Lock()
	w := p.workers[key]
	delete(p.workers, key)
	p.mu.Unlock()
	if w != nil {
		w.Close()
	}
}

func (p *gitCatFilePool) CloseAll() {
	p.mu.Lock()
	list := make([]*catFileWorker, 0, len(p.workers))
	for k, w := range p.workers {
		list = append(list, w)
		delete(p.workers, k)
	}
	p.mu.Unlock()
	for _, w := range list {
		w.Close()
	}
}

// readGitBlobFast reads a blob ("<oid>:<path>", "HEAD:<path>", or ":0:<path>") via a warm
// `git cat-file --batch` worker (~1ms), falling back to one-shot `git show` only if needed.
func readGitBlobFast(ctx context.Context, repoRoot string, ref string, slashRel string, maxBytes int) ([]byte, bool, error) {
	dirs, ok := resolveGitDirs(repoRoot)
	if ok {
		resolvedRef := ref
		needsIndexFresh := false
		if ref == ":0" || strings.EqualFold(ref, "INDEX") {
			resolvedRef = ":0"
			needsIndexFresh = true
		} else if oid, found := readRefOIDFast(dirs, ref); found {
			resolvedRef = oid
		}

		spec := resolvedRef + ":" + slashRel
		if resolvedRef == ":0" {
			spec = ":0:" + slashRel
		}

		key := strings.ToLower(dirs.worktreeGitDir)
		curIdx := indexStamp{}
		if needsIndexFresh {
			curIdx = statGitIndex(dirs.worktreeGitDir)
		}

		for attempt := 0; attempt < 2; attempt++ {
			p := defaultCatFilePool
			p.mu.Lock()
			p.evictIdleLocked(time.Now())
			worker := p.workers[key]
			if worker != nil && needsIndexFresh && worker.indexAtOpen != curIdx {
				delete(p.workers, key)
				p.mu.Unlock()
				worker.Close()
				worker = nil
			} else {
				p.mu.Unlock()
			}

			if worker == nil {
				started, sErr := startCatFileWorker(dirs)
				if sErr != nil {
					break
				}
				p.mu.Lock()
				if existing := p.workers[key]; existing != nil {
					p.mu.Unlock()
					started.Close()
					worker = existing
				} else {
					p.workers[key] = started
					p.mu.Unlock()
					worker = started
				}
			}

			data, tooLarge, rErr := worker.readBlob(spec, maxBytes)
			if errors.Is(rErr, errCatFileProtocolBroken) {
				p.mu.Lock()
				if p.workers[key] == worker {
					delete(p.workers, key)
				}
				p.mu.Unlock()
				worker.Close()
				continue
			}
			return data, tooLarge, rErr
		}
	}

	// Fallback to one-shot git show
	spec := ref + ":" + slashRel
	if ref == ":0" || strings.EqualFold(ref, "INDEX") {
		spec = ":0:" + slashRel
	}
	return runGitRawOutput(ctx, repoRoot, maxBytes, "show", spec)
}

// countLineDiffFast computes accurate +Additions / -Deletions between two text buffers in pure Go
// (~0.2-0.8ms) without spawning a separate `git diff -U3` subprocess when unified_diff is omitted.
func countLineDiffFast(origBytes, modBytes []byte) (additions int, deletions int) {
	splitNormLines := func(b []byte) []string {
		if len(b) == 0 {
			return nil
		}
		s := strings.ReplaceAll(string(b), "\r\n", "\n")
		s = strings.TrimSuffix(s, "\n")
		if s == "" {
			return []string{""}
		}
		return strings.Split(s, "\n")
	}

	a := splitNormLines(origBytes)
	b := splitNormLines(modBytes)
	if len(a) == 0 {
		return len(b), 0
	}
	if len(b) == 0 {
		return 0, len(a)
	}
	if bytes.Equal(origBytes, modBytes) {
		return 0, 0
	}

	// Trim identical prefix & suffix lines first (eliminates 90%+ of unchanged file lines in O(N))
	start := 0
	for start < len(a) && start < len(b) && a[start] == b[start] {
		start++
	}
	endA := len(a)
	endB := len(b)
	for endA > start && endB > start && a[endA-1] == b[endB-1] {
		endA--
		endB--
	}
	midA := a[start:endA]
	midB := b[start:endB]
	if len(midA) == 0 && len(midB) == 0 {
		return 0, 0
	}
	if len(midA) == 0 {
		return len(midB), 0
	}
	if len(midB) == 0 {
		return 0, len(midA)
	}

	// Myers O(ND) shortest edit script over the trimmed middle slice (bounded for pathological huge diffs)
	n, m := len(midA), len(midB)
	maxD := n + m
	if maxD <= 4000 {
		offset := maxD
		v := make([]int, 2*maxD+1)
		for d := 0; d <= maxD; d++ {
			for k := -d; k <= d; k += 2 {
				var x int
				if k == -d || (k != d && v[offset+k-1] < v[offset+k+1]) {
					x = v[offset+k+1]
				} else {
					x = v[offset+k-1] + 1
				}
				y := x - k
				for x < n && y < m && midA[x] == midB[y] {
					x++
					y++
				}
				v[offset+k] = x
				if x >= n && y >= m {
					// Edit distance d = deletions + additions, and m - n = additions - deletions
					additions = (d + m - n) / 2
					deletions = d - additions
					return additions, deletions
				}
			}
		}
	}

	// Fallback multiset line delta for massive >4000-line rewrites
	freq := make(map[string]int, len(midA))
	for _, line := range midA {
		freq[line]++
	}
	common := 0
	for _, line := range midB {
		if c := freq[line]; c > 0 {
			common++
			freq[line] = c - 1
		}
	}
	return len(midB) - common, len(midA) - common
}
