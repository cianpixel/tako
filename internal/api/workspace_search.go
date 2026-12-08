package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/cianpixel/tako/internal/config"
)

type workspaceSearchMatch struct {
	Line        int    `json:"line"`
	Column      int    `json:"column"`
	Length      int    `json:"length"`
	LineContent string `json:"line_content"`
}

type workspaceSearchFileResult struct {
	Path    string                 `json:"path"`
	Matches []workspaceSearchMatch `json:"matches"`
}

type workspaceSearchResponse struct {
	Files        []workspaceSearchFileResult `json:"files"`
	TotalMatches int                         `json:"total_matches"`
	TotalFiles   int                         `json:"total_files"`
	Truncated    bool                        `json:"truncated"`
	DurationMS   int64                       `json:"duration_ms"`
}

type workspaceFileMatch struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	Dir    string `json:"dir"`
	Hidden bool   `json:"hidden"`
}

var defaultSkipSearchDirs = map[string]struct{}{
	".git":         {},
	"node_modules": {},
	"dist":         {},
	"build":        {},
	"out":          {},
	".next":        {},
	".nuxt":        {},
	".svelte-kit":  {},
	"target":       {},
	".venv":        {},
	"venv":         {},
	"__pycache__":  {},
	".cache":       {},
	"coverage":     {},
}

func parseGlobList(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(strings.ReplaceAll(p, "\\", "/"))
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}

func matchSimpleGlob(pattern, relPath string) bool {
	pattern = strings.ToLower(strings.TrimPrefix(pattern, "./"))
	relLower := strings.ToLower(relPath)
	base := path.Base(relLower)

	// Handle directory prefix patterns like "src/**" or "dist/**"
	if strings.HasSuffix(pattern, "/**") {
		prefix := strings.TrimSuffix(pattern, "/**")
		return relLower == prefix || strings.HasPrefix(relLower, prefix+"/")
	}
	if strings.HasPrefix(pattern, "**/") {
		sub := strings.TrimPrefix(pattern, "**/")
		if ok, _ := path.Match(sub, base); ok {
			return true
		}
		if ok, _ := path.Match(sub, relLower); ok {
			return true
		}
		return strings.Contains(relLower, "/"+sub)
	}
	// Patterns without "/" match against basename (e.g. "*.ts", "*.min.js")
	if !strings.Contains(pattern, "/") {
		ok, _ := path.Match(pattern, base)
		return ok
	}
	// Patterns with "/" match full relative path (supporting simple ** wildcard)
	if strings.Contains(pattern, "**") {
		reStr := "^" + regexp.QuoteMeta(pattern) + "$"
		reStr = strings.ReplaceAll(reStr, `\*\*`, ".*")
		reStr = strings.ReplaceAll(reStr, `\*`, "[^/]*")
		reStr = strings.ReplaceAll(reStr, `\?`, ".")
		if re, err := regexp.Compile(reStr); err == nil {
			return re.MatchString(relLower)
		}
	}
	ok, _ := path.Match(pattern, relLower)
	return ok
}

