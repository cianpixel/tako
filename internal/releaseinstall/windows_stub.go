//go:build !windows

package releaseinstall

import "fmt"

func UpdateWindows() error { return fmt.Errorf("Windows update is unavailable on this platform") }
