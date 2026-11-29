package terminal

import (
	"reflect"
	"testing"
)

func TestTerminalEnvironmentReplacesInheritedGraphicsCapabilities(t *testing.T) {
	inherited := []string{
		"PATH=C:\\tools", "CODEX_HOME=C:\\account", "TAKO_HOOK_URL=http://localhost",
		"Term=xterm-kitty", "TERM_PROGRAM=Orca", "TERM_PROGRAM_VERSION=9",
		"KITTY_WINDOW_ID=987", "KITTY_PID=123", "WEZTERM_EXECUTABLE=wezterm",
		"WEZTERM_VERSION=1", "ORCA_IMAGE_PROTOCOL=kitty", "COLORTERM=24bit",
	}
	original := append([]string(nil), inherited...)
	want := []string{
		"PATH=C:\\tools", "CODEX_HOME=C:\\account", "TAKO_HOOK_URL=http://localhost",
		"TERM=xterm-256color", "TERM_PROGRAM=Tako", "COLORTERM=truecolor", "KITTY_WINDOW_ID=0",
	}
	if got := terminalEnvironment(inherited); !reflect.DeepEqual(got, want) {
		t.Fatalf("terminal environment = %q, want %q", got, want)
	}
	if !reflect.DeepEqual(inherited, original) {
		t.Fatal("caller environment was modified")
	}
}

func TestTerminalEnvironmentInheritsWhenNotProvided(t *testing.T) {
	t.Setenv("TAKO_TEST_INHERITED", "present")
	for _, entry := range terminalEnvironment(nil) {
		if entry == "TAKO_TEST_INHERITED=present" {
			return
		}
	}
	t.Fatal("default environment was not inherited")
}
