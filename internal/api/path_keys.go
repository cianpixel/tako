package api

import (
	"runtime"
	"strings"
)

func filesystemKey(path string) string {
	if runtime.GOOS == "windows" {
		return strings.ToLower(path)
	}
	return path
}
