//go:build !windows

package providers

import "os"

// ReadAntigravityKeyringToken is a no-op stub on non-Windows platforms.
func ReadAntigravityKeyringToken() ([]byte, error) {
	return nil, os.ErrNotExist
}

// WriteAntigravityKeyringToken is a no-op stub on non-Windows platforms.
func WriteAntigravityKeyringToken(_ []byte) error {
	return nil
}

// DeleteAntigravityKeyringToken is a no-op stub on non-Windows platforms.
func DeleteAntigravityKeyringToken() error {
	return nil
}
