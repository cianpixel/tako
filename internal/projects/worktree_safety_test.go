package projects

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/cianpixel/tako/internal/storage"
)

func safetyRepo(t *testing.T) (*Service, *Project, string) {
	t.Helper()
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	repo := filepath.Join(root, "repo")
	if err := os.MkdirAll(repo, 0755); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, repo, "init", "-b", "main")
	if err := os.WriteFile(filepath.Join(repo, ".gitignore"), []byte(".env\nnode_modules/\n"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, repo, "add", ".gitignore")
	runTestGit(t, repo, "commit", "-m", "initial")
	svc := NewService(db.SQL)
	project, err := svc.EnsureByPath(context.Background(), repo, "repo", nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { svc.DiscardProjectPreparations(context.Background(), project.ID); db.Close() })
	return svc, project, repo
}

func TestRemovalRequiresRegisteredReciprocalOwnership(t *testing.T) {
	svc, project, repo := safetyRepo(t)
	orphan := filepath.Join(defaultWorktreeBaseDir(repo), "not-a-worktree")
	if err := os.MkdirAll(orphan, 0755); err != nil {
		t.Fatal(err)
	}
	sentinel := filepath.Join(orphan, "keep.txt")
	if err := os.WriteFile(sentinel, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RemoveWorktreeWithResult(context.Background(), project.ID, orphan, true); err == nil {
		t.Fatal("unregistered managed folder was accepted")
	}
	if _, err := os.Stat(sentinel); err != nil {
		t.Fatal("unregistered data was removed", err)
	}
	wt := filepath.Join(defaultWorktreeBaseDir(repo), "registered")
	runTestGit(t, repo, "worktree", "add", "-b", "registered", wt)
	marker, err := os.ReadFile(filepath.Join(wt, ".git"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(orphan, ".git"), marker, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RemoveWorktreeWithResult(context.Background(), project.ID, orphan, true); err == nil {
		t.Fatal("copied marker must not establish ownership")
	}
	if _, err := os.Stat(filepath.Join(wt, ".git")); err != nil {
		t.Fatal("original worktree was touched", err)
	}
	if err := os.WriteFile(filepath.Join(wt, "keep.txt"), []byte("uncommitted"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RemoveWorktreeWithResult(context.Background(), project.ID, wt, false); !errors.Is(err, ErrWorktreeDirty) {
		t.Fatalf("dirty checkout accepted: %v", err)
	}
}

func TestIgnoredEditsRequireExplicitForce(t *testing.T) {
	svc, project, repo := safetyRepo(t)
	wt := filepath.Join(defaultWorktreeBaseDir(repo), "ignored")
	runTestGit(t, repo, "worktree", "add", "-b", "ignored", wt)
	for _, dir := range []string{repo, wt} {
		if err := os.WriteFile(filepath.Join(dir, ".env"), []byte("original"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := svc.CheckWorktreeRemoval(context.Background(), project.ID, wt, false); err != nil {
		t.Fatal("identical ignored copy is recoverable", err)
	}
	if err := os.WriteFile(filepath.Join(wt, ".env"), []byte("modified"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := svc.CheckWorktreeRemoval(context.Background(), project.ID, wt, false); !errors.Is(err, ErrWorktreeDirty) {
		t.Fatalf("ignored edit not reported: %v", err)
	}
	if _, err := svc.RemoveWorktreeWithResult(context.Background(), project.ID, wt, false); !errors.Is(err, ErrWorktreeDirty) {
		t.Fatalf("ignored edit not protected: %v", err)
	}
	if data, err := os.ReadFile(filepath.Join(wt, ".env")); err != nil || string(data) != "modified" {
		t.Fatal("ignored edit was lost", err)
	}
	if _, err := svc.RemoveWorktreeWithResult(context.Background(), project.ID, wt, true); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(repo, ".env")); err != nil || string(data) != "original" {
		t.Fatal("main checkout was changed", err)
	}
}

func TestDetachedCommitPinnedBeforeWorktreeRemoval(t *testing.T) {
	svc, project, repo := safetyRepo(t)
	wt := filepath.Join(defaultWorktreeBaseDir(repo), "detached")
	runTestGit(t, repo, "worktree", "add", "--detach", wt)
	if err := os.WriteFile(filepath.Join(wt, "feature.txt"), []byte("unique commit"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, wt, "add", "feature.txt")
	runTestGit(t, wt, "commit", "-m", "detached work")
	head := runTestGit(t, wt, "rev-parse", "HEAD")
	result, err := svc.RemoveWorktreeWithResult(context.Background(), project.ID, wt, false)
	if err != nil {
		t.Fatal(err)
	}
	if result.PreservedBranch == nil || !strings.HasPrefix(result.PreservedBranch.Branch, "tako-recovery/detached-") {
		t.Fatalf("missing recovery branch: %+v", result)
	}
	if got := runTestGit(t, repo, "rev-parse", "refs/heads/"+result.PreservedBranch.Branch); got != head {
		t.Fatalf("saved %s instead of %s", got, head)
	}
	if _, err := os.Stat(wt); !os.IsNotExist(err) {
		t.Fatalf("checkout still exists: %v", err)
	}

	// Git still records the detached HEAD after the checkout folder disappears.
	missing := filepath.Join(defaultWorktreeBaseDir(repo), "missing-detached")
	runTestGit(t, repo, "worktree", "add", "--detach", missing)
	if err := os.WriteFile(filepath.Join(missing, "missing.txt"), []byte("recover me"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, missing, "add", "missing.txt")
	runTestGit(t, missing, "commit", "-m", "missing checkout commit")
	missingHead := runTestGit(t, missing, "rev-parse", "HEAD")
	if err := os.Rename(missing, filepath.Join(t.TempDir(), "saved-files")); err != nil {
		t.Fatal(err)
	}
	recovered, err := svc.RemoveWorktreeWithResult(context.Background(), project.ID, missing, false)
	if err != nil {
		t.Fatal(err)
	}
	if recovered.PreservedBranch == nil {
		t.Fatal("missing checkout lost its detached HEAD")
	}
	if got := runTestGit(t, repo, "rev-parse", "refs/heads/"+recovered.PreservedBranch.Branch); got != missingHead {
		t.Fatalf("missing HEAD not pinned: %s", got)
	}
}

func TestFailedStatusIsNeverClean(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := countBlockingWorktreeDirty(ctx, t.TempDir(), nil); err == nil {
		t.Fatal("failed git status was considered clean")
	}
}

func TestConcurrentCreatesConsumeDistinctPreparations(t *testing.T) {
	svc, project, _ := safetyRepo(t)
	ctx := context.Background()
	if _, err := svc.prepareWorktreeSync(ctx, project.ID, ""); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	errorsCh := make(chan error, 2)
	for _, branch := range []string{"alpha", "beta"} {
		wg.Add(1)
		go func(branch string) {
			defer wg.Done()
			_, err := svc.CreateWorktree(ctx, project.ID, branch, "main", "")
			errorsCh <- err
		}(branch)
	}
	wg.Wait()
	close(errorsCh)
	for err := range errorsCh {
		if err != nil {
			t.Fatal(err)
		}
	}
	root, err := svc.WorktreeRoot(ctx, project)
	if err != nil {
		t.Fatal(err)
	}
	for _, branch := range []string{"alpha", "beta"} {
		path := filepath.Join(root, branch)
		if got := runTestGit(t, path, "symbolic-ref", "--short", "HEAD"); got != branch {
			t.Fatalf("checkout branch is %s, expected %s", got, branch)
		}
	}
}

func TestProjectDeletionCannotLeavePreparedCheckout(t *testing.T) {
	svc, project, repo := safetyRepo(t)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, _ = svc.prepareWorktreeSync(context.Background(), project.ID, "")
	}()
	if err := svc.Delete(project.ID); err != nil {
		t.Fatal(err)
	}
	wg.Wait()
	if out := runTestGit(t, repo, "worktree", "list", "--porcelain"); strings.Contains(out, WorktreePrepDirPrefix) {
		t.Fatalf("deleted project retained preparation: %s", out)
	}
}