func matchesIncludeExclude(relPath string, includes, excludes []string) bool {
	if len(includes) > 0 {
		matched := false
		for _, pat := range includes {
			if matchSimpleGlob(pat, relPath) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	for _, pat := range excludes {
		if matchSimpleGlob(pat, relPath) {
			return false
		}
	}
	return true
}

type cachedFileIndex struct {
	files     []string
	fetchedAt time.Time
}

var (
	workspaceFileIndexMu    sync.RWMutex
	workspaceFileIndexCache = map[string]cachedFileIndex{}
)

func invalidateWorkspaceFileIndexCache(cwd string) {
	prefix := strings.ToLower(filepath.Clean(cwd))
	workspaceFileIndexMu.Lock()
	for k := range workspaceFileIndexCache {
		if k == prefix || strings.HasPrefix(k, prefix+"|") {
			delete(workspaceFileIndexCache, k)
		}
	}
	workspaceFileIndexMu.Unlock()
}

// listWorkspaceCandidateFiles uses `git ls-files` when available (respects .gitignore and is
// orders of magnitude faster on large repos), with a short-lived in-memory cache invalidated
// instantaneously by the native FS watcher on file add/delete/rename.
func listWorkspaceCandidateFiles(ctx context.Context, absRoot string, showDotfiles bool, includeIgnored ...bool) []string {
	ignored := len(includeIgnored) > 0 && includeIgnored[0]
	cacheKey := strings.ToLower(filepath.Clean(absRoot)) + "|" + strconv.FormatBool(showDotfiles) + "|" + strconv.FormatBool(ignored)
	workspaceFileIndexMu.RLock()
	cached, ok := workspaceFileIndexCache[cacheKey]
	workspaceFileIndexMu.RUnlock()
	if ok && time.Since(cached.fetchedAt) < 15*time.Second {
		return cached.files
	}

	var result []string
	// Fast path: git ls-files (cached + untracked non-ignored)
	if _, err := os.Stat(filepath.Join(absRoot, ".git")); err == nil {
		cctx, cancel := context.WithTimeout(ctx, 4*time.Second)
		defer cancel()
		args := []string{"--no-optional-locks", "ls-files", "-z", "--cached", "--others"}
		if !ignored {
			args = append(args, "--exclude-standard")
		}
		cmd := config.HideWindow(exec.CommandContext(cctx, "git", args...))
		cmd.Dir = absRoot
		out, err := cmd.Output()
		if err == nil && len(out) > 0 {
			parts := bytes.Split(out, []byte{0})
			files := make([]string, 0, len(parts))
			for _, p := range parts {
				if len(p) == 0 {
					continue
				}
				rel := filepath.ToSlash(string(p))
				if isExplorerStagingPath(rel) {
					continue
				}
				if !showDotfiles && hasHiddenSegment(rel) {
					continue
				}
				files = append(files, rel)
			}
			result = files
		}
	}

	if result == nil {
		// Fallback: WalkDir skipping heavy/ignored directories
		var files []string
		const maxWalkFiles = 25000
		_ = filepath.WalkDir(absRoot, func(p string, d fs.DirEntry, err error) error {
			if err != nil || ctx.Err() != nil {
				return nil
			}
			if p == absRoot {
				return nil
			}
			name := d.Name()
			if name == ".git" || strings.HasPrefix(name, explorerStagingPrefix) {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			if d.IsDir() {
				if _, skip := defaultSkipSearchDirs[name]; skip && !ignored {
					return filepath.SkipDir
				}
				if !showDotfiles && strings.HasPrefix(name, ".") {
					return filepath.SkipDir
				}
				return nil
			}
			if !showDotfiles && strings.HasPrefix(name, ".") {
				return nil
			}
			rel, rerr := filepath.Rel(absRoot, p)
			if rerr != nil {
				return nil
			}
			files = append(files, filepath.ToSlash(rel))
			if len(files) >= maxWalkFiles {
				return fs.SkipAll
			}
			return nil
		})
		result = files
	}

	workspaceFileIndexMu.Lock()
	if len(workspaceFileIndexCache) > 32 {
		workspaceFileIndexCache = map[string]cachedFileIndex{}
	}
	workspaceFileIndexCache[cacheKey] = cachedFileIndex{
		files:     result,
		fetchedAt: time.Now(),
	}
	workspaceFileIndexMu.Unlock()
	return result
}

func hasHiddenSegment(rel string) bool {
	for _, seg := range strings.Split(rel, "/") {
		if strings.HasPrefix(seg, ".") && seg != "." && seg != ".." {
			return true
		}
	}
	return false
}

func (s *Server) handleWorkspaceFindFiles(w http.ResponseWriter, r *http.Request) {
	cwd := r.URL.Query().Get("cwd")
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	showDotfiles := r.URL.Query().Get("show_dotfiles") != "0"
	limit := 150
	if rawLim := strings.TrimSpace(r.URL.Query().Get("limit")); rawLim != "" {
		if n, err := strconv.Atoi(rawLim); err == nil && n > 0 && n <= 25000 {
			limit = n
		}
	}

	absRoot, _, err := resolveSafeWorkspacePath(cwd, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	if query == "" {
		writeJSON(w, 200, map[string]any{"items": []workspaceFileMatch{}, "total": 0})
		return
	}

	candidates := listWorkspaceCandidateFiles(r.Context(), absRoot, showDotfiles, r.URL.Query().Get("show_ignored") == "1")
	qLower := strings.ToLower(strings.ReplaceAll(query, "\\", "/"))

	type scoredFile struct {
		match workspaceFileMatch
		score int
	}
	scored := make([]scoredFile, 0, 64)
	for _, rel := range candidates {
		relLower := strings.ToLower(rel)
		name := path.Base(rel)
		nameLower := strings.ToLower(name)
		var score int
		switch {
		case nameLower == qLower:
			score = 100
		case strings.HasPrefix(nameLower, qLower):
			score = 80
		case strings.Contains(nameLower, qLower):
			score = 60
		case strings.Contains(relLower, qLower):
			score = 35
		default:
			continue
		}
		dir := path.Dir(rel)
		if dir == "." {
			dir = ""
		}
		scored = append(scored, scoredFile{
			match: workspaceFileMatch{
				Name:   name,
				Path:   rel,
				Dir:    dir,
				Hidden: hasHiddenSegment(rel),
			},
			score: score,
		})
	}

	sort.Slice(scored, func(i, j int) bool {
		if scored[i].score != scored[j].score {
			return scored[i].score > scored[j].score
		}
		if len(scored[i].match.Path) != len(scored[j].match.Path) {
			return len(scored[i].match.Path) < len(scored[j].match.Path)
		}
		return scored[i].match.Path < scored[j].match.Path
	})

	total := len(scored)
	if len(scored) > limit {
		scored = scored[:limit]
	}
	out := make([]workspaceFileMatch, len(scored))
	for i, s := range scored {
		out[i] = s.match
	}
	writeJSON(w, 200, map[string]any{
		"items": out,
		"total": total,
	})
}

var (
	rgPathOnce   sync.Once
	rgPathCached string
)

func cachedRipgrepPath() string {
	rgPathOnce.Do(func() {
		if p, err := exec.LookPath("rg"); err == nil {
			rgPathCached = p
		}
	})
	return rgPathCached
}

// bytesContainsFoldASCII is a zero-allocation whole-file pre-filter for ASCII case-insensitive queries.
// For non-ASCII queries it returns true so the caller falls back to full Unicode scanning.
func bytesContainsFoldASCII(haystack, needleLower []byte) bool {
	n := len(needleLower)
	if n == 0 {
		return true
	}
	if n > len(haystack) {
		return false
	}
	for i := 0; i < n; i++ {
		if needleLower[i] >= 0x80 {
			return true
		}
	}
	first := needleLower[0]
	firstUpper := first
	if first >= 'a' && first <= 'z' {
		firstUpper = first - ('a' - 'A')
	}
	limit := len(haystack) - n
	for i := 0; i <= limit; i++ {
		c := haystack[i]
		if c != first && c != firstUpper {
			continue
		}
		matched := true
		for j := 1; j < n; j++ {
			hc := haystack[i+j]
			if hc >= 'A' && hc <= 'Z' {
				hc += 'a' - 'A'
			}
			if hc != needleLower[j] {
				matched = false
				break
			}
		}
		if matched {
			return true
		}
	}
	return false
}

func (s *Server) handleWorkspaceSearch(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	cwd := r.URL.Query().Get("cwd")
	query := r.URL.Query().Get("q")
	if strings.TrimSpace(query) == "" {
		writeJSON(w, 200, workspaceSearchResponse{Files: []workspaceSearchFileResult{}})
		return
	}

	absRoot, _, err := resolveSafeWorkspacePath(cwd, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}

	caseSensitive := r.URL.Query().Get("case_sensitive") == "1" || r.URL.Query().Get("case_sensitive") == "true"
	wholeWord := r.URL.Query().Get("whole_word") == "1" || r.URL.Query().Get("whole_word") == "true"
	useRegex := r.URL.Query().Get("regex") == "1" || r.URL.Query().Get("regex") == "true"
	includes := parseGlobList(r.URL.Query().Get("include"))
	excludes := parseGlobList(r.URL.Query().Get("exclude"))

	maxResults := 500
	if raw := strings.TrimSpace(r.URL.Query().Get("max_results")); raw != "" {
		if n, convErr := strconv.Atoi(raw); convErr == nil && n > 0 && n <= 25000 {
			maxResults = n
		}
	}
	// Probe one beyond the global budget so a single large file also reports truncation.
	maxPerFile := maxResults + 1
	if raw := strings.TrimSpace(r.URL.Query().Get("max_per_file")); raw != "" {
		if n, convErr := strconv.Atoi(raw); convErr == nil && n > 0 && n <= 500 {
			maxPerFile = n
		}
	}

	// Build matcher (validate regex early so invalid user regex returns 400 cleanly)
	var re *regexp.Regexp
	if useRegex || wholeWord {
		pattern := query
		if !useRegex {
			pattern = regexp.QuoteMeta(query)
		}
		if wholeWord {
			pattern = `\b(?:` + pattern + `)\b`
		}
		if !caseSensitive {
			pattern = "(?i)" + pattern
		}
		re, err = regexp.Compile(pattern)
		if err != nil {
			writeErr(w, 400, "INVALID_REGEX", err.Error())
			return
		}
	}

	// Fast path: use ripgrep (`rg`) if installed in PATH (cached once at startup)
	if rgPath := cachedRipgrepPath(); rgPath != "" {
		if resp, rgErr := runRipgrepSearch(r.Context(), rgPath, absRoot, query, caseSensitive, wholeWord, useRegex, includes, excludes, maxResults, maxPerFile, started); rgErr == nil {
			writeJSON(w, 200, resp)
			return
		}
	}

	// Native concurrent Go search engine (zero external deps, respects .gitignore via git ls-files)
	resp := runNativeGoSearch(r.Context(), absRoot, query, re, caseSensitive, includes, excludes, maxResults, maxPerFile, started)
	writeJSON(w, 200, resp)
}

func runRipgrepSearch(
	ctx context.Context,
	rgPath, absRoot, query string,
	caseSensitive, wholeWord, useRegex bool,
	includes, excludes []string,
	maxResults, maxPerFile int,
	started time.Time,
) (workspaceSearchResponse, error) {
	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	args := []string{"--json", "--hidden", "--glob", "!.git/**", "--glob", "!**/.tako-operation-*", "--max-count", strconv.Itoa(maxPerFile), "--max-filesize", "2M"}
	if caseSensitive {
		args = append(args, "--case-sensitive")
	} else {
		args = append(args, "--ignore-case")
	}
	if wholeWord {
		args = append(args, "--word-regexp")
	}
	if !useRegex {
		args = append(args, "--fixed-strings")
	}
	for _, inc := range includes {
		args = append(args, "--glob", inc)
	}
	for _, exc := range excludes {
		args = append(args, "--glob", "!"+exc)
	}
	args = append(args, "--", query, ".")

	cmd := config.HideWindow(exec.CommandContext(cctx, rgPath, args...))
	cmd.Dir = absRoot
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return workspaceSearchResponse{}, err
	}
	if err := cmd.Start(); err != nil {
		return workspaceSearchResponse{}, err
	}

	fileMap := make(map[string]*workspaceSearchFileResult)
	var fileOrder []string
	totalMatches := 0
	truncated := false

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 2*1024*1024)
	for scanner.Scan() {
		var evt struct {
			Type string `json:"type"`
			Data struct {
				Path struct {
					Text string `json:"text"`
				} `json:"path"`
				Lines struct {
					Text string `json:"text"`
				} `json:"lines"`
				LineNumber int `json:"line_number"`
				Submatches []struct {
					Start int `json:"start"`
					End   int `json:"end"`
				} `json:"submatches"`
			} `json:"data"`
		}
		if err := json.Unmarshal(scanner.Bytes(), &evt); err != nil || evt.Type != "match" {
			continue
		}
		rel := strings.TrimPrefix(filepath.ToSlash(evt.Data.Path.Text), "./")
		lineText := strings.TrimRight(evt.Data.Lines.Text, "\r\n")
		fr, ok := fileMap[rel]
		if !ok {
			fr = &workspaceSearchFileResult{Path: rel}
			fileMap[rel] = fr
			fileOrder = append(fileOrder, rel)
		}
		for _, sm := range evt.Data.Submatches {
			if totalMatches >= maxResults {
				truncated = true
				cancel()
				break
			}
			colRune := utf8.RuneCountInString(lineText[:minInt(sm.Start, len(lineText))]) + 1
			lenRune := utf8.RuneCountInString(lineText[minInt(sm.Start, len(lineText)):minInt(sm.End, len(lineText))])
			dispLine, adjCol := clipLongLine(lineText, colRune, lenRune)
			fr.Matches = append(fr.Matches, workspaceSearchMatch{
				Line:        evt.Data.LineNumber,
				Column:      adjCol,
				Length:      lenRune,
				LineContent: dispLine,
			})
			totalMatches++
		}
		if truncated {
			break
		}
	}
	_ = cmd.Wait()

	files := make([]workspaceSearchFileResult, 0, len(fileOrder))
	for _, p := range fileOrder {
		if len(fileMap[p].Matches) > 0 {
			files = append(files, *fileMap[p])
		}
	}
	return workspaceSearchResponse{
		Files:        files,
		TotalMatches: totalMatches,
		TotalFiles:   len(files),
		Truncated:    truncated,
		DurationMS:   time.Since(started).Milliseconds(),
	}, nil
}

func runNativeGoSearch(
	ctx context.Context,
	absRoot, query string,
	re *regexp.Regexp,
	caseSensitive bool,
	includes, excludes []string,
	maxResults, maxPerFile int,
	started time.Time,
) workspaceSearchResponse {
	candidates := listWorkspaceCandidateFiles(ctx, absRoot, true)
	filtered := make([]string, 0, len(candidates))
	for _, rel := range candidates {
		if matchesIncludeExclude(rel, includes, excludes) {
			filtered = append(filtered, rel)
		}
	}

	workers := runtime.NumCPU()
	if workers < 2 {
		workers = 2
	}
	if workers > 8 {
		workers = 8
	}

	qLower := strings.ToLower(query)
	qBytes := []byte(query)
	qLowerBytes := []byte(qLower)
	qRuneLen := utf8.RuneCountInString(query)

	jobs := make(chan string, 128)
	var (
		mu           sync.Mutex
		results      = make([]workspaceSearchFileResult, 0)
		totalMatches atomic.Int64
		truncated    atomic.Bool
	)

	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			const maxFileSize = 2 * 1024 * 1024
			for rel := range jobs {
				if ctx.Err() != nil || truncated.Load() {
					continue
				}
				fullPath := filepath.Join(absRoot, filepath.FromSlash(rel))
				f, err := os.Open(fullPath)
				if err != nil {
					continue
				}
				info, statErr := f.Stat()
				if statErr != nil || info.IsDir() || info.Size() == 0 || info.Size() > maxFileSize {
					_ = f.Close()
					continue
				}
				data, err := io.ReadAll(io.LimitReader(f, maxFileSize))
				_ = f.Close()
				if err != nil || len(data) == 0 {
					continue
				}
				// Fast binary detection in first 8KB
				probeLen := len(data)
				if probeLen > 8192 {
					probeLen = 8192
				}
				if bytes.IndexByte(data[:probeLen], 0) >= 0 {
					continue
				}
				// Fast zero-allocation whole-file pre-check before splitting lines
				if re != nil {
					if !re.Match(data) {
						continue
					}
				} else if caseSensitive {
					if !bytes.Contains(data, qBytes) {
						continue
					}
				} else if !bytesContainsFoldASCII(data, qLowerBytes) {
					continue
				}

				matches := scanFileContent(string(data), query, qLower, qRuneLen, re, caseSensitive, maxPerFile)
				if len(matches) == 0 {
					continue
				}

				mu.Lock()
				remaining := int64(maxResults) - totalMatches.Load()
				if remaining <= 0 {
					truncated.Store(true)
					mu.Unlock()
					continue
				}
				if int64(len(matches)) > remaining {
					matches = matches[:remaining]
					truncated.Store(true)
				}
				totalMatches.Add(int64(len(matches)))
				results = append(results, workspaceSearchFileResult{
					Path:    rel,
					Matches: matches,
				})
				mu.Unlock()
			}
		}()
	}

	for _, rel := range filtered {
		if ctx.Err() != nil || truncated.Load() {
			break
		}
		jobs <- rel
	}
	close(jobs)
	wg.Wait()

	sort.Slice(results, func(i, j int) bool {
		return results[i].Path < results[j].Path
	})

	return workspaceSearchResponse{
		Files:        results,
		TotalMatches: int(totalMatches.Load()),
		TotalFiles:   len(results),
		Truncated:    truncated.Load(),
		DurationMS:   time.Since(started).Milliseconds(),
	}
}

