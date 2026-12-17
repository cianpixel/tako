package api_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/api"
	"github.com/cianpixel/tako/internal/auth"
	"github.com/cianpixel/tako/internal/history"
	"github.com/cianpixel/tako/internal/projects"
	"github.com/cianpixel/tako/internal/remote"
	"github.com/cianpixel/tako/internal/storage"
	"github.com/cianpixel/tako/internal/terminal"
)

func setupTestServer(t *testing.T) (*httptest.Server, *auth.Manager, string, func()) {
	t.Helper()
	tmp := t.TempDir()
	db, err := storage.Open(filepath.Join(tmp, "test.db"))
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	authMgr, err := auth.NewManager("127.0.0.1:0", []string{"*.ts.net"})
	if err != nil {
		t.Fatalf("auth.NewManager: %v", err)
	}
	events := api.NewEventBus()
	accSvc := accounts.NewService(db.SQL, filepath.Join(tmp, "homes"))
	worktreeSettings := projects.DefaultWorktreeSettings()
	worktreeSettings.WorkspaceDir = filepath.Join(tmp, "workspaces")
	worktreeJSON, err := json.Marshal(worktreeSettings)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.SetSetting("worktree_settings", worktreeJSON); err != nil {
		t.Fatal(err)
	}
	prjSvc := projects.NewService(db.SQL)
	hisSvc := history.NewService(db.SQL, accSvc, prjSvc, nil)
	trmMgr := terminal.NewManager(db.SQL, nil)
	remSvc := remote.NewService(db.SQL)

	srv := api.NewServer(db, authMgr, accSvc, prjSvc, hisSvc, trmMgr, remSvc, events, nil)
	ts := httptest.NewServer(srv.Handler())
	cleanup := func() {
		trmMgr.KillAll()
		ts.Close()
		db.Close()
	}
	return ts, authMgr, tmp, cleanup
}

