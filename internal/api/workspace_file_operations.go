package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

type workspaceFileOperation struct {
	CWD       string   `json:"cwd"`
	Action    string   `json:"action"`
	Path      string   `json:"path"`
	Target    string   `json:"target,omitempty"`
	Paths     []string `json:"paths,omitempty"`
	SourceCWD string   `json:"source_cwd,omitempty"`
	Permanent bool     `json:"permanent,omitempty"`
}

func workspaceMutationPath(name string) (string, error) {
	name = strings.ReplaceAll(name, "\\", "/")
	if name == "." || !fs.ValidPath(name) || !filepath.IsLocal(filepath.FromSlash(name)) {
		return "", errors.New("a relative path inside the workspace is required")
	}
	for _, part := range strings.Split(name, "/") {
		if strings.EqualFold(strings.TrimRight(part, " ."), ".git") || strings.HasPrefix(part, explorerStagingPrefix) || strings.ContainsAny(part, ":\x00") {
			return "", errors.New("Git metadata and device paths cannot be modified")
		}
	}
	return filepath.FromSlash(name), nil
}

func checkWorkspaceMutationLinks(root *os.Root, name string) error {
	parts := strings.Split(filepath.ToSlash(name), "/")
	for i := range parts {
		info, err := root.Lstat(filepath.FromSlash(strings.Join(parts[:i+1], "/")))
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return errors.New("file operations through symbolic links are not supported")
		}
	}
	return nil
}

func applyWorkspaceFileOperation(root *os.Root, op workspaceFileOperation) error {
	source, err := workspaceMutationPath(op.Path)
	if err != nil {
		return err
	}
	if err := checkWorkspaceMutationLinks(root, source); err != nil {
		return err
	}
	switch op.Action {
	case "create_file":
		file, err := root.OpenFile(source, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if err != nil {
			return err
		}
		return file.Close()
	case "create_folder":
		return root.Mkdir(source, 0o755)
	case "delete":
		if _, err := root.Lstat(source); err != nil {
			return err
		}
		return root.RemoveAll(source)
	case "rename", "duplicate":
		target, err := workspaceMutationPath(op.Target)
		if err != nil {
			return err
		}
		if err := checkWorkspaceMutationLinks(root, target); err != nil {
			return err
		}
		if _, err := root.Lstat(target); err == nil {
			return fs.ErrExist
		} else if !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if op.Action == "rename" {
			return renameWorkspaceEntry(root, source, target)
		}
		file, err := root.Open(source)
		if err != nil {
			return err
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return errors.New("only regular files can be duplicated")
		}
		copy, err := root.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, info.Mode().Perm())
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(copy, file)
		closeErr := copy.Close()
		if err := errors.Join(copyErr, closeErr); err != nil {
			_ = root.Remove(target)
			return err
		}
		return nil
	default:
		return fmt.Errorf("unsupported file operation: %s", op.Action)
	}
}

func (s *Server) handleWorkspaceFileOperation(w http.ResponseWriter, r *http.Request) {
	var op workspaceFileOperation
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&op); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return
	}
	absRoot, _, err := resolveSafeWorkspacePath(op.CWD, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	root, err := os.OpenRoot(absRoot)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	defer root.Close()
	result, err := s.workspaceFileOperations().apply(r.Context(), root, op)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, fs.ErrExist) {
			status = http.StatusConflict
		}
		writeErr(w, status, "FILE_OPERATION_FAILED", err.Error())
		return
	}
	s.publishWorkspaceMutation(absRoot, result)
	writeJSON(w, 200, result)
}
