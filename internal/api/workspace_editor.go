package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/tako-dev/tako/internal/config"
)

const (
	maxEditorWriteBytes = 8 * 1024 * 1024
	maxRawFileBytes     = 16 * 1024 * 1024
	maxDiffSideBytes    = 4 * 1024 * 1024
)

type gitFileDiffResponse struct {
	Path         string `json:"path"`
	Original     string `json:"original"`
	Modified     string `json:"modified"`
	IsBinary     bool   `json:"is_binary"`
	IsImage      bool   `json:"is_image"`
	TooLarge     bool   `json:"too_large"`
	OriginalRef  string `json:"original_ref,omitempty"`
	ModifiedRef  string `json:"modified_ref,omitempty"`
	OriginalPath string `json:"original_path,omitempty"`
	Additions    int    `json:"additions"`
	Deletions    int    `json:"deletions"`
	UnifiedDiff  string `json:"unified_diff"`
}

func isImageExt(p string) bool {
	switch strings.ToLower(filepath.Ext(p)) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".avif", ".svg":
		return true
	default:
		return false
	}
}

func isBinaryBytes(data []byte) bool {
	if len(data) == 0 {
		return false
	}
	sample := data
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	if bytes.IndexByte(sample, 0) >= 0 {
		return true
	}
	return !utf8.Valid(sample)
}

func runGitRawOutput(ctx context.Context, cwd string, maxBytes int, args ...string) ([]byte, bool, error) {
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	fullArgs := make([]string, 0, len(args)+1)
	fullArgs = append(fullArgs, "--no-optional-locks")
	fullArgs = append(fullArgs, args...)
	cmd := config.HideWindow(exec.CommandContext(cctx, "git", fullArgs...))
	cmd.Dir = cwd
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := cmd.Run(); err != nil {
		return nil, false, err
	}
	b := stdout.Bytes()
	if maxBytes > 0 && len(b) > maxBytes {
		return b[:maxBytes], true, nil
	}
	return b, false, nil
}

