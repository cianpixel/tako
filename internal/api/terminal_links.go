package api

import (
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

type terminalLinkTarget struct {
	Path         string `json:"path"`
	CWD          string `json:"cwd,omitempty"`
	RelativePath string `json:"relative_path,omitempty"`
	AbsolutePath string `json:"absolute_path,omitempty"`
	Directory    bool   `json:"directory,omitempty"`
	Exists       bool   `json:"exists"`
}

func resolveTerminalLink(cwd, input string) terminalLinkTarget {
	result := terminalLinkTarget{Path: input}
	path := strings.TrimSpace(input)
	if len(path) == 0 || len(path) > 4096 || strings.ContainsAny(path, "\x00\r\n") {
		return result
	}
	if strings.HasPrefix(strings.ToLower(path), "file:") {
		u, err := url.Parse(path)
		host, _ := os.Hostname()
		if err != nil || (u.Host != "" && !strings.EqualFold(u.Host, "localhost") && !strings.EqualFold(u.Host, host)) || u.User != nil || u.Opaque != "" || u.Path == "" {
			return result
		}
		path = u.Path
		if runtime.GOOS == "windows" && len(path) > 3 && path[0] == '/' && path[2] == ':' {
			path = path[1:]
		}
	} else if strings.Contains(path, "://") {
		return result
	}
	// Never probe network shares automatically when terminal output is hovered.
	if strings.HasPrefix(path, `\\`) || strings.HasPrefix(path, "//") {
		return result
	}
	if strings.HasPrefix(path, "~/") || strings.HasPrefix(path, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil {
			return result
		}
		path = filepath.Join(home, path[2:])
	}
	path = filepath.FromSlash(path)
	if !filepath.IsAbs(path) {
		path = filepath.Join(cwd, path)
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return result
	}
	if runtime.GOOS == "windows" && (strings.Contains(filepath.Base(abs), ":") || strings.HasPrefix(abs, `\\`)) {
		return result
	}
	info, err := os.Stat(abs)
	if err != nil {
		return result
	}
	result.Exists, result.Directory, result.AbsolutePath = true, info.IsDir(), abs
	if rel, err := filepath.Rel(cwd, abs); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		result.CWD, result.RelativePath = cwd, filepath.ToSlash(rel)
	} else {
		result.CWD, result.RelativePath = filepath.Dir(abs), filepath.Base(abs)
	}
	return result
}

func (s *Server) handleTerminalLinkTargets(w http.ResponseWriter, r *http.Request) {
	info, err := s.Terminals.Get(r.PathValue("id"))
	if err != nil {
		writeErr(w, 404, "NOT_FOUND", "terminal not found")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
	var body struct {
		Paths []string `json:"paths"`
		CWD   string   `json:"cwd"`
	}
	if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Paths) > 64 {
		writeErr(w, 400, "INVALID_PATHS", "at most 64 paths are allowed")
		return
	}
	items := make([]terminalLinkTarget, 0, len(body.Paths))
	cwd := info.CWD
	if body.CWD != "" {
		if target := resolveTerminalLink(cwd, body.CWD); target.Exists && target.Directory {
			cwd = target.AbsolutePath
		}
	}
	for _, path := range body.Paths {
		items = append(items, resolveTerminalLink(cwd, path))
	}
	writeJSON(w, 200, map[string]any{"items": items})
}
