package projects

import (
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

type WorktreeCopyReport struct {
	CopiedBytes   int64    `json:"copied_bytes"`
	CopiedEntries int      `json:"copied_entries"`
	Skipped       []string `json:"skipped,omitempty"`
}

type worktreeCopyItem struct {
	source, relative string
	mode             fs.FileMode
	size             int64
	dir              bool
}

func applyWorktreeMaterializedPaths(ctx context.Context, repo, target string, settings WorktreeSettings) (*WorktreeCopyReport, []string) {
	ctx, cancel := context.WithTimeout(ctx, time.Duration(settings.CopyTimeoutSeconds)*time.Second)
	defer cancel()
	report := &WorktreeCopyReport{}
	warnings := []string{}
	warn := func(path string, err error) {
		report.Skipped = append(report.Skipped, path)
		if len(warnings) < 10 {
			warnings = append(warnings, fmt.Sprintf("Could not fully materialize %s: %v", path, err))
		}
	}
	shared := make(map[string]bool)
	for _, rel := range resolveWorktreeSharedDirectories(ctx, repo) {
		src, dst := filepath.Join(repo, filepath.FromSlash(rel)), filepath.Join(target, filepath.FromSlash(rel))
		if _, err := os.Lstat(dst); err == nil {
			continue
		}
		if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
			warn(rel, err)
			continue
		}
		if err := linkWorktreeSharedDir(ctx, src, dst); err != nil {
			warn(rel, err)
		} else {
			shared[rel] = true
		}
	}
	remainingBytes, remainingEntries := settings.CopyMaxBytes, settings.CopyMaxEntries
	sizingEntries := settings.CopyMaxEntries * 5
	for _, rel := range ResolveWorktreeIncludePaths(ctx, repo) {
		if shared[rel] {
			continue
		}
		src, dst := filepath.Join(repo, filepath.FromSlash(rel)), filepath.Join(target, filepath.FromSlash(rel))
		if _, err := os.Lstat(dst); err == nil {
			continue
		}
		items, bytes, err := measureWorktreeCopy(ctx, repo, src, remainingBytes, remainingEntries, &sizingEntries)
		if err != nil {
			warn(rel, err)
			continue
		}
		remainingBytes -= bytes
		remainingEntries -= len(items)
		if err := stageWorktreeCopy(ctx, repo, target, src, dst, items); err != nil {
			warn(rel, err)
			continue
		}
		report.CopiedBytes += bytes
		report.CopiedEntries += len(items)
	}
	return report, warnings
}

func measureWorktreeCopy(ctx context.Context, repo, src string, maxBytes int64, maxEntries int, sizing *int) ([]worktreeCopyItem, int64, error) {
	var items []worktreeCopyItem
	var bytes int64
	err := filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		*sizing--
		if *sizing < 0 {
			return fmt.Errorf("copy sizing limit exceeded")
		}
		if len(items) >= maxEntries {
			return fmt.Errorf("copy entry limit exceeded")
		}
		if strings.EqualFold(d.Name(), ".git") || d.Type()&os.ModeSymlink != 0 {
			return fmt.Errorf("Git metadata and symlinks are not copied")
		}
		resolved, err := filepath.EvalSymlinks(path)
		if err != nil {
			return err
		}
		if !isPathAncestorOrEqual(config.CanonicalizePath(repo), config.CanonicalizePath(resolved)) {
			return fmt.Errorf("copy source escapes the repository")
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if !info.IsDir() && !info.Mode().IsRegular() {
			return fmt.Errorf("unsupported copy source")
		}
		if !info.IsDir() {
			bytes += info.Size()
			if bytes > maxBytes {
				return fmt.Errorf("copy byte limit exceeded")
			}
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		items = append(items, worktreeCopyItem{source: path, relative: rel, mode: info.Mode().Perm(), size: info.Size(), dir: info.IsDir()})
		return nil
	})
	return items, bytes, err
}

func stageWorktreeCopy(ctx context.Context, repo, target, src, dst string, items []worktreeCopyItem) error {
	stage, err := os.MkdirTemp(target, ".tako-copy-")
	if err != nil {
		return err
	}
	// stage is a fresh directory under this checkout, never a caller-supplied delete target.
	defer os.RemoveAll(stage)
	payload := filepath.Join(stage, "entry")
	for _, item := range items {
		if err := ctx.Err(); err != nil {
			return err
		}
		resolved, err := filepath.EvalSymlinks(item.source)
		if err != nil {
			return err
		}
		if !isPathAncestorOrEqual(config.CanonicalizePath(repo), config.CanonicalizePath(resolved)) {
			return fmt.Errorf("copy source changed ownership")
		}
		path := filepath.Join(payload, item.relative)
		if item.dir {
			if err := os.MkdirAll(path, item.mode|0700); err != nil {
				return err
			}
			continue
		}
		if err := copyWorktreeFile(ctx, item.source, path, item.size, item.mode|0200); err != nil {
			return err
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return err
	}
	resolved, err := filepath.EvalSymlinks(filepath.Dir(dst))
	if err != nil {
		return err
	}
	if !isPathAncestorOrEqual(config.CanonicalizePath(target), config.CanonicalizePath(resolved)) {
		return fmt.Errorf("copy destination escapes checkout")
	}
	if _, err := os.Lstat(dst); !os.IsNotExist(err) {
		return fmt.Errorf("copy destination already exists or cannot be checked")
	}
	if len(items) == 0 {
		return nil
	}
	if items[0].dir {
		if err := os.Rename(payload, dst); err != nil {
			return err
		}
		for i := len(items) - 1; i >= 0; i-- {
			if err := os.Chmod(filepath.Join(dst, items[i].relative), items[i].mode); err != nil {
				return fmt.Errorf("entry copied but permissions could not be restored: %w", err)
			}
		}
		return nil
	}
	// Hard-link publication refuses an existing file, including a concurrent Git checkout.
	if err := os.Link(payload, dst); err == nil {
		if err := os.Remove(payload); err != nil {
			return err
		}
		return os.Chmod(dst, items[0].mode)
	}
	return copyWorktreeFile(ctx, payload, dst, items[0].size, items[0].mode)
}

func copyWorktreeFile(ctx context.Context, src, dst string, size int64, mode fs.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	before, err := in.Stat()
	if err != nil {
		return err
	}
	if !before.Mode().IsRegular() || before.Size() != size {
		return fmt.Errorf("copy source changed before materialization")
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode|0200)
	if err != nil {
		return err
	}
	defer out.Close()
	owned, err := out.Stat()
	if err != nil {
		return err
	}
	complete := false
	defer func() {
		if !complete {
			out.Close()
			if current, err := os.Lstat(dst); err == nil && os.SameFile(owned, current) {
				_ = os.Remove(dst)
			}
		}
	}()
	reader := io.LimitReader(in, size+1)
	buf := make([]byte, 64*1024)
	var copied int64
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		n, readErr := reader.Read(buf)
		copied += int64(n)
		if copied > size {
			return fmt.Errorf("copy source grew during materialization")
		}
		if n > 0 {
			if _, err := out.Write(buf[:n]); err != nil {
				return err
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return readErr
		}
	}
	if copied != size {
		return fmt.Errorf("copy source changed size")
	}
	after, err := in.Stat()
	if err != nil {
		return err
	}
	if after.Size() != size || !after.ModTime().Equal(before.ModTime()) {
		return fmt.Errorf("copy source changed during materialization")
	}
	if err := out.Close(); err != nil {
		return err
	}
	if err := os.Chmod(dst, mode); err != nil {
		return err
	}
	complete = true
	return nil
}
