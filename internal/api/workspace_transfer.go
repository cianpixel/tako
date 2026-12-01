package api

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

func (s *Server) handleWorkspaceArchive(w http.ResponseWriter, r *http.Request) {
	base, _, err := resolveSafeWorkspacePath(r.URL.Query().Get("cwd"), "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	name, err := workspaceMutationPath(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	root, err := os.OpenRoot(base)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	defer root.Close()
	if err = checkWorkspaceMutationLinks(root, name); err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	if _, err = root.Lstat(name); err != nil {
		writeErr(w, 404, "NOT_FOUND", err.Error())
		return
	}
	// Build on disk so an unreadable file yields a proper error response, not a corrupt download.
	archive, err := os.CreateTemp("", "tako-download-*.zip")
	if err != nil {
		writeErr(w, 500, "ARCHIVE_FAILED", err.Error())
		return
	}
	defer os.Remove(archive.Name())
	defer archive.Close()
	writer := zip.NewWriter(archive)
	err = fs.WalkDir(root.FS(), filepath.ToSlash(name), func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if err := r.Context().Err(); err != nil {
			return err
		}
		if entry.Name() == ".git" || strings.HasPrefix(entry.Name(), explorerStagingPrefix) {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return nil
		}
		if !info.IsDir() && !info.Mode().IsRegular() {
			return fmt.Errorf("unsupported entry: %s", path)
		}
		header, err := zip.FileInfoHeader(info)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(filepath.Dir(name), filepath.FromSlash(path))
		if err != nil {
			return err
		}
		header.Name = filepath.ToSlash(rel)
		if info.IsDir() {
			header.Name += "/"
		} else {
			header.Method = zip.Deflate
		}
		out, err := writer.CreateHeader(header)
		if err != nil || info.IsDir() {
			return err
		}
		input, err := root.Open(filepath.FromSlash(path))
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(out, contextFileReader{r.Context(), input})
		return errors.Join(copyErr, input.Close())
	})
	err = errors.Join(err, writer.Close())
	if err != nil {
		writeErr(w, 500, "ARCHIVE_FAILED", err.Error())
		return
	}
	info, err := archive.Stat()
	if err != nil {
		writeErr(w, 500, "ARCHIVE_FAILED", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filepath.Base(name) + ".zip"}))
	http.ServeContent(w, r, filepath.Base(name)+".zip", info.ModTime(), archive)
}

