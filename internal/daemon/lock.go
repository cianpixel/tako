package daemon

import "errors"

// ErrAlreadyRunning means another process holds this profile's daemon lock.
var ErrAlreadyRunning = errors.New("another Tako daemon instance may be running")
