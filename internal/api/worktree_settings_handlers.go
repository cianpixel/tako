package api

import (
	"encoding/json"
	"io"
	"net/http"

	"github.com/cianpixel/tako/internal/projects"
)

func (s *Server) handleGetWorktreeSettings(w http.ResponseWriter, r *http.Request) {
	settings, err := s.Projects.WorktreeSettings()
	if err != nil {
		writeErr(w, 500, "WORKTREE_SETTINGS_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, settings)
}

func (s *Server) handlePutWorktreeSettings(w http.ResponseWriter, r *http.Request) {
	settings := projects.DefaultWorktreeSettings()
	dec := json.NewDecoder(io.LimitReader(r.Body, 64*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&settings); err != nil {
		writeErr(w, 400, "INVALID_JSON", err.Error())
		return
	}
	if err := s.Projects.SaveWorktreeSettings(settings); err != nil {
		writeErr(w, 400, "INVALID_WORKTREE_SETTINGS", err.Error())
		return
	}
	s.Events.Publish("settings.updated", map[string]string{"key": "worktree_settings"})
	writeJSON(w, http.StatusOK, settings)
}

func (s *Server) handleGetWorktreeOptions(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	prj, err := s.Projects.Get(id)
	if err != nil {
		writeErr(w, 404, "NOT_FOUND", err.Error())
		return
	}
	override, err := s.Projects.WorktreeOverride(id)
	if err != nil {
		writeErr(w, 500, "WORKTREE_SETTINGS_FAILED", err.Error())
		return
	}
	root, err := s.Projects.WorktreeRoot(r.Context(), prj)
	if err != nil {
		writeErr(w, 400, "WORKTREE_PATH_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"override": override, "workspace_root": root})
}

func (s *Server) handlePutWorktreeOptions(w http.ResponseWriter, r *http.Request) {
	var override projects.WorktreePathOverride
	dec := json.NewDecoder(io.LimitReader(r.Body, 64*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&override); err != nil {
		writeErr(w, 400, "INVALID_JSON", err.Error())
		return
	}
	if err := s.Projects.SaveWorktreeOverride(r.Context(), r.PathValue("id"), override); err != nil {
		writeErr(w, 400, "INVALID_WORKTREE_SETTINGS", err.Error())
		return
	}
	s.Events.Publish("settings.updated", map[string]string{"key": "worktree_paths." + r.PathValue("id")})
	s.handleGetWorktreeOptions(w, r)
}
