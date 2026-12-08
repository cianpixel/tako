package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/projects"
)

func TestAuthenticatedWorktreeSettingsPersistence(t *testing.T) {
	ts, manager, tmp, cleanup := setupTestServer(t)
	defer cleanup()
	request := func(method, path string, body any, authenticated bool) (int, json.RawMessage) {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		req, _ := http.NewRequest(method, ts.URL+path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		if authenticated {
			req.Header.Set("Authorization", "Bearer "+manager.LocalToken())
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var result json.RawMessage
		if err := json.NewDecoder(res.Body).Decode(&result); err != nil {
			t.Fatal(err)
		}
		return res.StatusCode, result
	}
	if code, _ := request("PUT", "/api/v1/worktree-settings", projects.DefaultWorktreeSettings(), false); code != 401 {
		t.Fatalf("unauthenticated settings accepted: %d", code)
	}
	settings := projects.DefaultWorktreeSettings()
	settings.PreparationLimit = 4
	if code, _ := request("PUT", "/api/v1/worktree-settings", settings, true); code != 400 {
		t.Fatalf("invalid capacity accepted: %d", code)
	}
	settings.PreparationLimit = 0
	settings.WorkspaceDir = "../host-default"
	settings.RefreshBase = false
	if code, raw := request("PUT", "/api/v1/worktree-settings", settings, true); code != 200 {
		t.Fatalf("save: %d %s", code, raw)
	}
	code, raw := request("GET", "/api/v1/worktree-settings", nil, true)
	var stored projects.WorktreeSettings
	if err := json.Unmarshal(raw, &stored); err != nil || code != 200 || stored != settings {
		t.Fatalf("settings did not persist: %d %s %v", code, raw, err)
	}
	repo := filepath.Join(tmp, "repo")
	if err := os.Mkdir(repo, 0755); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"init", "-b", "main"}, {"-c", "user.name=Test", "-c", "user.email=test@tako.local", "commit", "--allow-empty", "-m", "initial"}} {
		if out, err := exec.Command("git", append([]string{"-C", repo}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git: %v %s", err, out)
		}
	}
	code, raw = request("POST", "/api/v1/projects", map[string]string{"path": repo}, true)
	var project projects.Project
	if err := json.Unmarshal(raw, &project); err != nil || code != 201 {
		t.Fatalf("project: %d %s", code, raw)
	}
	flat := false
	override := projects.WorktreePathOverride{WorkspaceDir: "../per-project", NestWorkspaces: &flat}
	path := "/api/v1/projects/" + project.ID + "/worktree-options"
	if code, raw := request("PUT", path, override, true); code != 200 {
		t.Fatalf("project override: %d %s", code, raw)
	}
	code, raw = request("GET", path, nil, true)
	var options struct {
		WorkspaceRoot string `json:"workspace_root"`
	}
	if err := json.Unmarshal(raw, &options); err != nil || code != 200 || options.WorkspaceRoot != filepath.Join(tmp, "per-project") {
		t.Fatalf("host path not resolved: %d %s", code, raw)
	}
	code, raw = request("POST", "/api/v1/projects/"+project.ID+"/worktrees", map[string]string{"branch": "feature", "base_branch": "main"}, true)
	var wt projects.Worktree
	if err := json.Unmarshal(raw, &wt); err != nil || code != 201 || config.CanonicalizePath(wt.Path) != config.CanonicalizePath(filepath.Join(tmp, "per-project", "feature")) || !wt.IsManaged {
		t.Fatalf("custom worktree: %d %s", code, raw)
	}
	if _, err := os.Stat(filepath.Join(wt.Path, ".git")); err != nil {
		t.Fatal(err)
	}
	if code, raw := request("PUT", path, map[string]string{"workspace_dir": "https://other-host/path"}, true); code != 400 {
		t.Fatalf("non-filesystem path accepted: %d %s", code, raw)
	}
}
