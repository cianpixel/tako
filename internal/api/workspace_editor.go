package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/cianpixel/tako/internal/config"
)

const (
	maxEditorWriteBytes = 8 * 1024 * 1024
	maxGitRawFileBytes  = 32 * 1024 * 1024
	maxDiffSideBytes    = 4 * 1024 * 1024
)

type gitFileDiffResponse struct {
	Path         string  `json:"path"`
	Original     string  `json:"original"`
	Modified     string  `json:"modified"`
	IsBinary     bool    `json:"is_binary"`
	IsImage      bool    `json:"is_image"`
	TooLarge     bool    `json:"too_large"`
	OriginalRef  *string `json:"original_ref,omitempty"`
	ModifiedRef  *string `json:"modified_ref,omitempty"`
	OriginalPath string  `json:"original_path,omitempty"`
	Additions    int     `json:"additions"`
	Deletions    int     `json:"deletions"`
	UnifiedDiff  string  `json:"unified_diff"`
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
	// Decode from the actual input so a rune starting before the sample limit
	// can finish beyond it. Slicing at 8192 bytes can split valid UTF-8 text.
	for offset := 0; offset < len(data) && offset < 8192; {
		r, size := utf8.DecodeRune(data[offset:])
		if r == 0 || (r == utf8.RuneError && size == 1) {
			return true
		}
		offset += size
	}
	return false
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

func resolveWorkspaceMimeType(filePath string, sample []byte) string {
	switch strings.ToLower(filepath.Ext(filePath)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".svg":
		return "image/svg+xml"
	case ".ico":
		return "image/x-icon"
	case ".bmp":
		return "image/bmp"
	case ".avif":
		return "image/avif"
	case ".pdf":
		return "application/pdf"
	case ".mp4", ".m4v":
		return "video/mp4"
	case ".mov":
		return "video/quicktime"
	case ".webm":
		return "video/webm"
	case ".ogv":
		return "video/ogg"
	case ".mp3":
		return "audio/mpeg"
	case ".wav":
		return "audio/wav"
	case ".m4a":
		return "audio/mp4"
	case ".aac":
		return "audio/aac"
	case ".ogg", ".oga":
		return "audio/ogg"
	case ".flac":
		return "audio/flac"
	case ".opus":
		return "audio/opus"
	}
	if ct := mime.TypeByExtension(strings.ToLower(filepath.Ext(filePath))); ct != "" {
		return ct
	}
	if len(sample) > 0 {
		return http.DetectContentType(sample)
	}
	return "application/octet-stream"
}

func (s *Server) handleWorkspaceWriteFile(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CWD             string `json:"cwd"`
		Path            string `json:"path"`
		Content         string `json:"content"`
		ExpectedMtimeMs *int64 `json:"expected_mtime_ms,omitempty"`
		Force           bool   `json:"force,omitempty"`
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
		if !body.Force && body.ExpectedMtimeMs != nil && info.ModTime().UnixMilli() != *body.ExpectedMtimeMs {
			writeErr(w, http.StatusConflict, "DISK_CONFLICT", "file was modified on disk since it was loaded")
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
	invalidateSettledDiffCache()
	var mtimeMs int64
	if st, statErr := os.Stat(target); statErr == nil {
		mtimeMs = st.ModTime().UnixMilli()
	}
	writeJSON(w, 200, map[string]any{
		"path":     filepath.ToSlash(strings.TrimSpace(body.Path)),
		"size":     len(body.Content),
		"mtime_ms": mtimeMs,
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
	if ref == "" {
		f, openErr := os.Open(target)
		if openErr != nil {
			if errors.Is(openErr, os.ErrNotExist) {
				writeErr(w, 404, "NOT_FOUND", "file not found")
				return
			}
			writeErr(w, 500, "READ_FAILED", openErr.Error())
			return
		}
		defer f.Close()

		info, statErr := f.Stat()
		if statErr != nil || info.IsDir() {
			writeErr(w, 404, "NOT_FOUND", "file not found")
			return
		}

		var sample [512]byte
		n, _ := f.Read(sample[:])
		_, _ = f.Seek(0, io.SeekStart)

		ct := resolveWorkspaceMimeType(target, sample[:n])
		w.Header().Set("Content-Type", ct)
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if strings.EqualFold(filepath.Ext(target), ".pdf") {
			w.Header().Set("Content-Disposition", "inline")
		}
		http.ServeContent(w, r, filepath.Base(target), info.ModTime(), f)
		return
	}

	// Only allow safe git refs (HEAD, HEAD~1, INDEX, or hex/branch names without leading '-')
	if strings.HasPrefix(ref, "-") || strings.ContainsAny(ref, " \t\r\n:") {
		writeErr(w, 400, "INVALID_REF", "invalid git ref")
		return
	}
	slashRel := filepath.ToSlash(strings.TrimSpace(rel))
	data, tooLarge, err := readGitBlobFast(r.Context(), absRoot, ref, slashRel, maxGitRawFileBytes)
	if err != nil {
		writeErr(w, 404, "NOT_FOUND", "file not found at ref")
		return
	}
	if tooLarge {
		writeErr(w, 413, "FILE_TOO_LARGE", "file exceeds 32 MB git preview limit")
		return
	}

	ct := resolveWorkspaceMimeType(rel, data)
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if strings.EqualFold(filepath.Ext(rel), ".pdf") {
		w.Header().Set("Content-Disposition", "inline")
	}
	http.ServeContent(w, r, filepath.Base(rel), time.Time{}, bytes.NewReader(data))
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
	if err := revealWorkspaceEntry(target); err != nil {
		writeErr(w, 500, "REVEAL_FAILED", err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

// RevealWorkspaceFile shares validated local reveal between the HTTP and native desktop bridges.
func RevealWorkspaceFile(cwd, path string) error {
	_, target, err := resolveSafeWorkspacePath(cwd, path)
	if err != nil {
		return err
	}
	return revealWorkspaceEntry(target)
}

func (s *Server) handleWorkspaceGitFileDiff(w http.ResponseWriter, r *http.Request) {
	cwd := r.URL.Query().Get("cwd")
	rel := strings.TrimSpace(r.URL.Query().Get("path"))
	staged := r.URL.Query().Get("staged") == "1" || strings.EqualFold(r.URL.Query().Get("staged"), "true")
	untracked := r.URL.Query().Get("untracked") == "1" || strings.EqualFold(r.URL.Query().Get("untracked"), "true")
	committed := r.URL.Query().Get("committed") == "1" || strings.EqualFold(r.URL.Query().Get("committed"), "true")
	omitPatch := r.URL.Query().Get("omit_patch") == "1" || strings.EqualFold(r.URL.Query().Get("omit_patch"), "true")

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
	explicitOriginal := strings.TrimSpace(r.URL.Query().Get("original_path"))
	originalRel := explicitOriginal
	if originalRel != "" {
		if _, err := workspaceMutationPath(originalRel); err != nil {
			writeErr(w, 400, "INVALID_PATH", err.Error())
			return
		}
		originalRel = filepath.ToSlash(originalRel)
	} else {
		originalRel = slashRel
	}

	baseRef := strings.TrimSpace(r.URL.Query().Get("base_ref"))
	commitRef := strings.TrimSpace(r.URL.Query().Get("commit"))
	baseOIDHint := strings.TrimSpace(r.URL.Query().Get("base_oid"))
	headOIDHint := strings.TrimSpace(r.URL.Query().Get("head_oid"))

	var committedBaseOID, committedHeadOID string
	if committed {
		committedBaseOID, committedHeadOID, err = resolveCommittedDiffEndpoints(
			r.Context(),
			absRoot,
			baseOIDHint,
			headOIDHint,
			baseRef,
			commitRef,
		)
		if err != nil {
			writeErr(w, 400, "GIT_COMPARE_FAILED", err.Error())
			return
		}
	}

	dedupeKey := fmt.Sprintf(
		"%s|%s|%s|s=%v|u=%v|c=%v|b=%s|h=%s|p=%v",
		filesystemKey(absRoot),
		slashRel,
		originalRel,
		staged,
		untracked,
		committed,
		committedBaseOID,
		committedHeadOID,
		omitPatch,
	)

	resp, diffErr := runCoalescedFileDiff(dedupeKey, func() (gitFileDiffResponse, error) {
		readGen := globalSettledDiffCache.BeginRead()
		stamp := computeWorkspaceDiffStamp(
			absRoot,
			target,
			staged,
			untracked,
			committed,
			committedBaseOID,
			committedHeadOID,
			omitPatch,
		)
		if cached, ok := globalSettledDiffCache.Get(dedupeKey, stamp); ok {
			return cached, nil
		}

		isImg := isImageExt(slashRel)
		targetInfo, targetStatErr := os.Stat(target)
		isSubmoduleDir := targetStatErr == nil && targetInfo.IsDir()
		needPatch := !omitPatch || isSubmoduleDir

		var (
			origBytes    []byte
			modBytes     []byte
			origTooLarge bool
			modTooLarge  bool
			origRef      string
			modRef       string
			origExists   bool
			modExists    bool
			unifiedDiff  string
			additions    int
			deletions    int
		)

		readDiskBounded := func(p string) ([]byte, bool, bool) {
			if targetStatErr != nil || isSubmoduleDir {
				return nil, false, false
			}
			if targetInfo.Size() > maxDiffSideBytes {
				return nil, true, true
			}
			b, rErr := os.ReadFile(p)
			if rErr != nil {
				return nil, false, false
			}
			return b, false, true
		}

		resolvedOrigRel := originalRel
		var wg sync.WaitGroup
		if untracked {
			origRef = ""
			modRef = ""
			modBytes, modTooLarge, modExists = readDiskBounded(target)
		} else if committed {
			origRef = committedBaseOID
			modRef = committedHeadOID
			wg.Add(2)
			go func() {
				defer wg.Done()
				if committedBaseOID != "" {
					var err error
					origBytes, origTooLarge, err = readGitBlobFast(r.Context(), absRoot, committedBaseOID, resolvedOrigRel, maxDiffSideBytes)
					origExists = err == nil
				}
			}()
			go func() {
				defer wg.Done()
				if committedHeadOID != "" {
					var err error
					modBytes, modTooLarge, err = readGitBlobFast(r.Context(), absRoot, committedHeadOID, slashRel, maxDiffSideBytes)
					modExists = err == nil
				}
			}()
			if needPatch {
				wg.Add(1)
				go func() {
					defer wg.Done()
					args := []string{"diff", "--no-color", "-U3", committedBaseOID, committedHeadOID, "--", resolvedOrigRel, slashRel}
					if committedBaseOID == "" {
						args = []string{"show", "--format=", "--no-color", "-U3", committedHeadOID, "--", slashRel}
					}
					out, _, _ := runGitReadOnlyCommand(r.Context(), absRoot, args...)
					unifiedDiff = out
				}()
			}
			wg.Wait()
		} else if staged {
			origRef = "HEAD"
			modRef = "INDEX"
			var origErr error
			wg.Add(2)
			go func() {
				defer wg.Done()
				origBytes, origTooLarge, origErr = readGitBlobFast(r.Context(), absRoot, "HEAD", resolvedOrigRel, maxDiffSideBytes)
				origExists = origErr == nil
			}()
			go func() {
				defer wg.Done()
				var err error
				modBytes, modTooLarge, err = readGitBlobFast(r.Context(), absRoot, ":0", slashRel, maxDiffSideBytes)
				modExists = err == nil
			}()
			if needPatch {
				wg.Add(1)
				go func() {
					defer wg.Done()
					out, _, _ := runGitReadOnlyCommand(r.Context(), absRoot, "diff", "--cached", "--no-color", "-U3", "--", resolvedOrigRel, slashRel)
					unifiedDiff = out
				}()
			}
			wg.Wait()

			// Lazy rename fallback ONLY when caller omitted original_path AND blob was missing in HEAD
			if errors.Is(origErr, os.ErrNotExist) && explicitOriginal == "" {
				if out, _, nsErr := runGitReadOnlyCommand(r.Context(), absRoot, "diff", "--cached", "--name-status", "-z"); nsErr == nil {
					for _, entry := range parseWorkspaceNameStatus(out) {
						if entry.Path == slashRel && entry.OrigPath != "" {
							resolvedOrigRel = entry.OrigPath
							origBytes, origTooLarge, origErr = readGitBlobFast(r.Context(), absRoot, "HEAD", resolvedOrigRel, maxDiffSideBytes)
							origExists = origErr == nil
							if needPatch {
								pOut, _, _ := runGitReadOnlyCommand(r.Context(), absRoot, "diff", "--cached", "--no-color", "-U3", "--", resolvedOrigRel, slashRel)
								unifiedDiff = pOut
							}
							break
						}
					}
				}
			}
		} else {
			// Unstaged working tree vs index (fallback HEAD)
			origRef = "INDEX"
			modRef = ""
			wg.Add(2)
			go func() {
				defer wg.Done()
				var gErr error
				origBytes, origTooLarge, gErr = readGitBlobFast(r.Context(), absRoot, ":0", resolvedOrigRel, maxDiffSideBytes)
				if gErr != nil {
					origRef = "HEAD"
					origBytes, origTooLarge, gErr = readGitBlobFast(r.Context(), absRoot, "HEAD", resolvedOrigRel, maxDiffSideBytes)
				}
				origExists = gErr == nil
			}()
			go func() {
				defer wg.Done()
				modBytes, modTooLarge, modExists = readDiskBounded(target)
			}()
			if needPatch {
				wg.Add(1)
				go func() {
					defer wg.Done()
					out, _, _ := runGitReadOnlyCommand(r.Context(), absRoot, "diff", "--no-color", "-U3", "--", slashRel)
					unifiedDiff = out
				}()
			}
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
		// Image bytes may be omitted above the diff text limit, but still need a raw preview.
		isBin := isBinaryBytes(origBytes) || isBinaryBytes(modBytes) || (isImg && !strings.EqualFold(filepath.Ext(slashRel), ".svg"))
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
		} else if !isBin && !tooLarge {
			additions, deletions = countLineDiffFast(origBytes, modBytes)
		}

		built := gitFileDiffResponse{
			Path:         slashRel,
			IsBinary:     isBin,
			IsImage:      isImg,
			TooLarge:     tooLarge,
			OriginalPath: resolvedOrigRel,
			Additions:    additions,
			Deletions:    deletions,
		}
		// An empty ref means the working tree; nil means that side does not exist.
		if origExists {
			built.OriginalRef = &origRef
		}
		if modExists {
			built.ModifiedRef = &modRef
		}
		if !isBin && !tooLarge {
			built.Original = string(origBytes)
			built.Modified = string(modBytes)
			built.UnifiedDiff = unifiedDiff
		} else if !tooLarge {
			if strings.EqualFold(filepath.Ext(slashRel), ".svg") {
				built.Original = string(origBytes)
				built.Modified = string(modBytes)
				built.UnifiedDiff = unifiedDiff
			}
		}

		// If untracked and text and unified patch was requested, provide synthetic unified diff
		if needPatch && untracked && !isBin && !tooLarge && built.UnifiedDiff == "" && len(modBytes) > 0 {
			lines := strings.Split(strings.TrimSuffix(string(modBytes), "\n"), "\n")
			var sb strings.Builder
			sb.WriteString(fmt.Sprintf("--- /dev/null\n+++ b/%s\n@@ -0,0 +1,%s @@\n", slashRel, strconv.Itoa(len(lines))))
			for _, l := range lines {
				sb.WriteString("+" + l + "\n")
			}
			built.UnifiedDiff = sb.String()
		}

		globalSettledDiffCache.Put(dedupeKey, stamp, built, readGen)
		return built, nil
	})
	if diffErr != nil {
		writeErr(w, 500, "DIFF_FAILED", diffErr.Error())
		return
	}
	writeJSON(w, 200, resp)
}
