package projects

import (
	"context"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

func parseWSLPath(path string) (distro, linuxPath string, ok bool) {
	normalized := strings.ReplaceAll(path, `\`, "/")
	for _, prefix := range []string{"//wsl.localhost/", "//wsl$/"} {
		if !strings.HasPrefix(strings.ToLower(normalized), prefix) {
			continue
		}
		rest := normalized[len(prefix):]
		parts := strings.SplitN(rest, "/", 2)
		if parts[0] == "" || strings.ContainsAny(parts[0], "\x00\r\n") {
			return "", "", false
		}
		linuxPath = "/"
		if len(parts) == 2 {
			linuxPath += parts[1]
		}
		return parts[0], linuxPath, true
	}
	return "", "", false
}

func createWSLSharedLink(ctx context.Context, distro, src, dst string) error {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	return config.HideWindow(exec.CommandContext(ctx, "wsl.exe", "--distribution", distro, "--exec", "ln", "-s", "--", src, dst)).Run()
}

func wslHostPath(repo, path string) string {
	distro, _, ok := parseWSLPath(repo)
	if !ok || !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return path
	}
	return `\\wsl.localhost\` + distro + strings.ReplaceAll(path, "/", `\`)
}

func projectGitCommand(ctx context.Context, args ...string) *exec.Cmd {
	if runtime.GOOS == "windows" {
		for i, arg := range args {
			if arg != "-C" || i+1 >= len(args) {
				continue
			}
			if distro, _, ok := parseWSLPath(args[i+1]); ok {
				translated := make([]string, len(args))
				for i, value := range args {
					if d, path, yes := parseWSLPath(value); yes && strings.EqualFold(d, distro) {
						translated[i] = path
					} else {
						translated[i] = value
					}
				}
				return exec.CommandContext(ctx, "wsl.exe", append([]string{"--distribution", distro, "--exec", "git"}, translated...)...)
			}
		}
	}
	return exec.CommandContext(ctx, "git", args...)
}
