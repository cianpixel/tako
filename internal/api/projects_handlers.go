package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/projects"
)

func (s *Server) handleListProjects(w http.ResponseWriter, r *http.Request) {
	items, err := s.Projects.List()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "DB_ERROR", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleCreateProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path                  string  `json:"path"`
		Name                  string  `json:"name"`
		DefaultCodexAccountID *string `json:"default_codex_account_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	prj, err := s.Projects.EnsureByPath(r.Context(), body.Path, body.Name, body.DefaultCodexAccountID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "PROJECT_CREATE_FAILED", err.Error())
		return
	}
	s.Events.Publish("project.updated", prj)
	writeJSON(w, http.StatusCreated, prj)
}

func (s *Server) handleProjectDefaults(w http.ResponseWriter, r *http.Request) {
	home, _ := os.UserHomeDir()
	defaultCreateParent := ""
	defaultCloneDest := ""
	if home != "" {
		defaultCreateParent = filepath.Join(home, "tako", "projects")
		defaultCloneDest = filepath.Join(home, "Desktop")
		if info, err := os.Stat(defaultCloneDest); err != nil || !info.IsDir() {
			defaultCloneDest = defaultCreateParent
		}
	}
	if items, err := s.Projects.List(); err == nil && len(items) > 0 && items[0].DisplayPath != "" {
		if parent := filepath.Dir(items[0].DisplayPath); parent != "" && parent != "." {
			defaultCloneDest = parent
		}
	}
	gitAvailable := config.HideWindow(exec.CommandContext(r.Context(), "git", "--version")).Run() == nil
	writeJSON(w, http.StatusOK, map[string]any{
		"home_path":             home,
		"default_create_parent": defaultCreateParent,
		"default_clone_dest":    defaultCloneDest,
		"git_available":         gitAvailable,
	})
}

func (s *Server) handleInspectProjectFolder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	res, err := s.Projects.InspectFolder(r.Context(), body.Path)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "INSPECT_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleResolveDroppedFolder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path       string   `json:"path"`
		Name       string   `json:"name"`
		ChildNames []string `json:"child_names"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	res, err := s.Projects.ResolveDroppedFolder(r.Context(), body.Path, body.Name, body.ChildNames)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "RESOLVE_DROP_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleCheckCloneTarget(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL         string `json:"url"`
		Destination string `json:"destination"`
		FolderName  string `json:"folder_name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	res, err := s.Projects.CheckCloneTarget(body.URL, body.Destination, body.FolderName)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "CHECK_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleCloneProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL         string `json:"url"`
		Destination string `json:"destination"`
		FolderName  string `json:"folder_name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	prj, err := s.Projects.CloneFromURL(r.Context(), body.URL, body.Destination, body.FolderName)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "CLONE_FAILED", err.Error())
		return
	}
	s.Events.Publish("project.updated", prj)
	writeJSON(w, http.StatusCreated, prj)
}

func (s *Server) handleCreateNewProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ParentPath string `json:"parent_path"`
		Name       string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	prj, err := s.Projects.CreateNewRepo(r.Context(), body.ParentPath, body.Name)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "CREATE_NEW_FAILED", err.Error())
		return
	}
	s.Events.Publish("project.updated", prj)
	writeJSON(w, http.StatusCreated, prj)
}

func (s *Server) handleUpdateProject(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var raw map[string]json.RawMessage
	if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	var name *string
	var defaultAccID *string
	var clearDefaultAcc bool
	var defaultShell *string
	var remoteAllowed *bool

	if v, ok := raw["name"]; ok {
		var sVal string
		if json.Unmarshal(v, &sVal) == nil {
			name = &sVal
		}
	}
	if v, ok := raw["default_codex_account_id"]; ok {
		if string(v) == "null" || string(v) == `""` {
			clearDefaultAcc = true
		} else {
			var sVal string
			if json.Unmarshal(v, &sVal) == nil {
				defaultAccID = &sVal
			}
		}
	}
	if v, ok := raw["default_shell"]; ok {
		var sVal string
		if json.Unmarshal(v, &sVal) == nil {
			defaultShell = &sVal
		}
	}
	if v, ok := raw["remote_allowed"]; ok {
		var bVal bool
		if json.Unmarshal(v, &bVal) == nil {
			remoteAllowed = &bVal
		}
	}

	prj, err := s.Projects.Update(id, name, defaultAccID, clearDefaultAcc, defaultShell, remoteAllowed)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	s.Events.Publish("project.updated", prj)
	writeJSON(w, http.StatusOK, prj)
}