func TestLocalAuthAndOriginGuard(t *testing.T) {
	ts, authMgr, _, cleanup := setupTestServer(t)
	defer cleanup()

	// 1. Unauthenticated request to localhost MUST fail with 401
	resp, err := http.Get(ts.URL + "/api/v1/health")
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", resp.StatusCode)
	}
	resp.Body.Close()

	// 2. Malicious Origin header (CSWSH) MUST fail with 403 even with valid token
	req, _ := http.NewRequest("GET", ts.URL+"/api/v1/health", nil)
	req.Header.Set("Authorization", "Bearer "+authMgr.LocalToken())
	req.Header.Set("Origin", "https://evil.example.com")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for untrusted Origin, got %d", resp.StatusCode)
	}
	resp.Body.Close()

	// 3. Trusted Tailscale Origin with valid token MUST succeed
	req, _ = http.NewRequest("GET", ts.URL+"/api/v1/health", nil)
	req.Header.Set("Authorization", "Bearer "+authMgr.LocalToken())
	req.Header.Set("Origin", "https://my-pc.tailnet.ts.net")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for trusted Tailscale Origin + token, got %d", resp.StatusCode)
	}
	var health struct {
		Platform string `json:"platform"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil || health.Platform != runtime.GOOS {
		t.Fatalf("health platform = %q, want %q (decode: %v)", health.Platform, runtime.GOOS, err)
	}
	resp.Body.Close()
}

func TestResumeOptionsHighlightsLastAndWorkspaceDefault(t *testing.T) {
	ts, authMgr, tmp, cleanup := setupTestServer(t)
	defer cleanup()
	t.Setenv("HOME", tmp)
	t.Setenv("USERPROFILE", tmp)

	// Create two isolated fake CODEX_HOME directories with one rollout JSONL in homeA
	homeA := filepath.Join(tmp, "homeA")
	homeB := filepath.Join(tmp, "homeB")
	projDir := filepath.Join(tmp, "my-game")
	_ = os.MkdirAll(filepath.Join(homeA, "sessions", "2026", "11", "23"), 0o700)
	_ = os.MkdirAll(homeB, 0o700)
	_ = os.MkdirAll(projDir, 0o700)

	claims := base64.RawURLEncoding.EncodeToString([]byte(`{"email":"test@example.com"}`))
	credentials, err := json.Marshal(map[string]any{"tokens": map[string]string{"access_token": "test-token", "id_token": "header." + claims + ".signature"}})
	if err != nil {
		t.Fatal(err)
	}
	for _, home := range []string{homeA, homeB} {
		if err := os.WriteFile(filepath.Join(home, "auth.json"), credentials, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	sampleJSONL := `{"timestamp":"2026-11-23T10:00:00Z","type":"session_meta","payload":{"id":"sess-uuid-123","cwd":` + mustJSON(projDir) + `}}` + "\n" +
		`{"timestamp":"2026-11-23T10:01:00Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Fix combat physics bug"}]}}` + "\n"

	doReq := func(method, path string, body any) (int, map[string]any) {
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, ts.URL+path, rdr)
		req.Header.Set("Authorization", "Bearer "+authMgr.LocalToken())
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}

	code, accA := doReq("POST", "/api/v1/accounts/codex/import", map[string]any{"display_name": "Codex Work", "home_path": homeA})
	if code != http.StatusCreated {
		t.Fatalf("import account A: status %d, response %+v", code, accA)
	}
	code, accB := doReq("POST", "/api/v1/accounts/codex/import", map[string]any{"display_name": "Codex Personal", "home_path": homeB})
	if code != http.StatusCreated {
		t.Fatalf("import account B: status %d, response %+v", code, accB)
	}
	accAID := accA["id"].(string)
	accBID := accB["id"].(string)
	managedHome, ok := accA["home_path"].(string)
	if !ok || managedHome == "" {
		t.Fatalf("import account A missing managed home: %+v", accA)
	}
	rolloutDir := filepath.Join(managedHome, "sessions", "2026", "11", "23")
	if err := os.MkdirAll(rolloutDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rolloutDir, "rollout-test.jsonl"), []byte(sampleJSONL), 0o600); err != nil {
		t.Fatal(err)
	}

	// Trigger synchronous rescan
	code, _ = doReq("POST", "/api/v1/history/rescan", nil)
	if code != 200 {
		t.Fatalf("rescan failed: %d", code)
	}

	// Verify history rescan does NOT auto-create projects in the sidebar
	_, prjs := doReq("GET", "/api/v1/projects", nil)
	prjList := prjs["items"].([]any)
	if len(prjList) != 0 {
		t.Fatalf("expected history rescan not to auto-create projects, got %d", len(prjList))
	}

	// Explicitly add the project & set Workspace Default Account = accB (different from session's last_account accA!)
	code, createdPrj := doReq("POST", "/api/v1/projects", map[string]any{"path": projDir})
	if code != 201 {
		t.Fatalf("expected 201 creating project, got %d", code)
	}
	prjID := createdPrj["id"].(string)
	doReq("PATCH", "/api/v1/projects/"+prjID, map[string]any{"default_codex_account_id": accBID})

	// List sessions -> verify last_account is accA & mismatch flag is false
	_, sessResp := doReq("GET", "/api/v1/sessions?q=combat", nil)
	items := sessResp["items"].([]any)
	if len(items) != 1 {
		t.Fatalf("expected 1 session from FTS5 query 'combat', got %d", len(items))
	}
	sess := items[0].(map[string]any)
	sessID := sess["id"].(string)
	if sess["account_matches_workspace_default"].(bool) != false {
		t.Fatalf("expected account_matches_workspace_default=false")
	}

	// Fetch resume-options -> verify mismatch_warning=true, accA is_last_used=true, accB is_workspace_default=true
	_, opts := doReq("GET", "/api/v1/sessions/"+sessID+"/resume-options?workspace_project_id="+prjID, nil)
	if opts["mismatch_warning"].(bool) != true {
		t.Fatalf("expected mismatch_warning=true")
	}
	cands := opts["candidates"].([]any)
	var sawLast, sawWSDef bool
	for _, c := range cands {
		cm := c.(map[string]any)
		cid := cm["account"].(map[string]any)["id"].(string)
		if cid == accAID && cm["is_last_used"].(bool) {
			sawLast = true
		}
		if cid == accBID && cm["is_workspace_default"].(bool) && (cm["mode"].(string) == "incompatible" || cm["mode"].(string) == "handoff_only") {
			sawWSDef = true
		}
	}
	if !sawLast || !sawWSDef {
		t.Fatalf("expected accA as last_used and accB as workspace_default (incompatible across CODEX_HOME); got %+v", opts)
	}
	_ = context.Background()
}

func TestRemotePairingAndRevocation(t *testing.T) {
	ts, authMgr, _, cleanup := setupTestServer(t)
	defer cleanup()

	// 1. Host starts pairing (authenticated)
	req, _ := http.NewRequest("POST", ts.URL+"/api/v1/remote/pair/start", nil)
	req.Header.Set("Authorization", "Bearer "+authMgr.LocalToken())
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("pair/start failed: %v %v", err, resp)
	}
	var startOut map[string]string
	_ = json.NewDecoder(resp.Body).Decode(&startOut)
	resp.Body.Close()
	code := startOut["pair_code"]
	if len(code) != 6 {
		t.Fatalf("expected 6-digit pair_code, got %q", code)
	}

	// 2. Mobile completes pairing (unauthenticated, uses 6-digit code)
	body, _ := json.Marshal(map[string]string{"pair_code": code, "device_name": "iPhone 16"})
	resp, err = http.Post(ts.URL+"/api/v1/remote/pair", "application/json", bytes.NewReader(body))
	if err != nil || resp.StatusCode != 201 {
		t.Fatalf("remote/pair failed: %v %v", err, resp)
	}
	var pairOut map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&pairOut)
	resp.Body.Close()
	devToken := pairOut["device_token"].(string)
	devID := pairOut["device"].(map[string]any)["id"].(string)

	// 3. Mobile calls /api/v1/health using its paired device Bearer token -> MUST succeed (200)
	req, _ = http.NewRequest("GET", ts.URL+"/api/v1/health", nil)
	req.Header.Set("Authorization", "Bearer "+devToken)
	resp, err = http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("expected 200 with paired device token, got %d", resp.StatusCode)
	}
	resp.Body.Close()

	// 4. Host revokes device -> subsequent mobile call MUST fail with 401 immediately
	req, _ = http.NewRequest("DELETE", ts.URL+"/api/v1/remote/devices/"+devID, nil)
	req.Header.Set("Authorization", "Bearer "+authMgr.LocalToken())
	resp, err = http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("revoke failed: %v %v", err, resp)
	}
	resp.Body.Close()

	req, _ = http.NewRequest("GET", ts.URL+"/api/v1/health", nil)
	req.Header.Set("Authorization", "Bearer "+devToken)
	resp, err = http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != 401 {
		t.Fatalf("expected 401 after revocation, got %d", resp.StatusCode)
	}
	resp.Body.Close()
}

func TestTerminalControllerViewerPolicy(t *testing.T) {
	ts, authMgr, tmp, cleanup := setupTestServer(t)
	defer cleanup()

	doReq := func(method, path string, body any) (int, map[string]any) {
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, ts.URL+path, rdr)
		req.Header.Set("Authorization", "Bearer "+authMgr.LocalToken())
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}

	// 1. Desktop client creates terminal -> becomes controller
	code, trm := doReq("POST", "/api/v1/terminals", map[string]any{
		"cwd":       tmp,
		"client_id": "desktop_1",
		"cols":      120,
		"rows":      36,
	})
	if code != 201 {
		t.Fatalf("create terminal failed: %d %+v", code, trm)
	}
	tid := trm["id"].(string)

	// 2. Mobile viewer tries to resize -> MUST be rejected with 403 NOT_CONTROLLER
	code, _ = doReq("POST", "/api/v1/terminals/"+tid+"/resize", map[string]any{
		"client_id": "mobile_viewer",
		"cols":      45,
		"rows":      24,
	})
	if code != 403 {
		t.Fatalf("expected 403 for viewer resize, got %d", code)
	}

	// 3. Mobile explicitly calls Take Control + Fit -> succeeds and becomes controller
	code, updated := doReq("POST", "/api/v1/terminals/"+tid+"/control", map[string]any{
		"client_id": "mobile_viewer",
		"fit":       map[string]int{"cols": 60, "rows": 24},
	})
	if code != 200 || updated["controller_client_id"].(string) != "mobile_viewer" {
		t.Fatalf("take control failed: %d %+v", code, updated)
	}

	// 4. Kill terminal cleanly (Job Object cleanup)
	code, _ = doReq("DELETE", "/api/v1/terminals/"+tid, nil)
	if code != 200 {
		t.Fatalf("kill terminal failed: %d", code)
	}
}

func TestGitWorktreeLifecycle(t *testing.T) {
	ts, authMgr, tmp, cleanup := setupTestServer(t)
	defer cleanup()

	repoDir := filepath.Join(tmp, "demo-repo")
	_ = os.MkdirAll(repoDir, 0o755)
	runGit := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-C", repoDir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v (%s)", args, err, string(out))
		}
	}
	runGit("init", "-b", "main")
	runGit("config", "user.email", "test@tako.dev")
	runGit("config", "user.name", "Tako Test")
	_ = os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("# demo\n"), 0o644)
	runGit("add", ".")
	runGit("commit", "-m", "initial")

	doReq := func(method, path string, body any) (int, map[string]any) {
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, ts.URL+path, rdr)
		req.Header.Set("Authorization", "Bearer "+authMgr.LocalToken())
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}

	// Register repo as project
	code, prj := doReq("POST", "/api/v1/projects", map[string]any{"path": repoDir})
	if code != 201 {
		t.Fatalf("create project failed: %d", code)
	}
	prjID := prj["id"].(string)

	// Create a new worktree feat/combat
	code, wt := doReq("POST", "/api/v1/projects/"+prjID+"/worktrees", map[string]any{
		"branch":      "feat/combat",
		"base_branch": "main",
	})
	if code != 201 {
		t.Fatalf("create worktree failed: %d %+v", code, wt)
	}
	wtPath := wt["path"].(string)

	// List worktrees -> must have 2 (main + feat/combat)
	code, listResp := doReq("GET", "/api/v1/projects/"+prjID+"/worktrees", nil)
	if code != 200 || len(listResp["items"].([]any)) != 2 {
		t.Fatalf("expected 2 worktrees, got %d %+v", code, listResp)
	}

	// Dirty the worktree -> non-forced delete MUST return 409 WORKTREE_DIRTY
	_ = os.WriteFile(filepath.Join(wtPath, "dirty.txt"), []byte("wip"), 0o644)
	code, _ = doReq("DELETE", "/api/v1/projects/"+prjID+"/worktrees", map[string]any{"path": wtPath, "force": false})
	if code != 409 {
		t.Fatalf("expected 409 WORKTREE_DIRTY, got %d", code)
	}

	// Force delete -> succeeds (200)
	code, _ = doReq("DELETE", "/api/v1/projects/"+prjID+"/worktrees", map[string]any{"path": wtPath, "force": true})
	if code != 200 {
		t.Fatalf("expected 200 on forced worktree delete, got %d", code)
	}
}

func TestSettingsPersistenceAndBatchMigration(t *testing.T) {
	ts, authMgr, _, cleanup := setupTestServer(t)
	defer cleanup()

	doReq := func(method, path string, body any) (int, map[string]any) {
		var r *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			r = bytes.NewReader(b)
		} else {
			r = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, ts.URL+path, r)
		req.Header.Set("Authorization", "Bearer "+authMgr.LocalToken())
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}

	// 1. PUT a single setting
	code, _ := doReq("PUT", "/api/v1/settings/app_settings", map[string]any{
		"language":            "vi",
		"agentPermissionMode": "full-access",
	})
	if code != 200 {
		t.Fatalf("PUT app_settings expected 200, got %d", code)
	}

	// 2. Batch with only_if_missing=true must NOT overwrite existing app_settings,
	//    but MUST insert missing worktree_meta.
	code, batchResp := doReq("POST", "/api/v1/settings/batch", map[string]any{
		"only_if_missing": true,
		"items": map[string]any{
			"app_settings": map[string]any{"language": "en"},
			"worktree_meta": map[string]any{
				"c:/users/demo/repo": map[string]any{"accountId": "acc_123"},
			},
		},
	})
	if code != 200 {
		t.Fatalf("POST batch expected 200, got %d", code)
	}
	if int(batchResp["written"].(float64)) != 1 {
		t.Fatalf("expected written=1, got %v", batchResp["written"])
	}

	// 3. GET /api/v1/settings must return preserved app_settings + migrated worktree_meta
	code, listResp := doReq("GET", "/api/v1/settings", nil)
	if code != 200 {
		t.Fatalf("GET settings expected 200, got %d", code)
	}
	items := listResp["items"].(map[string]any)
	appCfg := items["app_settings"].(map[string]any)
	if appCfg["language"] != "vi" || appCfg["agentPermissionMode"] != "full-access" {
		t.Fatalf("app_settings was overwritten unexpectedly: %+v", appCfg)
	}
	wtMeta := items["worktree_meta"].(map[string]any)
	entry := wtMeta["c:/users/demo/repo"].(map[string]any)
	if entry["accountId"] != "acc_123" {
		t.Fatalf("worktree_meta not persisted: %+v", wtMeta)
	}
}

func mustJSON(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
