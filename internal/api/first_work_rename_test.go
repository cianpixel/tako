package api

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/projects"
	"github.com/cianpixel/tako/internal/storage"
)

func runAPIGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	fullArgs := append([]string{"-C", dir, "-c", "user.name=Tako Test", "-c", "user.email=test@tako.local"}, args...)
	out, err := exec.Command("git", fullArgs...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
	}
	return strings.TrimSpace(string(out))
}

func TestFirstWorkSlugDerivationAndGuards(t *testing.T) {
	if !isNonSubstantiveFirstPrompt("/status") || !isNonSubstantiveFirstPrompt("/model gpt-5") || !isNonSubstantiveFirstPrompt("tiếp tục") {
		t.Fatalf("expected slash commands and trivial continuations to be ignored")
	}
	if isNonSubstantiveFirstPrompt("sửa lỗi chấm đỏ khi agent đang ở trạng thái waiting") {
		t.Fatalf("expected substantive Vietnamese task prompt to be accepted")
	}
	gotVi := deriveFallbackBranchSlugFromPrompt("hãy sửa lỗi chấm đỏ khi agent waiting")
	if gotVi != "sua-loi-cham-do" {
		t.Fatalf("expected Vietnamese transliterated slug 'sua-loi-cham-do', got %q", gotVi)
	}
	gotEn := deriveFallbackBranchSlugFromPrompt("Please fix the login redirect loop on Safari")
	if gotEn != "fix-login-redirect-loop" {
		t.Fatalf("expected 'fix-login-redirect-loop', got %q", gotEn)
	}
}

func TestFirstWorkBranchAutoRenameEndToEnd(t *testing.T) {
	tmp := t.TempDir()
	db, err := storage.Open(filepath.Join(tmp, "tako.sqlite"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer db.Close()

	// Disable external AI CLI in unit test so deterministic fallback slug runs cleanly without network/CLI dependency.
	_ = db.SetSetting("app_settings", json.RawMessage(`{"sourceControlAi":{"enabled":false}}`))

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
	srv := &Server{
		DB:       db,
		Projects: prjSvc,
		Events:   NewEventBus(),
	}

	repoDir := filepath.Join(tmp, "my-app")
	if err := os.MkdirAll(repoDir, 0o755); err != nil {
		t.Fatal(err)
	}
	runAPIGit(t, repoDir, "init", "-b", "main")
	if err := os.WriteFile(filepath.Join(repoDir, "index.ts"), []byte("export const x = 1;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runAPIGit(t, repoDir, "add", "index.ts")
	runAPIGit(t, repoDir, "commit", "-m", "init")

	ctx := context.Background()
	prj, err := prjSvc.EnsureByPath(ctx, repoDir, "my-app", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer prjSvc.DiscardProjectPreparations(ctx, prj.ID)

	// 1. Create a Tako creature worktree `octopus` off `main`.
	wt, err := prjSvc.CreateWorktree(ctx, prj.ID, "octopus", "main", "")
	if err != nil {
		t.Fatalf("CreateWorktree: %v", err)
	}

	// 2. Trigger first-work auto-rename synchronously.
	srv.runFirstWorkBranchRename(wt.Path, config.CanonicalizePath(wt.Path), "sửa lỗi đăng nhập OAuth bị treo")

	// 3. Verify Git branch renamed from `octopus` -> `sua-loi-dang-nhap` and base config migrated!
	curBranch := runAPIGit(t, wt.Path, "symbolic-ref", "--short", "HEAD")
	if curBranch != "sua-loi-dang-nhap" {
		t.Fatalf("expected renamed branch 'sua-loi-dang-nhap', got %q", curBranch)
	}
	baseCfg := runAPIGit(t, wt.Path, "config", "--get", "branch.sua-loi-dang-nhap.base")
	if baseCfg != "main" {
		t.Fatalf("expected branch.sua-loi-dang-nhap.base=main, got %q", baseCfg)
	}

	// 4. Verify worktree_meta in SQLite updated displayName to humanized title.
	rawMeta, ok, err := db.GetSetting("worktree_meta")
	if err != nil || !ok {
		t.Fatalf("expected worktree_meta in SQLite, ok=%v err=%v", ok, err)
	}
	var metaMap map[string]map[string]any
	if err := json.Unmarshal(rawMeta, &metaMap); err != nil {
		t.Fatal(err)
	}
	key := normalizeUIMetaPathKey(wt.Path)
	if gotDisplay, _ := metaMap[key]["displayName"].(string); gotDisplay != "Sua loi dang nhap" {
		t.Fatalf("expected displayName 'Sua loi dang nhap', got %q", gotDisplay)
	}

	// 5. Verify user-chosen non-creature branch `feat-billing` is NEVER auto-renamed.
	wtCustom, err := prjSvc.CreateWorktree(ctx, prj.ID, "feat-billing", "main", "")
	if err != nil {
		t.Fatalf("CreateWorktree feat-billing: %v", err)
	}
	srv.runFirstWorkBranchRename(wtCustom.Path, config.CanonicalizePath(wtCustom.Path), "refactor stripe webhook handler")
	if got := runAPIGit(t, wtCustom.Path, "symbolic-ref", "--short", "HEAD"); got != "feat-billing" {
		t.Fatalf("expected user-named branch 'feat-billing' to remain untouched, got %q", got)
	}
}
