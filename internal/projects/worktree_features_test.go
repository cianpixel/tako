package projects

import (
	"context"
	"github.com/cianpixel/tako/internal/config"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestWorktreeSettingsPersistenceAndManagedCustomRoot(t *testing.T) {
	svc, prj, repo := safetyRepo(t)
	settings := DefaultWorktreeSettings()
	settings.WorkspaceDir = "../custom-workspaces"
	if err := svc.SaveWorktreeSettings(settings); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	want := filepath.Join(filepath.Dir(repo), "custom-workspaces", "repo")
	if got, err := svc.worktreeRoot(ctx, prj); err != nil || got != want {
		t.Fatalf("root=%q err=%v", got, err)
	}
	flat := false
	if err := svc.SaveWorktreeOverride(ctx, prj.ID, WorktreePathOverride{WorkspaceDir: "../project-only", NestWorkspaces: &flat}); err != nil {
		t.Fatal(err)
	}
	restarted := NewService(svc.db)
	want = filepath.Join(filepath.Dir(repo), "project-only")
	if got, err := restarted.worktreeRoot(ctx, prj); err != nil || got != want {
		t.Fatalf("persisted override=%q err=%v", got, err)
	}
	wt, err := svc.CreateWorktree(ctx, prj.ID, "custom-root-feature", "main", "")
	if err != nil {
		t.Fatal(err)
	}
	if config.CanonicalizePath(wt.Path) != config.CanonicalizePath(filepath.Join(want, "custom-root-feature")) || !wt.IsManaged {
		t.Fatalf("custom root not managed: %+v", wt)
	}
	items, err := svc.ListWorktrees(ctx, prj.ID)
	if err != nil {
		t.Fatal(err)
	}
	managed := false
	for _, item := range items {
		if item.Path == wt.Path {
			managed = item.IsManaged
		}
	}
	if !managed {
		t.Fatal("worktree lost managed identity on rescan")
	}
	settings.WorkspaceDir = "../changed-root"
	if err := svc.SaveWorktreeSettings(settings); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(wt.Path); err != nil {
		t.Fatal("settings moved existing checkout", err)
	}
	if _, err := svc.RemoveWorktreeWithResult(ctx, prj.ID, wt.Path, false); err != nil {
		t.Fatal(err)
	}
}

func TestPreparationPoolCapacityEvictionAndOwnership(t *testing.T) {
	svc, prj, repo := safetyRepo(t)
	ctx := context.Background()
	settings := DefaultWorktreeSettings()
	settings.PreparationLimit = 2
	if err := svc.SaveWorktreeSettings(settings); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"base-one", "base-two"} {
		runTestGit(t, repo, "branch", name)
	}
	first, err := svc.prepareWorktreeSync(ctx, prj.ID, "main")
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.prepareWorktreeSync(ctx, prj.ID, "base-one")
	if err != nil {
		t.Fatal(err)
	}
	if first.prepPath == second.prepPath {
		t.Fatal("two reservations claimed one checkout")
	}
	third, err := svc.prepareWorktreeSync(ctx, prj.ID, "base-two")
	if err != nil {
		t.Fatal(err)
	}
	if third.prepPath == second.prepPath {
		t.Fatal("third reservation reused a held checkout")
	}
	if _, err := os.Stat(first.prepPath); !os.IsNotExist(err) {
		t.Fatalf("LRU checkout not evicted: %v", err)
	}
	svc.prepMu.Lock()
	count := len(svc.preparations)
	svc.prepMu.Unlock()
	if count != 2 {
		t.Fatalf("pool holds %d entries, expected 2", count)
	}
	settings.PreparationLimit = 0
	if err := svc.SaveWorktreeSettings(settings); err != nil {
		t.Fatal(err)
	}
	svc.trimPreparationPool(0)
	svc.prepMu.Lock()
	count = len(svc.preparations)
	svc.prepMu.Unlock()
	if count != 0 {
		t.Fatalf("disabled pool still holds %d entries", count)
	}
}

