//go:build !windows && !linux

package daemon

import (
	"errors"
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
		if errors.Is(err, os.ErrExist) {
			return nil, fmt.Errorf("%w: %v", ErrAlreadyRunning, err)
		}
		return nil, fmt.Errorf("create daemon lock: %w", err)
	}
	_ = f.Close()
	return &InstanceLock{path: p}, nil
}

func (l *InstanceLock) Release() {
	if l != nil && l.path != "" {
		_ = os.Remove(l.path)
	}
}
