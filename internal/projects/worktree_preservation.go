package projects

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
	"github.com/google/uuid"
)

// Git status omits ignored files, including copied secrets edited in a worktree.
func verifyIgnoredWorktreeFiles(ctx context.Context, worktree, main string) error {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	args := append(gitLongPathArgs(), "-C", worktree, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "--no-empty-directory", "-z")
	out, err := config.HideWindow(projectGitCommand(ctx, args...)).Output()
	if err != nil {
		return fmt.Errorf("cannot verify ignored worktree files: %w", err)
	}
	remainingEntries, remainingBytes := 2000, int64(64*1024*1024)
	for _, raw := range bytes.Split(out, []byte{0}) {
		rel := strings.TrimSuffix(string(raw), "/")
		if rel == "" {
			continue
		}
		if !isSafeRepoRelativePath(filepath.ToSlash(rel)) {
			return fmt.Errorf("unsafe ignored path: %q", rel)
		}
		err := filepath.WalkDir(filepath.Join(worktree, filepath.FromSlash(rel)), func(path string, entry fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			remainingEntries--
			if remainingEntries < 0 {
				return fmt.Errorf("ignored-file verification budget exceeded")
			}
			if entry.Type()&os.ModeSymlink != 0 {
				return nil
			}
			if entry.IsDir() {
				// Dependency/cache directories can be regenerated; never skip arbitrary output folders.
				switch entry.Name() {
				case "node_modules", ".venv", "__pycache__":
					return filepath.SkipDir
				}
				return nil
			}
			relative, err := filepath.Rel(worktree, path)
			if err != nil {
				return err
			}
			other := filepath.Join(main, relative)
			info, err := entry.Info()
			if err != nil {
				return err
			}
			otherInfo, err := os.Lstat(other)
			if err != nil || !info.Mode().IsRegular() || !otherInfo.Mode().IsRegular() || info.Size() != otherInfo.Size() {
				return fmt.Errorf("%w: ignored file %q has no identical copy in the main checkout", ErrWorktreeDirty, relative)
			}
			for _, pair := range [][2]string{{path, worktree}, {other, main}} {
				resolved, err := filepath.EvalSymlinks(pair[0])
				if err != nil || !isPathAncestorOrEqual(config.CanonicalizePath(pair[1]), config.CanonicalizePath(resolved)) {
					return fmt.Errorf("cannot safely verify ignored file %q", relative)
				}
			}
			remainingBytes -= info.Size() * 2
			if remainingBytes < 0 {
				return fmt.Errorf("ignored-file verification byte budget exceeded")
			}
			a, err := readComparedFile(path, info.Size())
			if err != nil {
				return err
			}
			b, err := readComparedFile(other, info.Size())
			if err != nil {
				return err
			}
			if !bytes.Equal(a, b) {
				return fmt.Errorf("%w: ignored file %q differs from the main checkout", ErrWorktreeDirty, relative)
			}
			return nil
		})
		if err != nil {
			return fmt.Errorf("ignored-file removal check: %w", err)
		}
	}
	return ctx.Err()
}

func readComparedFile(path string, size int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, size+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) != size {
		return nil, fmt.Errorf("ignored file changed during verification: %s", path)
	}
	return data, nil
}

// Pin detached commits before removing their last checkout, including forced removal.
func preserveDetachedWorktreeHead(ctx context.Context, repo, worktree, listedHead string) (*PreservedBranch, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, err := config.HideWindow(projectGitCommand(ctx, "-C", worktree, "rev-parse", "--verify", "HEAD")).Output()
	head := strings.TrimSpace(string(out))
	if err != nil {
		if _, statErr := os.Lstat(worktree); !os.IsNotExist(statErr) || listedHead == "" {
			return nil, fmt.Errorf("cannot read detached HEAD: %w", err)
		}
		head = listedHead
	}
	out, err = config.HideWindow(projectGitCommand(ctx, "-C", repo, "for-each-ref", "--contains="+head, "--format=%(refname)", "refs/heads", "refs/tags", "refs/remotes")).Output()
	if err != nil {
		return nil, fmt.Errorf("cannot verify detached commit references: %w", err)
	}
	if len(bytes.TrimSpace(out)) > 0 {
		return nil, nil
	}
	branch := "tako-recovery/detached-" + uuid.NewString()
	if err := config.HideWindow(projectGitCommand(ctx, "-C", repo, "update-ref", "refs/heads/"+branch, head, "")).Run(); err != nil {
		return nil, fmt.Errorf("cannot preserve detached HEAD; removal cancelled: %w", err)
	}
	return &PreservedBranch{Branch: branch, Head: head}, nil
}
