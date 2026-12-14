//go:build !windows

package api

import (
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"github.com/google/uuid"
)

func recycleWorkspaceEntry(root *os.Root, name string) error {
	if err := checkWorkspaceMutationLinks(root, name); err != nil {
		return err
	}
	if runtime.GOOS == "linux" {
		if gio, err := exec.LookPath("gio"); err == nil {
			if err := exec.Command(gio, "trash", "--", filepath.Join(root.Name(), name)).Run(); err == nil {
				return nil
			}
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	base := filepath.Join(home, ".Trash")
	if runtime.GOOS != "darwin" {
		data := os.Getenv("XDG_DATA_HOME")
		if data == "" {
			data = filepath.Join(home, ".local", "share")
		}
		base = filepath.Join(data, "Trash", "files")
	}
	if err := os.MkdirAll(base, 0o700); err != nil {
		return err
	}
	id := filepath.Base(name) + "-" + uuid.NewString()
	if runtime.GOOS != "darwin" {
		info := filepath.Join(filepath.Dir(base), "info")
		if err := os.MkdirAll(info, 0o700); err != nil {
			return err
		}
		content := fmt.Sprintf("[Trash Info]\nPath=%s\nDeletionDate=%s\n", url.PathEscape(filepath.Join(root.Name(), name)), time.Now().Format("2006-01-02T15:04:05"))
		if err := os.WriteFile(filepath.Join(info, id+".trashinfo"), []byte(content), 0o600); err != nil {
			return err
		}
		defer func() {
			if _, err := os.Stat(filepath.Join(base, id)); err != nil {
				_ = os.Remove(filepath.Join(info, id+".trashinfo"))
			}
		}()
	}
	return os.Rename(filepath.Join(root.Name(), name), filepath.Join(base, id))
}
