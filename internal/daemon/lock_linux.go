package daemon

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"

	"github.com/cianpixel/tako/internal/config"
)

type InstanceLock struct {
	file *os.File
}

func AcquireInstanceLock() (*InstanceLock, error) {
	paths, err := config.DefaultPaths()
	if err != nil {
		return nil, err
	}
	file, err := os.OpenFile(filepath.Join(paths.DataDir, "daemon.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open daemon lock: %w", err)
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = file.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN) {
			return nil, fmt.Errorf("%w: %v", ErrAlreadyRunning, err)
		}
		return nil, fmt.Errorf("lock daemon: %w", err)
	}
	return &InstanceLock{file: file}, nil
}

func (l *InstanceLock) Release() {
	if l != nil && l.file != nil {
		_ = l.file.Close()
		l.file = nil
	}
}