func (s *Server) handleWorkspaceWriteFile(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CWD     string `json:"cwd"`
		Path    string `json:"path"`
		Content string `json:"content"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxEditorWriteBytes+64*1024)).Decode(&body); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return
	}
	if len(body.Content) > maxEditorWriteBytes {
		writeErr(w, 400, "FILE_TOO_LARGE", "file content exceeds 8 MB limit")
		return
	}
	_, target, err := resolveSafeWorkspacePath(body.CWD, body.Path)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	mode := os.FileMode(0o644)
	if info, statErr := os.Stat(target); statErr == nil {
		if info.IsDir() {
			writeErr(w, 400, "IS_DIRECTORY", "cannot write to a directory")
			return
		}
		mode = info.Mode().Perm()
	} else if !errors.Is(statErr, os.ErrNotExist) {
		writeErr(w, 400, "STAT_FAILED", statErr.Error())
		return
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		writeErr(w, 500, "MKDIR_FAILED", err.Error())
		return
	}
	if err := os.WriteFile(target, []byte(body.Content), mode); err != nil {
		writeErr(w, 500, "WRITE_FAILED", err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{
		"path": filepath.ToSlash(strings.TrimSpace(body.Path)),
		"size": len(body.Content),
	})
}

func (s *Server) handleWorkspaceFileRaw(w http.ResponseWriter, r *http.Request) {
	cwd := r.URL.Query().Get("cwd")
	rel := r.URL.Query().Get("path")
	ref := strings.TrimSpace(r.URL.Query().Get("ref"))
	absRoot, target, err := resolveSafeWorkspacePath(cwd, rel)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	var data []byte
	if ref == "" {
		info, statErr := os.Stat(target)
		if statErr != nil || info.IsDir() {
			writeErr(w, 404, "NOT_FOUND", "file not found")
			return
		}
		if info.Size() > maxRawFileBytes {
			writeErr(w, 413, "FILE_TOO_LARGE", "file exceeds 16 MB raw preview limit")
			return
		}
		data, err = os.ReadFile(target)
		if err != nil {
			writeErr(w, 500, "READ_FAILED", err.Error())
			return
		}
	} else {
		// Only allow safe git refs (HEAD, HEAD~1, INDEX, or hex/branch names without leading '-')
		if strings.HasPrefix(ref, "-") || strings.ContainsAny(ref, " \t\r\n:") {
			writeErr(w, 400, "INVALID_REF", "invalid git ref")
			return
		}
		slashRel := filepath.ToSlash(strings.TrimSpace(rel))
		spec := ref + ":" + slashRel
		if strings.EqualFold(ref, "INDEX") {
			spec = ":0:" + slashRel
		}
		var tooLarge bool
		data, tooLarge, err = runGitRawOutput(r.Context(), absRoot, maxRawFileBytes, "show", spec)
		if err != nil {
			writeErr(w, 404, "NOT_FOUND", "file not found at ref")
			return
		}
		if tooLarge {
			writeErr(w, 413, "FILE_TOO_LARGE", "file exceeds 16 MB raw preview limit")
			return
		}
	}

	ct := mime.TypeByExtension(strings.ToLower(filepath.Ext(rel)))
	if ct == "" {
		ct = http.DetectContentType(data)
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (s *Server) handleWorkspaceReveal(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CWD  string `json:"cwd"`
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return
	}
	_, target, err := resolveSafeWorkspacePath(body.CWD, body.Path)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("explorer.exe", "/select,"+target)
	case "darwin":
		cmd = exec.Command("open", "-R", target)
	default:
		cmd = exec.Command("xdg-open", filepath.Dir(target))
	}
	if err := cmd.Start(); err != nil {
		writeErr(w, 500, "REVEAL_FAILED", err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *Server) handleWorkspaceGitFileDiff(w http.ResponseWriter, r *http.Request) {
	cwd := r.URL.Query().Get("cwd")
	rel := strings.TrimSpace(r.URL.Query().Get("path"))
	staged := r.URL.Query().Get("staged") == "1" || strings.EqualFold(r.URL.Query().Get("staged"), "true")
	untracked := r.URL.Query().Get("untracked") == "1" || strings.EqualFold(r.URL.Query().Get("untracked"), "true")
	committed := r.URL.Query().Get("committed") == "1" || strings.EqualFold(r.URL.Query().Get("committed"), "true")

	if rel == "" {
		writeErr(w, 400, "PATH_REQUIRED", "file path is required")
		return
	}
	absRoot, target, err := resolveSafeWorkspacePath(cwd, rel)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	slashRel := filepath.ToSlash(rel)
	originalRel := r.URL.Query().Get("original_path")
	if originalRel != "" {
		if _, err := workspaceMutationPath(originalRel); err != nil {
			writeErr(w, 400, "INVALID_PATH", err.Error())
			return
		}
		originalRel = filepath.ToSlash(originalRel)
	}
	baseRef, commitRef := r.URL.Query().Get("base_ref"), r.URL.Query().Get("commit")
	var comparison *workspaceGitCompare
	if committed && (baseRef != "" || commitRef != "") {
		result, err := readWorkspaceGitCompare(r.Context(), absRoot, baseRef, commitRef)
		if err != nil {
			writeErr(w, 400, "GIT_COMPARE_FAILED", err.Error())
			return
		}
		comparison = &result
		for _, entry := range result.Files {
			if entry.Path == slashRel && entry.OrigPath != "" {
				originalRel = entry.OrigPath
				break
			}
		}
	}
	if originalRel == "" && !untracked {
		args := []string{"diff", "--name-status", "-z"}
		if staged {
			args = append(args, "--cached")
		}
		if out, _, err := runGitReadOnlyCommand(r.Context(), absRoot, args...); err == nil {
			for _, entry := range parseWorkspaceNameStatus(out) {
				if entry.Path == slashRel && entry.OrigPath != "" {
					originalRel = entry.OrigPath
					break
				}
			}
		}
	}
	if originalRel == "" {
		originalRel = slashRel
	}
	isImg := isImageExt(slashRel)

	var (
		origBytes    []byte
		modBytes     []byte
		origTooLarge bool
		modTooLarge  bool
		origRef      string
		modRef       string
		unifiedDiff  string
		additions    int
		deletions    int
	)

	readDiskBounded := func(p string) ([]byte, bool) {
		info, stErr := os.Stat(p)
		if stErr != nil || info.IsDir() {
			return nil, false
		}
		if info.Size() > maxDiffSideBytes {
			return nil, true
		}
		b, rErr := os.ReadFile(p)
		if rErr != nil {
			return nil, false
		}
		return b, false
	}

	var wg sync.WaitGroup
	if untracked {
		origRef = ""
		modRef = ""
		modBytes, modTooLarge = readDiskBounded(target)
	} else if committed {
		baseRef := "HEAD~1"
		modRef = "HEAD"
		if comparison != nil {
			baseRef = comparison.BaseOID
			modRef = comparison.HeadOID
		} else if mbOut, _, mbErr := runGitReadOnlyCommand(r.Context(), absRoot, "merge-base", "HEAD", "@{u}"); mbErr == nil {
			if mb := strings.TrimSpace(mbOut); mb != "" {
				baseRef = mb
			}
		}
		origRef = baseRef
		wg.Add(3)
		go func() {
			defer wg.Done()
			if baseRef != "" {
				origBytes, origTooLarge, _ = runGitRawOutput(r.Context(), absRoot, maxDiffSideBytes, "show", baseRef+":"+originalRel)
			}
		}()
		go func() {
			defer wg.Done()
			modBytes, modTooLarge, _ = runGitRawOutput(r.Context(), absRoot, maxDiffSideBytes, "show", modRef+":"+slashRel)
		}()
		go func() {
			defer wg.Done()
			args := []string{"diff", "--no-color", "-U3", baseRef, modRef, "--", originalRel, slashRel}
			if baseRef == "" {
				args = []string{"show", "--format=", "--no-color", "-U3", modRef, "--", slashRel}
			}
			out, _, _ := runGitReadOnlyCommand(r.Context(), absRoot, args...)
			unifiedDiff = out
		}()
		wg.Wait()
	} else if staged {
		origRef = "HEAD"
		modRef = "INDEX"
		wg.Add(3)
		go func() {
			defer wg.Done()
			origBytes, origTooLarge, _ = runGitRawOutput(r.Context(), absRoot, maxDiffSideBytes, "show", "HEAD:"+originalRel)
		}()
		go func() {
			defer wg.Done()
			modBytes, modTooLarge, _ = runGitRawOutput(r.Context(), absRoot, maxDiffSideBytes, "show", ":0:"+slashRel)
		}()
		go func() {
			defer wg.Done()
			out, _, _ := runGitReadOnlyCommand(r.Context(), absRoot, "diff", "--cached", "--no-color", "-U3", "--", originalRel, slashRel)
			unifiedDiff = out
		}()
		wg.Wait()
	} else {
		// Unstaged working tree vs index (fallback HEAD)
		origRef = "INDEX"
		modRef = ""
		wg.Add(3)
		go func() {
			defer wg.Done()
			var gErr error
			origBytes, origTooLarge, gErr = runGitRawOutput(r.Context(), absRoot, maxDiffSideBytes, "show", ":0:"+originalRel)
			if gErr != nil {
				origRef = "HEAD"
				origBytes, origTooLarge, _ = runGitRawOutput(r.Context(), absRoot, maxDiffSideBytes, "show", "HEAD:"+originalRel)
			}
		}()
		go func() {
			defer wg.Done()
			modBytes, modTooLarge = readDiskBounded(target)
		}()
		go func() {
			defer wg.Done()
			out, _, _ := runGitReadOnlyCommand(r.Context(), absRoot, "diff", "--no-color", "-U3", "--", slashRel)
			unifiedDiff = out
		}()
		wg.Wait()
	}

	if strings.Contains(unifiedDiff, "Subproject commit ") {
		var original, modified strings.Builder
		for _, line := range strings.Split(unifiedDiff, "\n") {
			if strings.HasPrefix(line, "-Subproject commit ") {
				original.WriteString(line[1:] + "\n")
			}
			if strings.HasPrefix(line, "+Subproject commit ") {
				modified.WriteString(line[1:] + "\n")
			}
		}
		origBytes = []byte(original.String())
		modBytes = []byte(modified.String())
	}
	isBin := isBinaryBytes(origBytes) || isBinaryBytes(modBytes)
	tooLarge := origTooLarge || modTooLarge

	// Compute additions / deletions
	if untracked && !isBin && !tooLarge {
		if len(modBytes) > 0 {
			additions = bytes.Count(modBytes, []byte{'\n'})
			if modBytes[len(modBytes)-1] != '\n' {
				additions++
			}
		}
	} else if unifiedDiff != "" {
		for _, line := range strings.Split(unifiedDiff, "\n") {
			if strings.HasPrefix(line, "+++") || strings.HasPrefix(line, "---") {
				continue
			}
			if strings.HasPrefix(line, "+") {
				additions++
			} else if strings.HasPrefix(line, "-") {
				deletions++
			}
		}
	}

	resp := gitFileDiffResponse{
		Path:         slashRel,
		IsBinary:     isBin,
		IsImage:      isImg,
		TooLarge:     tooLarge,
		OriginalRef:  origRef,
		ModifiedRef:  modRef,
		OriginalPath: originalRel,
		Additions:    additions,
		Deletions:    deletions,
	}
	if !isBin && !tooLarge {
		resp.Original = string(origBytes)
		resp.Modified = string(modBytes)
		resp.UnifiedDiff = unifiedDiff
	} else if !tooLarge {
		// For SVG (text-based image), still send text so user can toggle source/diff if desired
		if strings.EqualFold(filepath.Ext(slashRel), ".svg") {
			resp.Original = string(origBytes)
			resp.Modified = string(modBytes)
			resp.UnifiedDiff = unifiedDiff
		}
	}

	// If untracked and text, also provide a synthetic unified diff for unified-only consumers
	if untracked && !isBin && !tooLarge && resp.UnifiedDiff == "" && len(modBytes) > 0 {
		lines := strings.Split(strings.TrimSuffix(string(modBytes), "\n"), "\n")
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("--- /dev/null\n+++ b/%s\n@@ -0,0 +1,%s @@\n", slashRel, strconv.Itoa(len(lines))))
		for _, l := range lines {
			sb.WriteString("+" + l + "\n")
		}
		resp.UnifiedDiff = sb.String()
	}

	writeJSON(w, 200, resp)
}
