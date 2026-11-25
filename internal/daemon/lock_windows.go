//go:build windows

package daemon

import (
	"fmt"

	"golang.org/x/sys/windows"
)

type InstanceLock struct {
	handle windows.Handle
}

func AcquireInstanceLock() (*InstanceLock, error) {
	name, err := windows.UTF16PtrFromString(`Local\TakoDaemonSingleInstance`)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateMutex(nil, true, name)
	if err != nil {
		if err == windows.ERROR_ALREADY_EXISTS {
			if h != 0 {
				windows.CloseHandle(h)
			}
			return nil, fmt.Errorf("another Tako daemon instance is already running")
		}
		return nil, fmt.Errorf("CreateMutex: %w", err)
	}
	return &InstanceLock{handle: h}, nil
}

func (l *InstanceLock) Release() {
	if l != nil && l.handle != 0 {
		windows.CloseHandle(l.handle)
		l.handle = 0
	}
}
