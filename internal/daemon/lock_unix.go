//go:build !windows && !linux

package daemon

import (
	"fmt"
	"os"
	"path/filepath"
)

type InstanceLock struct {
	path string
}

func AcquireInstanceLock() (*InstanceLock, error) {
	p := filepath.Join(os.TempDir(), "tako-daemon.lock")
	f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, fmt.Errorf("another Tako daemon instance may be running: %w", err)
	}
	_ = f.Close()
	return &InstanceLock{path: p}, nil
}

func (l *InstanceLock) Release() {
	if l != nil && l.path != "" {
		_ = os.Remove(l.path)
	}
}
