package api

import (
	"archive/tar"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
)

const explorerStagingPrefix = ".tako-operation-"

func isExplorerStagingPath(name string) bool {
	for _, part := range strings.Split(filepath.ToSlash(name), "/") {
		if strings.HasPrefix(part, explorerStagingPrefix) {
			return true
		}
	}
	return false
}

type workspaceSnapshot struct {
	Exists  bool
	Archive string
	Digest  string
	Bytes   int64
}

type contextFileReader struct {
	context.Context
	io.Reader
}

func (r contextFileReader) Read(buffer []byte) (int, error) {
	if err := r.Context.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(buffer)
}

func snapshotWorkspacePath(ctx context.Context, root *os.Root, name, storage string) (snapshot workspaceSnapshot, err error) {
	if _, err := root.Lstat(name); errors.Is(err, fs.ErrNotExist) {
		return workspaceSnapshot{}, nil
	} else if err != nil {
		return snapshot, err
	}
	snapshot.Exists = true
	var archive *os.File
	var writer *tar.Writer
	if storage != "" {
		archive, err = os.CreateTemp(storage, "entry-*.tar")
		if err != nil {
			return snapshot, err
		}
		snapshot.Archive = archive.Name()
		writer = tar.NewWriter(archive)
		defer func() {
			err = errors.Join(err, writer.Close(), archive.Close())
			if err != nil {
				_ = os.Remove(snapshot.Archive)
			}
		}()
	}
	digest := sha256.New()
	err = fs.WalkDir(root.FS(), filepath.ToSlash(name), func(entryPath string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		info, err := root.Lstat(filepath.FromSlash(entryPath))
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(name, filepath.FromSlash(entryPath))
		if err != nil {
			return err
		}
		var link string
		if info.Mode()&os.ModeSymlink != 0 {
			link, err = root.Readlink(filepath.FromSlash(entryPath))
			if err != nil {
				return err
			}
		} else if !info.IsDir() && !info.Mode().IsRegular() {
			return fmt.Errorf("unsupported file type: %s", entryPath)
		}
		size := info.Size()
		if !info.Mode().IsRegular() {
			size = 0
		}
		fmt.Fprintf(digest, "%q:%o:%d:%q\n", filepath.ToSlash(rel), info.Mode(), size, link)
		if writer != nil {
			header, err := tar.FileInfoHeader(info, link)
			if err != nil {
				return err
			}
			header.Name = path.Join("entry", filepath.ToSlash(rel))
			if err := writer.WriteHeader(header); err != nil {
				return err
			}
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		file, err := root.Open(filepath.FromSlash(entryPath))
		if err != nil {
			return err
		}
		var destination io.Writer = digest
		if writer != nil {
			destination = io.MultiWriter(digest, writer)
		}
		n, copyErr := io.Copy(destination, contextFileReader{ctx, file})
		snapshot.Bytes += n
		return errors.Join(copyErr, file.Close())
	})
	snapshot.Digest = hex.EncodeToString(digest.Sum(nil))
	return snapshot, err
}

func snapshotsEqual(a, b workspaceSnapshot) bool {
	return a.Exists == b.Exists && (!a.Exists || a.Digest == b.Digest)
}

func stageWorkspaceSnapshot(ctx context.Context, root *os.Root, target string, snapshot workspaceSnapshot) (stage string, err error) {
	if !snapshot.Exists {
		return "", nil
	}
	parent := filepath.Dir(target)
	if info, err := root.Stat(parent); err != nil || !info.IsDir() {
		return "", fmt.Errorf("parent folder is unavailable: %s", parent)
	}
	stage = filepath.Join(parent, explorerStagingPrefix+uuid.NewString())
	file, err := os.Open(snapshot.Archive)
	if err != nil {
		return "", err
	}
	defer file.Close()
	defer func() {
		if err != nil && stage != "" {
			_ = root.RemoveAll(stage)
		}
	}()
	reader := tar.NewReader(contextFileReader{ctx, file})
	var directories []*tar.Header
	for {
		header, nextErr := reader.Next()
		if errors.Is(nextErr, io.EOF) {
			break
		}
		if nextErr != nil {
			return stage, nextErr
		}
		if header.Name != "entry" && !strings.HasPrefix(header.Name, "entry/") {
			return stage, errors.New("invalid history archive")
		}
		rel := strings.TrimPrefix(header.Name, "entry")
		rel = strings.TrimPrefix(rel, "/")
		if rel != "" && (!fs.ValidPath(rel) || !filepath.IsLocal(filepath.FromSlash(rel))) {
			return stage, errors.New("invalid history archive path")
		}
		name := stage
		if rel != "" {
			name = filepath.Join(stage, filepath.FromSlash(rel))
		}
		switch header.Typeflag {
		case tar.TypeDir:
			if err := root.Mkdir(name, 0o755); err != nil {
				return stage, err
			}
			copy := *header
			copy.Name = name
			directories = append(directories, &copy)
		case tar.TypeReg, tar.TypeRegA:
			output, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, os.FileMode(header.Mode).Perm())
			if err != nil {
				return stage, err
			}
			_, copyErr := io.Copy(output, reader)
			if err := errors.Join(copyErr, output.Close()); err != nil {
				return stage, err
			}
			_ = root.Chtimes(name, header.ModTime, header.ModTime)
		case tar.TypeSymlink:
			if err := root.Symlink(header.Linkname, name); err != nil {
				return stage, err
			}
		default:
			return stage, errors.New("unsupported history archive entry")
		}
	}
	for i := len(directories) - 1; i >= 0; i-- {
		header := directories[i]
		_ = root.Chmod(header.Name, os.FileMode(header.Mode).Perm())
		_ = root.Chtimes(header.Name, header.ModTime, header.ModTime)
	}
	return stage, nil
}