func TestPreparationEvictionPreservesUnexpectedLocalEdits(t *testing.T) {
	svc, prj, repo := safetyRepo(t)
	ctx := context.Background()
	settings := DefaultWorktreeSettings()
	settings.PreparationLimit = 1
	if err := svc.SaveWorktreeSettings(settings); err != nil {
		t.Fatal(err)
	}
	first, err := svc.prepareWorktreeSync(ctx, prj.ID, "main")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(first.prepPath, "keep.txt"), []byte("do not lose"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, repo, "branch", "other-base")
	if _, err := svc.prepareWorktreeSync(ctx, prj.ID, "other-base"); err == nil {
		t.Fatal("dirty preparation was evicted")
	}
	if data, err := os.ReadFile(filepath.Join(first.prepPath, "keep.txt")); err != nil || string(data) != "do not lose" {
		t.Fatal("unexpected edits lost", err)
	}
}

func TestWorktreeCopyBudgetIsCumulativeAndNeverPublishesPartialEntries(t *testing.T) {
	svc, prj, repo := safetyRepo(t)
	_ = svc
	_ = prj
	if err := os.WriteFile(filepath.Join(repo, ".gitignore"), []byte("large/\nsmall-a\nsmall-b\nsmall-c\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, ".worktreeinclude"), []byte("large\nsmall-a\nsmall-b\nsmall-c\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(repo, "large"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "large", "data"), make([]byte, 100), 0600); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"small-a", "small-b", "small-c"} {
		if err := os.WriteFile(filepath.Join(repo, name), []byte("12345678"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	target := t.TempDir()
	settings := DefaultWorktreeSettings()
	settings.CopyMaxBytes = 16
	report, warnings := applyWorktreeMaterializedPaths(context.Background(), repo, target, settings)
	if report.CopiedBytes != 16 || len(warnings) != 2 {
		t.Fatalf("budget report=%+v warnings=%v", report, warnings)
	}
	if _, err := os.Stat(filepath.Join(target, "large")); !os.IsNotExist(err) {
		t.Fatal("oversized directory was partially copied")
	}
	if _, err := os.Stat(filepath.Join(target, "small-c")); !os.IsNotExist(err) {
		t.Fatal("aggregate byte limit was exceeded")
	}
	entries, err := os.ReadDir(target)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".tako-copy-") {
			t.Fatal("staging directory leaked")
		}
	}
	if err := os.WriteFile(filepath.Join(target, "small-a"), []byte("owned by Git"), 0600); err != nil {
		t.Fatal(err)
	}
	_, _ = applyWorktreeMaterializedPaths(context.Background(), repo, target, settings)
	if data, _ := os.ReadFile(filepath.Join(target, "small-a")); string(data) != "owned by Git" {
		t.Fatal("existing destination overwritten")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := copyWorktreeFile(ctx, filepath.Join(repo, "small-a"), filepath.Join(target, "cancelled"), 8, 0600); err == nil {
		t.Fatal("cancelled copy succeeded")
	}
	if _, err := os.Stat(filepath.Join(target, "cancelled")); !os.IsNotExist(err) {
		t.Fatal("cancelled copy left a partial file")
	}
}

func TestWorktreeBaseRefreshFastForwardAndDirtyCheckout(t *testing.T) {
	for _, dirty := range []bool{false, true} {
		t.Run(map[bool]string{false: "clean", true: "dirty"}[dirty], func(t *testing.T) {
			svc, prj, repo := safetyRepo(t)
			ctx := context.Background()
			initial := runTestGit(t, repo, "rev-parse", "HEAD")
			runTestGit(t, repo, "checkout", "-b", "remote-tip")
			if err := os.WriteFile(filepath.Join(repo, "remote.txt"), []byte("upstream"), 0600); err != nil {
				t.Fatal(err)
			}
			runTestGit(t, repo, "add", "remote.txt")
			runTestGit(t, repo, "commit", "-m", "remote work")
			remoteOID := runTestGit(t, repo, "rev-parse", "HEAD")
			runTestGit(t, repo, "checkout", "main")
			runTestGit(t, repo, "remote", "add", "origin", repo)
			runTestGit(t, repo, "update-ref", "refs/remotes/origin/main", remoteOID)
			runTestGit(t, repo, "branch", "--set-upstream-to=origin/main", "main")
			if _, err := svc.prepareWorktreeSync(ctx, prj.ID, "main"); err != nil {
				t.Fatal(err)
			}
			if dirty {
				if err := os.WriteFile(filepath.Join(repo, ".gitignore"), []byte("local edits"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			oid, result := refreshWorktreeBase(ctx, repo, "main", initial, "feature")
			if oid != remoteOID || result == nil {
				t.Fatalf("base not refreshed: %s %+v", oid, result)
			}
			head := runTestGit(t, repo, "rev-parse", "HEAD")
			if dirty {
				if head != initial || result.Status != "checkout_unchanged" {
					t.Fatalf("dirty checkout moved: %s %+v", head, result)
				}
				if data, _ := os.ReadFile(filepath.Join(repo, ".gitignore")); string(data) != "local edits" {
					t.Fatal("dirty base edits lost")
				}
			} else if head != remoteOID || result.Status != "updated" {
				t.Fatalf("clean base not fast-forwarded: %s %+v", head, result)
			}
		})
	}
}

func TestWorktreeBaseRefreshKeepsDivergedBranch(t *testing.T) {
	_, _, repo := safetyRepo(t)
	ctx := context.Background()
	runTestGit(t, repo, "branch", "remote-tip")
	if err := os.WriteFile(filepath.Join(repo, "local.txt"), []byte("local"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, repo, "add", "local.txt")
	runTestGit(t, repo, "commit", "-m", "local work")
	local := runTestGit(t, repo, "rev-parse", "HEAD")
	runTestGit(t, repo, "checkout", "remote-tip")
	if err := os.WriteFile(filepath.Join(repo, "remote.txt"), []byte("remote"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, repo, "add", "remote.txt")
	runTestGit(t, repo, "commit", "-m", "remote work")
	remote := runTestGit(t, repo, "rev-parse", "HEAD")
	runTestGit(t, repo, "checkout", "main")
	runTestGit(t, repo, "remote", "add", "origin", repo)
	runTestGit(t, repo, "update-ref", "refs/remotes/origin/main", remote)
	runTestGit(t, repo, "branch", "--set-upstream-to=origin/main", "main")
	oid, result := refreshWorktreeBase(ctx, repo, "main", local, "feature")
	if oid != local || result == nil || result.Status != "kept_local" {
		t.Fatalf("diverged base was moved: %s %+v", oid, result)
	}
}

func TestWSLWorktreePathsStayInTheirDistro(t *testing.T) {
	repo := `\\wsl.localhost\TakoTest-NoSuchDistro\home\dev\repo`
	distro, path, ok := parseWSLPath(repo)
	if !ok || distro != "TakoTest-NoSuchDistro" || path != "/home/dev/repo" {
		t.Fatalf("bad WSL parse: %s %s", distro, path)
	}
	if got := wslHostPath(repo, "/home/dev/workspaces"); got != `\\wsl.localhost\TakoTest-NoSuchDistro\home\dev\workspaces` {
		t.Fatal(got)
	}
	if runtime.GOOS != "windows" {
		return
	}
	settings := DefaultWorktreeSettings()
	settings.WorkspaceDir = "/home/dev/workspaces"
	root, err := resolveWorktreeRoot(context.Background(), repo, settings, WorktreePathOverride{})
	if err != nil || root != `\\wsl.localhost\TakoTest-NoSuchDistro\home\dev\workspaces\repo` {
		t.Fatalf("root=%s err=%v", root, err)
	}
	cmd := projectGitCommand(context.Background(), "-C", repo, "worktree", "add", root, "main")
	if !strings.HasSuffix(strings.ToLower(cmd.Path), "wsl.exe") || strings.Join(cmd.Args[1:], "|") != "--distribution|TakoTest-NoSuchDistro|--exec|git|-C|/home/dev/repo|worktree|add|/home/dev/workspaces/repo|main" {
		t.Fatalf("unsafe WSL argv: %v", cmd.Args)
	}
	settings.WorkspaceDir = `\\wsl.localhost\OtherDistro\home\workspaces`
	if _, err := resolveWorktreeRoot(context.Background(), repo, settings, WorktreePathOverride{}); err == nil {
		t.Fatal("cross-distro root accepted")
	}
	native := projectGitCommand(context.Background(), "-C", `C:\native-repo`, "rev-parse", repo)
	if strings.HasSuffix(strings.ToLower(native.Path), "wsl.exe") {
		t.Fatal("ref argument selected a WSL execution host")
	}
}

func TestWindowsSharedJunctionDoesNotInterpretShellCharacters(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows junction")
	}
	root := t.TempDir()
	src := filepath.Join(root, "source & %LOCALAPPDATA% !")
	dst := filepath.Join(root, "linked & directory")
	if err := os.Mkdir(src, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "keep.txt"), []byte("shared data"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := createWorktreeJunction(src, dst); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(dst, "keep.txt")); err != nil || string(data) != "shared data" {
		t.Fatal("junction did not link literal path", err)
	}
	if err := os.Remove(dst); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(src, "keep.txt")); err != nil || string(data) != "shared data" {
		t.Fatal("unlink damaged shared target", err)
	}
}

func TestOrcaStyleDefaultsAndProjectBase(t *testing.T) {
	svc, prj, repo := safetyRepo(t)
	defaults := DefaultWorktreeSettings()
	if defaults.WorkspaceDir != "~/tako/workspaces" || !defaults.NestWorkspaces || defaults.RefreshBase || defaults.PreparationLimit != 3 || defaults.CopyMaxBytes != 2<<30 || defaults.CopyMaxEntries != 50_000 {
		t.Fatalf("unexpected defaults: %+v", defaults)
	}
	ctx := context.Background()
	root, err := svc.WorktreeRoot(ctx, prj)
	home, _ := os.UserHomeDir()
	if err != nil || root != filepath.Join(home, "tako", "workspaces", "repo") {
		t.Fatalf("default root %q: %v", root, err)
	}
	initial := runTestGit(t, repo, "rev-parse", "HEAD")
	runTestGit(t, repo, "checkout", "-b", "develop")
	if err := os.WriteFile(filepath.Join(repo, "develop.txt"), []byte("develop"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, repo, "add", "develop.txt")
	runTestGit(t, repo, "commit", "-m", "develop")
	develop := runTestGit(t, repo, "rev-parse", "HEAD")
	runTestGit(t, repo, "checkout", "main")
	if err := svc.SaveWorktreeOverride(ctx, prj.ID, WorktreePathOverride{BaseBranch: "-invalid"}); err == nil {
		t.Fatal("invalid base accepted")
	}
	if err := svc.SaveWorktreeOverride(ctx, prj.ID, WorktreePathOverride{BaseBranch: "develop"}); err != nil {
		t.Fatal(err)
	}
	prepared, err := svc.prepareWorktreeSync(ctx, prj.ID, "")
	if err != nil || prepared == nil || prepared.oid != develop {
		t.Fatalf("default base was not warmed: %+v %v", prepared, err)
	}
	wt, err := svc.CreateWorktree(ctx, prj.ID, "default-base-test", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if got := runTestGit(t, wt.Path, "rev-parse", "HEAD"); got != develop {
		t.Fatalf("default base: %s want %s", got, develop)
	}
	explicit, err := svc.CreateWorktree(ctx, prj.ID, "explicit-base-test", "main", "")
	if err != nil {
		t.Fatal(err)
	}
	if got := runTestGit(t, explicit.Path, "rev-parse", "HEAD"); got != initial {
		t.Fatalf("explicit base lost: %s", got)
	}
	// Clearing a path uses the default; existing checked-out worktrees never move.
	if err := svc.SaveWorktreeOverride(ctx, prj.ID, WorktreePathOverride{}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(wt.Path); err != nil {
		t.Fatal("existing worktree moved", err)
	}
}
