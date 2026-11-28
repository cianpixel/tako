//go:build !windows

package accounts

func resolveWindowsHookExePath(exePath string) string {
	return exePath
}
