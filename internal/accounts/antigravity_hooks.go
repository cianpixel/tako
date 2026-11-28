package accounts

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const antigravityHookBundleName = "tako-status"

type antigravityHookEventSpec struct {
	EventName       string
	IsToolEvent     bool
	WrapperFileName string
}

var antigravityManagedHookEvents = []antigravityHookEventSpec{
	{EventName: "PreInvocation", IsToolEvent: false, WrapperFileName: "antigravity-pre-invocation.cmd"},
	{EventName: "PostInvocation", IsToolEvent: false, WrapperFileName: "antigravity-post-invocation.cmd"},
	{EventName: "Stop", IsToolEvent: false, WrapperFileName: "antigravity-stop.cmd"},
	{EventName: "PreToolUse", IsToolEvent: true, WrapperFileName: "antigravity-pre-tool-use.cmd"},
	{EventName: "PostToolUse", IsToolEvent: true, WrapperFileName: "antigravity-post-tool-use.cmd"},
}

func antigravityHooksConfigPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return "", fmt.Errorf("resolve user home dir: %w", err)
	}
	return filepath.Join(home, ".gemini", "config", "hooks.json"), nil
}

// EnsureAntigravityHookScripts writes the core Antigravity hook forwarder script and
// per-event wrapper scripts inside <dataDir>/hooks/ and returns a map of eventName -> command.
func EnsureAntigravityHookScripts(dataDir string) (map[string]string, error) {
	hooksDir := filepath.Join(dataDir, "hooks")
	if err := os.MkdirAll(hooksDir, 0o700); err != nil {
		return nil, err
	}

	commands := make(map[string]string, len(antigravityManagedHookEvents))

	if runtime.GOOS == "windows" {
		// Prefer invoking the native Windows GUI binary (tako.exe) directly so Windows
		// NEVER flashes a black cmd.exe console window when agy fires hooks.
		if exePath, exeErr := os.Executable(); exeErr == nil && strings.TrimSpace(exePath) != "" {
			cleanExe := filepath.Clean(exePath)
			lowerExe := strings.ToLower(cleanExe)
			if strings.HasSuffix(lowerExe, ".exe") && !strings.Contains(lowerExe, `\go-build`) && !strings.Contains(lowerExe, `\temp\`) {
				resolved := resolveWindowsHookExePath(cleanExe)
				if strings.Contains(resolved, " ") {
					resolved = `"` + resolved + `"`
				}
				for _, ev := range antigravityManagedHookEvents {
					commands[ev.EventName] = fmt.Sprintf("%s hook --agy-event %s", resolved, ev.EventName)
				}
				return commands, nil
			}
		}

		corePath := filepath.Join(hooksDir, "antigravity-hook.cmd")
		// Antigravity stdout contract:
		// - Stop must emit {"decision":""} so agy is never blocked.
		// - PreToolUse must emit empty stdout (any JSON, even {}, overrides agy's reviewer).
		// - All other events emit {}.
		coreContent := "@echo off\r\n" +
			"setlocal DisableDelayedExpansion\r\n" +
			"if /I \"%TAKO_AGY_EVENT%\"==\"Stop\" (\r\n" +
			"  echo {\"decision\":\"\"}\r\n" +
			") else if /I not \"%TAKO_AGY_EVENT%\"==\"PreToolUse\" (\r\n" +
			"  echo {}\r\n" +
			")\r\n" +
			"if \"%TAKO_HOOK_URL%\"==\"\" exit /b 0\r\n" +
			"if \"%TAKO_TERMINAL_ID%\"==\"\" exit /b 0\r\n" +
			"set \"TAKO_AUTH=%TAKO_HOOK_AUTH%\"\r\n" +
			"if \"%TAKO_AUTH%\"==\"\" set \"TAKO_AUTH=%TAKO_HOOK_TOKEN%\"\r\n" +
			"\"%SystemRoot%\\System32\\curl.exe\" -sS -X POST \"%TAKO_HOOK_URL%\" --connect-timeout 0.5 --max-time 1.5 -H \"Content-Type: application/json\" -H \"Authorization: Bearer %TAKO_AUTH%\" -H \"X-Tako-Terminal-Id: %TAKO_TERMINAL_ID%\" -H \"X-Tako-Hook-Event: %TAKO_AGY_EVENT%\" --data-binary @- >nul 2>&1\r\n" +
			"exit /b 0\r\n"
		if existing, err := os.ReadFile(corePath); err != nil || string(existing) != coreContent {
			if err := writeFileAtomic(corePath, []byte(coreContent), 0o700); err != nil {
				return nil, err
			}
		}

		for _, ev := range antigravityManagedHookEvents {
			wrapperPath := filepath.Join(hooksDir, ev.WrapperFileName)
			wrapperContent := "@echo off\r\n" +
				"setlocal DisableDelayedExpansion\r\n" +
				"set \"TAKO_AGY_EVENT=" + ev.EventName + "\"\r\n" +
				"call \"%~dp0antigravity-hook.cmd\"\r\n" +
				"exit /b 0\r\n"
			if existing, err := os.ReadFile(wrapperPath); err != nil || string(existing) != wrapperContent {
				if err := writeFileAtomic(wrapperPath, []byte(wrapperContent), 0o700); err != nil {
					return nil, err
				}
			}
			clean := filepath.Clean(wrapperPath)
			if strings.Contains(clean, " ") {
				commands[ev.EventName] = `"` + clean + `"`
			} else {
				commands[ev.EventName] = clean
			}
		}
		return commands, nil
	}

	corePath := filepath.Join(hooksDir, "antigravity-hook.sh")
	coreContent := "#!/bin/sh\n" +
		"case \"$TAKO_AGY_EVENT\" in\n" +
		"  Stop)\n" +
		"    printf '{\"decision\":\"\"}\\n'\n" +
		"    ;;\n" +
		"  PreToolUse)\n" +
		"    ;;\n" +
		"  *)\n" +
		"    printf '{}\\n'\n" +
		"    ;;\n" +
		"esac\n" +
		"[ -n \"$TAKO_HOOK_URL\" ] && [ -n \"$TAKO_TERMINAL_ID\" ] || exit 0\n" +
		"TAKO_AUTH=\"${TAKO_HOOK_AUTH:-$TAKO_HOOK_TOKEN}\"\n" +
		"curl -sS -X POST \"$TAKO_HOOK_URL\" --connect-timeout 0.5 --max-time 1.5 -H \"Content-Type: application/json\" -H \"Authorization: Bearer $TAKO_AUTH\" -H \"X-Tako-Terminal-Id: $TAKO_TERMINAL_ID\" -H \"X-Tako-Hook-Event: $TAKO_AGY_EVENT\" --data-binary @- >/dev/null 2>&1\n" +
		"exit 0\n"
	if existing, err := os.ReadFile(corePath); err != nil || string(existing) != coreContent {
		if err := writeFileAtomic(corePath, []byte(coreContent), 0o700); err != nil {
			return nil, err
		}
	}
	for _, ev := range antigravityManagedHookEvents {
		commands[ev.EventName] = fmt.Sprintf("/bin/sh -c 'TAKO_AGY_EVENT=%s exec \"%s\"'", ev.EventName, corePath)
	}
	return commands, nil
}

// InstallAntigravityHooks safely merges Tako's "tako-status" hook bundle into
// ~/.gemini/config/hooks.json without touching any other user or tool bundles.
func InstallAntigravityHooks(dataDir string) error {
	commands, err := EnsureAntigravityHookScripts(dataDir)
	if err != nil {
		return err
	}
	hooksPath, err := antigravityHooksConfigPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(hooksPath), 0o700); err != nil {
		return err
	}

	root := make(map[string]any)
	if raw, rerr := os.ReadFile(hooksPath); rerr == nil {
		if len(strings.TrimSpace(string(raw))) > 0 {
			if uerr := json.Unmarshal(raw, &root); uerr != nil {
				return fmt.Errorf("parse Antigravity hooks.json: %w", uerr)
			}
		}
	} else if !os.IsNotExist(rerr) {
		return fmt.Errorf("read Antigravity hooks.json: %w", rerr)
	}
	if root == nil {
		root = make(map[string]any)
	}

	bundle := make(map[string]any, len(antigravityManagedHookEvents))
	for _, ev := range antigravityManagedHookEvents {
		cmd := commands[ev.EventName]
		if ev.IsToolEvent {
			bundle[ev.EventName] = []any{
				map[string]any{
					"matcher": "*",
					"hooks": []any{
						map[string]any{
							"type":    "command",
							"command": cmd,
							"timeout": 10,
						},
					},
				},
			}
		} else {
			bundle[ev.EventName] = []any{
				map[string]any{
					"type":    "command",
					"command": cmd,
					"timeout": 10,
				},
			}
		}
	}

	root[antigravityHookBundleName] = bundle
	encoded, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return err
	}
	encoded = append(encoded, '\n')
	if existing, rerr := os.ReadFile(hooksPath); rerr == nil && string(existing) == string(encoded) {
		return nil
	}
	return writeFileAtomic(hooksPath, encoded, 0o600)
}

// UninstallAntigravityHooks removes only Tako's "tako-status" bundle from
// ~/.gemini/config/hooks.json while preserving all other bundles.
func UninstallAntigravityHooks() error {
	hooksPath, err := antigravityHooksConfigPath()
	if err != nil {
		return err
	}
	raw, err := os.ReadFile(hooksPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return nil
	}
	var root map[string]any
	if err := json.Unmarshal(raw, &root); err != nil || root == nil {
		return nil
	}
	if _, exists := root[antigravityHookBundleName]; !exists {
		return nil
	}
	delete(root, antigravityHookBundleName)
	encoded, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return err
	}
	encoded = append(encoded, '\n')
	return writeFileAtomic(hooksPath, encoded, 0o600)
}
