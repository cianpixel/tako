package terminal

import (
	"os"
	"strings"
)

// terminalEnvironment describes Tako's renderer rather than the terminal that
// launched the daemon. KITTY_WINDOW_ID=0 advertises the Kitty graphics support
// implemented by our image addon, while TERM_PROGRAM retains Tako's identity.
// Codex ignores TERM's SIXEL capability when TERM_PROGRAM is unrecognized; its
// Windows SIXEL preview also needs pixel metrics unavailable through ConPTY.
func terminalEnvironment(env []string) []string {
	if len(env) == 0 {
		env = os.Environ()
	}
	result := make([]string, 0, len(env)+3)
	for _, entry := range env {
		key, _, _ := strings.Cut(entry, "=")
		switch strings.ToUpper(key) {
		case "TERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "COLORTERM",
			"KITTY_WINDOW_ID", "KITTY_PID", "WEZTERM_EXECUTABLE", "WEZTERM_VERSION",
			"ORCA_IMAGE_PROTOCOL":
			continue
		}
		result = append(result, entry)
	}
	return append(result, "TERM=xterm-256color", "TERM_PROGRAM=Tako", "COLORTERM=truecolor", "KITTY_WINDOW_ID=0")
}