func (s *Server) handleDeleteProject(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.Projects.Delete(id); err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", "Project not found")
		return
	}
	s.Events.Publish("project.updated", map[string]string{"id": id, "deleted": "true"})
	writeJSON(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleListWorktrees(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	items, err := s.Projects.ListWorktrees(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleListBranches(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	cat, err := s.Projects.ListBranchCatalog(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, cat)
}

func (s *Server) handlePrepareWorktree(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, err := s.Projects.Get(id); err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	var body struct {
		BaseBranch string `json:"base_branch"`
	}
	if r.Body != nil {
		if err := json.NewDecoder(io.LimitReader(r.Body, 8192)).Decode(&body); err != nil && err != io.EOF {
			writeErr(w, 400, "INVALID_JSON", err.Error())
			return
		}
	}
	s.Projects.EnsureWorktreePreparedAsync(id, body.BaseBranch)
	writeJSON(w, http.StatusAccepted, map[string]string{"status": "warming"})
}

func (s *Server) handleCreateWorktree(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Branch     string `json:"branch"`
		BaseBranch string `json:"base_branch"`
		Path       string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	wt, err := s.Projects.CreateWorktree(r.Context(), id, body.Branch, body.BaseBranch, body.Path)
	if err != nil {
		if errors.Is(err, projects.ErrNotGitRepo) {
			writeErr(w, http.StatusBadRequest, "NOT_GIT_REPO", err.Error())
			return
		}
		writeErr(w, http.StatusBadRequest, "WORKTREE_CREATE_FAILED", err.Error())
		return
	}
	s.Events.Publish("project.updated", map[string]string{"id": id, "worktree": wt.Path})
	writeJSON(w, http.StatusCreated, wt)
}

func (s *Server) handleCheckWorktreeRemoval(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path  string `json:"path"`
		Force bool   `json:"force"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Path == "" {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "path is required")
		return
	}
	err := s.Projects.CheckWorktreeRemoval(r.Context(), r.PathValue("id"), body.Path, body.Force)
	if errors.Is(err, projects.ErrWorktreeDirty) || errors.Is(err, projects.ErrWorktreeLocked) || errors.Is(err, projects.ErrWorktreeSubmodule) {
		writeJSON(w, http.StatusOK, map[string]any{"requires_force": true, "reason": err.Error()})
		return
	}
	if err != nil {
		writeErr(w, http.StatusBadRequest, "WORKTREE_CHECK_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"requires_force": false})
}

func (s *Server) handleDeleteWorktree(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Path  string `json:"path"`
		Force bool   `json:"force"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Path == "" {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "path is required")
		return
	}
	res, err := s.Projects.RemoveWorktreeWithResult(r.Context(), id, body.Path, body.Force)
	if err != nil {
		if errors.Is(err, projects.ErrWorktreeDirty) {
			writeErr(w, http.StatusConflict, "WORKTREE_DIRTY", err.Error())
			return
		}
		if errors.Is(err, projects.ErrWorktreeLocked) {
			writeErr(w, http.StatusConflict, "WORKTREE_LOCKED", err.Error())
			return
		}
		if errors.Is(err, projects.ErrWorktreeSubmodule) {
			writeErr(w, http.StatusConflict, "WORKTREE_SUBMODULE", err.Error())
			return
		}
		if errors.Is(err, projects.ErrMainWorktree) {
			writeErr(w, http.StatusBadRequest, "MAIN_WORKTREE", err.Error())
			return
		}
		writeErr(w, http.StatusBadRequest, "WORKTREE_REMOVE_FAILED", err.Error())
		return
	}
	s.Events.Publish("project.updated", map[string]any{
		"id":               id,
		"removed_worktree": res.Removed,
		"deleted_branch":   res.DeletedBranch,
	})
	writeJSON(w, http.StatusOK, res)
}
