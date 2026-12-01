//go:build !windows && !linux && !darwin

package api

import (
	"errors"
	"io/fs"
	"os"
)

func renameWorkspaceEntry(root *os.Root, source, target string) error {
	if _, err := root.Lstat(target); err == nil {
		return fs.ErrExist
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return root.Rename(source, target)
}