func (s *Server) handleWorkspaceImport(w http.ResponseWriter, r *http.Request) {
	// Stream into a private temporary root, then publish the whole import as one undoable copy.
	r.Body = http.MaxBytesReader(w, r.Body, 16<<30)
	reader, err := r.MultipartReader()
	if err != nil {
		writeErr(w, 400, "INVALID_UPLOAD", err.Error())
		return
	}
	part, err := reader.NextPart()
	if err != nil || part.FormName() != "manifest" {
		writeErr(w, 400, "INVALID_UPLOAD", "upload manifest must be first")
		return
	}
	var manifest struct {
		CWD         string   `json:"cwd"`
		Path        string   `json:"path"`
		Files       []string `json:"files"`
		Directories []string `json:"directories"`
	}
	err = json.NewDecoder(io.LimitReader(part, 2<<20)).Decode(&manifest)
	part.Close()
	if err != nil {
		writeErr(w, 400, "INVALID_UPLOAD", err.Error())
		return
	}
	if len(manifest.Files)+len(manifest.Directories) > 10000 || len(manifest.Files)+len(manifest.Directories) == 0 {
		writeErr(w, 400, "INVALID_UPLOAD", "select between 1 and 10000 entries")
		return
	}
	base, _, err := resolveSafeWorkspacePath(manifest.CWD, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	if manifest.Path != "" {
		if _, err = workspaceMutationPath(manifest.Path); err != nil {
			writeErr(w, 400, "INVALID_PATH", err.Error())
			return
		}
	}
	temp, err := os.MkdirTemp("", "tako-import-*")
	if err != nil {
		writeErr(w, 500, "IMPORT_FAILED", err.Error())
		return
	}
	defer os.RemoveAll(temp)
	stage, err := os.OpenRoot(temp)
	if err != nil {
		writeErr(w, 500, "IMPORT_FAILED", err.Error())
		return
	}
	defer stage.Close()
	top := make(map[string]bool)
	seen := make(map[string]bool)
	validate := func(path string) (string, error) {
		name, err := workspaceMutationPath(path)
		if err != nil {
			return "", err
		}
		key := name
		if runtime.GOOS == "windows" {
			key = strings.ToLower(key)
		}
		if seen[key] {
			return "", fmt.Errorf("duplicate import path: %s", path)
		}
		seen[key] = true
		first := strings.Split(filepath.ToSlash(name), "/")[0]
		top[first] = true
		return name, nil
	}
	for _, directory := range manifest.Directories {
		name, e := validate(directory)
		if e == nil {
			e = stage.MkdirAll(name, 0755)
		}
		if e != nil {
			writeErr(w, 400, "INVALID_UPLOAD", e.Error())
			return
		}
	}
	for _, path := range manifest.Files {
		name, e := validate(path)
		if e != nil {
			writeErr(w, 400, "INVALID_UPLOAD", e.Error())
			return
		}
		part, e := reader.NextPart()
		if e != nil || part.FormName() != "file" {
			writeErr(w, 400, "INVALID_UPLOAD", "missing file content")
			return
		}
		if e = stage.MkdirAll(filepath.Dir(name), 0755); e != nil {
			part.Close()
			writeErr(w, 400, "INVALID_UPLOAD", e.Error())
			return
		}
		out, e := stage.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
		if e != nil {
			part.Close()
			writeErr(w, 400, "INVALID_UPLOAD", e.Error())
			return
		}
		_, copyErr := io.Copy(out, contextFileReader{r.Context(), part})
		e = errors.Join(copyErr, out.Close(), part.Close())
		if e != nil {
			writeErr(w, 400, "IMPORT_FAILED", e.Error())
			return
		}
	}
	if extra, e := reader.NextPart(); e != io.EOF {
		if extra != nil {
			extra.Close()
		}
		writeErr(w, 400, "INVALID_UPLOAD", "unexpected extra upload data")
		return
	}
	paths := make([]string, 0, len(top))
	for name := range top {
		paths = append(paths, name)
	}
	root, err := os.OpenRoot(base)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	defer root.Close()
	result, err := s.workspaceFileOperations().apply(r.Context(), root, workspaceFileOperation{Action: "copy", Paths: paths, SourceCWD: temp, Target: manifest.Path})
	if err != nil {
		writeErr(w, 409, "IMPORT_FAILED", err.Error())
		return
	}
	s.publishWorkspaceMutation(base, result)
	writeJSON(w, 200, result)
}

func (s *Server) requireLocalDesktop(w http.ResponseWriter, r *http.Request) bool {
	if s.Auth == nil || !s.Auth.AuthenticateLocalRequest(r) {
		writeErr(w, 403, "LOCAL_SESSION_REQUIRED", "this action requires a local desktop session")
		return false
	}
	return true
}

func (s *Server) handleWorkspaceDesktopAction(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalDesktop(w, r) {
		return
	}
	var body struct {
		CWD    string   `json:"cwd"`
		Paths  []string `json:"paths"`
		Action string   `json:"action"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return
	}
	base, _, err := resolveSafeWorkspacePath(body.CWD, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	root, err := os.OpenRoot(base)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	defer root.Close()
	paths, err := compactWorkspacePaths(body.Paths)
	if err != nil || len(paths) == 0 {
		writeErr(w, 400, "INVALID_PATH", "select one or more entries")
		return
	}
	absolute := make([]string, 0, len(paths))
	for _, name := range paths {
		if err := checkWorkspaceMutationLinks(root, name); err != nil {
			writeErr(w, 400, "INVALID_PATH", err.Error())
			return
		}
		if _, err := root.Lstat(name); err != nil {
			writeErr(w, 404, "NOT_FOUND", err.Error())
			return
		}
		absolute = append(absolute, filepath.Join(base, name))
	}
	switch body.Action {
	case "copy", "cut":
		err = writeWorkspaceClipboard(absolute, body.Action == "cut")
	case "open", "open-with":
		if len(absolute) != 1 {
			err = errors.New("open one entry at a time")
		} else {
			err = openWorkspaceExternal(absolute[0], body.Action == "open-with")
		}
	default:
		err = errors.New("unsupported desktop action")
	}
	if err != nil {
		writeErr(w, 400, "DESKTOP_ACTION_FAILED", err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (s *Server) handleWorkspacePaste(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalDesktop(w, r) {
		return
	}
	var body struct {
		CWD  string `json:"cwd"`
		Path string `json:"path"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return
	}
	paths, cut, err := readWorkspaceClipboard()
	if err != nil || len(paths) == 0 {
		writeErr(w, 400, "CLIPBOARD_EMPTY", "the clipboard has no files")
		return
	}
	base, _, err := resolveSafeWorkspacePath(body.CWD, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	if cut {
		relative := make([]string, 0, len(paths))
		for _, name := range paths {
			rel, err := filepath.Rel(base, name)
			if err != nil || !filepath.IsLocal(rel) {
				writeErr(w, 400, "CLIPBOARD_CUT", "move cut files between workspaces in the system file manager; copied files can be imported here")
				return
			}
			relative = append(relative, rel)
		}
		root, err := os.OpenRoot(base)
		if err != nil {
			writeErr(w, 400, "INVALID_PATH", err.Error())
			return
		}
		defer root.Close()
		result, err := s.workspaceFileOperations().apply(r.Context(), root, workspaceFileOperation{Action: "move", Paths: relative, Target: body.Path})
		if err != nil {
			writeErr(w, 409, "PASTE_FAILED", err.Error())
			return
		}
		s.publishWorkspaceMutation(base, result)
		writeJSON(w, 200, result)
		return
	}
	common := filepath.Dir(paths[0])
	for _, name := range paths[1:] {
		for {
			rel, e := filepath.Rel(common, name)
			if e == nil && filepath.IsLocal(rel) {
				break
			}
			next := filepath.Dir(common)
			if next == common {
				writeErr(w, 400, "CLIPBOARD_VOLUMES", "copy files from one volume at a time")
				return
			}
			common = next
		}
	}
	relative := make([]string, 0, len(paths))
	for _, name := range paths {
		rel, e := filepath.Rel(common, name)
		if e != nil {
			writeErr(w, 400, "INVALID_PATH", e.Error())
			return
		}
		relative = append(relative, rel)
	}
	root, err := os.OpenRoot(base)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	defer root.Close()
	result, err := s.workspaceFileOperations().apply(context.WithoutCancel(r.Context()), root, workspaceFileOperation{Action: "copy", Paths: relative, SourceCWD: common, Target: body.Path})
	if err != nil {
		writeErr(w, 409, "PASTE_FAILED", err.Error())
		return
	}
	s.publishWorkspaceMutation(base, result)
	writeJSON(w, 200, result)
}