func scanFileContent(content, query, qLower string, qRuneLen int, re *regexp.Regexp, caseSensitive bool, maxPerFile int) []workspaceSearchMatch {
	var matches []workspaceSearchMatch
	lineNum := 0
	start := 0
	for start <= len(content) {
		lineNum++
		end := strings.IndexByte(content[start:], '\n')
		var line string
		if end < 0 {
			line = content[start:]
			start = len(content) + 1
		} else {
			line = content[start : start+end]
			start = start + end + 1
		}
		line = strings.TrimSuffix(line, "\r")
		if line == "" {
			continue
		}

		if re != nil {
			locs := re.FindAllStringIndex(line, maxPerFile-len(matches))
			for _, loc := range locs {
				if loc[1] <= loc[0] {
					continue
				}
				col := utf8.RuneCountInString(line[:loc[0]]) + 1
				mlen := utf8.RuneCountInString(line[loc[0]:loc[1]])
				dispLine, adjCol := clipLongLine(line, col, mlen)
				matches = append(matches, workspaceSearchMatch{
					Line:        lineNum,
					Column:      adjCol,
					Length:      mlen,
					LineContent: dispLine,
				})
				if len(matches) >= maxPerFile {
					return matches
				}
			}
			continue
		}

		haystack := line
		needle := query
		if !caseSensitive {
			haystack = strings.ToLower(line)
			needle = qLower
		}
		offset := 0
		for {
			idx := strings.Index(haystack[offset:], needle)
			if idx < 0 {
				break
			}
			bytePos := offset + idx
			// Use rune position on haystack; safe for ASCII & common Unicode
			col := utf8.RuneCountInString(haystack[:bytePos]) + 1
			dispLine, adjCol := clipLongLine(line, col, qRuneLen)
			matches = append(matches, workspaceSearchMatch{
				Line:        lineNum,
				Column:      adjCol,
				Length:      qRuneLen,
				LineContent: dispLine,
			})
			if len(matches) >= maxPerFile {
				return matches
			}
			offset = bytePos + len(needle)
		}
	}
	return matches
}

func clipLongLine(line string, col, mlen int) (string, int) {
	runes := []rune(line)
	if len(runes) <= 320 {
		return line, col
	}
	startIdx := col - 1 - 60
	if startIdx < 0 {
		startIdx = 0
	}
	endIdx := col - 1 + mlen + 180
	if endIdx > len(runes) {
		endIdx = len(runes)
	}
	// Avoid splitting leading whitespace awkwardly
	for startIdx > 0 && unicode.IsSpace(runes[startIdx]) {
		startIdx++
	}
	return string(runes[startIdx:endIdx]), col - startIdx
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
