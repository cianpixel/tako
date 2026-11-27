package accounts

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

var codexManagedHookEvents = []string{
	"SessionStart",
	"UserPromptSubmit",
	"PreToolUse",
	"PermissionRequest",
	"PostToolUse",
	"Stop",
	"Interrupt",
}

func isTakoHookCommand(cmd string) bool {
	lower := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(cmd), `\`, `/`))
	if strings.Contains(lower, "/tako/hooks/codex-hook.") {
		return true
	}
	return strings.Contains(lower, "tako") && (strings.Contains(lower, "--hook") || strings.HasSuffix(lower, " hook"))
}

// EnsureCodexHookScript writes a lightweight, permanent hook forwarder script inside Tako's
// data directory (e.g. %LOCALAPPDATA%\tako\hooks\codex-hook.cmd) and returns the command path
// for hooks.json. Because the path is stable, moving or rebuilding tako-desktop.exe never
// invalidates Codex's hook trust entry.
func EnsureCodexHookScript(dataDir string) (string, error) {
	hooksDir := filepath.Join(dataDir, "hooks")
	if err := os.MkdirAll(hooksDir, 0o700); err != nil {
		return "", err
	}
	if runtime.GOOS == "windows" {
		scriptPath := filepath.Join(hooksDir, "codex-hook.cmd")
		content := "@echo off\r\n" +
			"setlocal\r\n" +
			"if \"%TAKO_HOOK_URL%\"==\"\" exit /b 0\r\n" +
			"if \"%TAKO_TERMINAL_ID%\"==\"\" exit /b 0\r\n" +
			"\"%SystemRoot%\\System32\\curl.exe\" -sS -X POST \"%TAKO_HOOK_URL%\" --connect-timeout 0.5 --max-time 1.5 -H \"Content-Type: application/json\" -H \"Authorization: Bearer %TAKO_HOOK_TOKEN%\" -H \"X-Tako-Terminal-Id: %TAKO_TERMINAL_ID%\" --data-binary @- >nul 2>&1\r\n" +
			"exit /b 0\r\n"
		if existing, err := os.ReadFile(scriptPath); err != nil || string(existing) != content {
			if err := writeFileAtomic(scriptPath, []byte(content), 0o700); err != nil {
				return "", err
			}
		}
		return filepath.ToSlash(scriptPath), nil
	}

	scriptPath := filepath.Join(hooksDir, "codex-hook.sh")
	content := "#!/bin/sh\n" +
		"[ -n \"$TAKO_HOOK_URL\" ] && [ -n \"$TAKO_TERMINAL_ID\" ] || exit 0\n" +
		"curl -sS -X POST \"$TAKO_HOOK_URL\" --connect-timeout 0.5 --max-time 1.5 -H \"Content-Type: application/json\" -H \"Authorization: Bearer $TAKO_HOOK_TOKEN\" -H \"X-Tako-Terminal-Id: $TAKO_TERMINAL_ID\" --data-binary @- >/dev/null 2>&1\n" +
		"exit 0\n"
	if existing, err := os.ReadFile(scriptPath); err != nil || string(existing) != content {
		if err := writeFileAtomic(scriptPath, []byte(content), 0o700); err != nil {
			return "", err
		}
	}
	return scriptPath, nil
}

// InstallCodexHooks safely merges Tako's lifecycle hook command into <codexHome>/hooks.json
// without overwriting or removing any existing hooks installed by the user or other tools.
func InstallCodexHooks(codexHome, hookCommand string) error {
	codexHome = strings.TrimSpace(codexHome)
	hookCommand = strings.TrimSpace(hookCommand)
	if codexHome == "" || hookCommand == "" {
		return nil
	}
	if err := os.MkdirAll(codexHome, 0o700); err != nil {
		return err
	}

	hooksPath := filepath.Join(codexHome, "hooks.json")
	root := make(map[string]any)
	if raw, err := os.ReadFile(hooksPath); err == nil && len(strings.TrimSpace(string(raw))) > 0 {
		_ = json.Unmarshal(raw, &root)
	}

	hooksMap, ok := root["hooks"].(map[string]any)
	if !ok || hooksMap == nil {
		hooksMap = make(map[string]any)
	}

	changed := false
	for _, ev := range codexManagedHookEvents {
		var existingList []any
		if arr, ok := hooksMap[ev].([]any); ok {
			existingList = arr
		}

		// Keep all non-Tako hook entries intact; check if exact Tako command already exists
		filtered := make([]any, 0, len(existingList)+1)
		alreadyPresent := false
		for _, item := range existingList {
			obj, isObj := item.(map[string]any)
			if !isObj {
				filtered = append(filtered, item)
				continue
			}
			innerHooks, _ := obj["hooks"].([]any)
			isTakoGroup := false
			exactMatch := false
			for _, h := range innerHooks {
				hObj, _ := h.(map[string]any)
				cmdStr, _ := hObj["command"].(string)
				if isTakoHookCommand(cmdStr) {
					isTakoGroup = true
					if cmdStr == hookCommand {
						exactMatch = true
					}
				}
			}
			if isTakoGroup {
				if exactMatch && !alreadyPresent {
					alreadyPresent = true
					filtered = append(filtered, item)
				} else {
					changed = true
				}
				continue
			}
			filtered = append(filtered, item)
		}

		if !alreadyPresent {
			timeoutSec := 5
			if ev == "Interrupt" {
				timeoutSec = 3
			}
			filtered = append(filtered, map[string]any{
				"hooks": []any{
					map[string]any{
						"type":    "command",
						"command": hookCommand,
						"timeout": timeoutSec,
					},
				},
			})
			changed = true
		}
		hooksMap[ev] = filtered
	}

	if !changed {
		return nil
	}
	root["hooks"] = hooksMap
	out, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return err
	}
	out = append(out, '\n')
	return writeFileAtomic(hooksPath, out, 0o600)
}

// InstallCodexHooksForAll installs/updates Tako's Codex hooks across all registered Codex homes.
func (s *Service) InstallCodexHooksForAll(hookCommand string) {
	if strings.TrimSpace(hookCommand) == "" {
		return
	}
	accs, err := s.List("codex")
	if err != nil {
		return
	}
	seen := make(map[string]struct{})
	for _, acc := range accs {
		if acc.HomePath == "" {
			continue
		}
		key := strings.ToLower(filepath.Clean(acc.HomePath))
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		_ = InstallCodexHooks(acc.HomePath, hookCommand)
	}
}

// UninstallCodexHooks removes only Tako-managed entries from <codexHome>/hooks.json,
// leaving all other hooks untouched.
func UninstallCodexHooks(codexHome string) error {
	codexHome = strings.TrimSpace(codexHome)
	if codexHome == "" {
		return nil
	}
	hooksPath := filepath.Join(codexHome, "hooks.json")
	raw, err := os.ReadFile(hooksPath)
	if err != nil || len(strings.TrimSpace(string(raw))) == 0 {
		return nil
	}
	root := make(map[string]any)
	if err := json.Unmarshal(raw, &root); err != nil {
		return nil
	}
	hooksMap, ok := root["hooks"].(map[string]any)
	if !ok || hooksMap == nil {
		return nil
	}
	changed := false
	for ev, rawList := range hooksMap {
		arr, ok := rawList.([]any)
		if !ok {
			continue
		}
		filtered := make([]any, 0, len(arr))
		for _, item := range arr {
			obj, isObj := item.(map[string]any)
			if !isObj {
				filtered = append(filtered, item)
				continue
			}
			innerHooks, _ := obj["hooks"].([]any)
			isTakoGroup := false
			for _, h := range innerHooks {
				hObj, _ := h.(map[string]any)
				cmdStr, _ := hObj["command"].(string)
				if isTakoHookCommand(cmdStr) {
					isTakoGroup = true
					break
				}
			}
			if isTakoGroup {
				changed = true
				continue
			}
			filtered = append(filtered, item)
		}
		hooksMap[ev] = filtered
	}
	if !changed {
		return nil
	}
	root["hooks"] = hooksMap
	out, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return err
	}
	out = append(out, '\n')
	return writeFileAtomic(hooksPath, out, 0o600)
}

// UninstallCodexHooksForAll removes Tako-managed hook entries across all registered Codex homes.
func (s *Service) UninstallCodexHooksForAll() {
	accs, err := s.List("codex")
	if err != nil {
		return
	}
	seen := make(map[string]struct{})
	for _, acc := range accs {
		if acc.HomePath == "" {
			continue
		}
		key := strings.ToLower(filepath.Clean(acc.HomePath))
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		_ = UninstallCodexHooks(acc.HomePath)
	}
}