// Restore uses private sibling stages and non-replacing renames. Originals remain
// available if another process creates a conflicting path during the operation.
func restoreWorkspaceStates(ctx context.Context, root *os.Root, expected, desired map[string]workspaceSnapshot) error {
	for name, state := range expected {
		if err := checkWorkspaceMutationLinks(root, name); err != nil {
			return err
		}
		current, err := snapshotWorkspacePath(ctx, root, name, "")
		if err != nil {
			return err
		}
		if !snapshotsEqual(current, state) {
			return fmt.Errorf("%s changed since this operation; undo/redo was cancelled", name)
		}
	}
	stages := make(map[string]string)
	originals := make(map[string]string)
	committed := make(map[string]bool)
	clean := func() {
		for _, name := range stages {
			_ = root.RemoveAll(name)
		}
	}
	defer clean()
	for name, state := range desired {
		if err := checkWorkspaceMutationLinks(root, name); err != nil {
			return err
		}
		if !state.Exists {
			continue
		}
		stage, err := stageWorkspaceSnapshot(ctx, root, name, state)
		if err != nil {
			return err
		}
		stages[name] = stage
	}
	rollback := func(cause error) error {
		for name := range committed {
			// Keep edits made by an external process instead of destroying them during rollback.
			live, err := snapshotWorkspacePath(context.Background(), root, name, "")
			if err == nil && snapshotsEqual(live, desired[name]) {
				_ = root.RemoveAll(name)
			}
		}
		for name, original := range originals {
			if err := renameWorkspaceEntry(root, original, name); err != nil {
				cause = errors.Join(cause, fmt.Errorf("original preserved at %s: %w", original, err))
			}
		}
		return cause
	}
	for name, state := range expected {
		if !state.Exists {
			continue
		}
		stage := filepath.Join(filepath.Dir(name), explorerStagingPrefix+uuid.NewString())
		if err := renameWorkspaceEntry(root, name, stage); err != nil {
			return rollback(err)
		}
		originals[name] = stage
	}
	// Staging may take time. Recheck the captured originals before replacing anything.
	for name, original := range originals {
		live, err := snapshotWorkspacePath(ctx, root, original, "")
		if err != nil {
			return rollback(err)
		}
		if !snapshotsEqual(live, expected[name]) {
			return rollback(fmt.Errorf("%s changed while preparing undo/redo; operation cancelled", name))
		}
	}
	for name, stage := range stages {
		if err := renameWorkspaceEntry(root, stage, name); err != nil {
			return rollback(err)
		}
		delete(stages, name)
		committed[name] = true
	}
	var cleanupErr error
	for name, original := range originals {
		live, err := snapshotWorkspacePath(context.WithoutCancel(ctx), root, original, "")
		if err != nil || !snapshotsEqual(live, expected[name]) {
			cleanupErr = errors.Join(cleanupErr, fmt.Errorf("concurrent edits preserved at %s", original))
			continue
		}
		cleanupErr = errors.Join(cleanupErr, root.RemoveAll(original))
	}
	return cleanupErr
}
