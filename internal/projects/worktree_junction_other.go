//go:build !windows

package projects

import "os"

func createWorktreeJunction(src, dst string) error { return os.ErrPermission }
