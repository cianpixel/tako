package accounts

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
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
	"SubagentStart",
	"SubagentStop",
	"Stop",
	"Interrupt",
}

func isTakoHookCommand(cmd string) bool {
	lower := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(cmd), `\`, `/`))
	if strings.Contains(lower, "/.tako/hooks/codex-hook.") || strings.Contains(lower, "/tako/hooks/codex-hook.") {
		return true
	}
	return strings.Contains(lower, "tako") && (strings.Contains(lower, "--hook") || strings.HasSuffix(lower, " hook"))
}

func installAndTrustCodexHooks(codexHome, hookCommand string) error {
	if err := InstallCodexHooks(codexHome, hookCommand); err != nil {
		return fmt.Errorf("install: %w", err)
	}
	if err := TrustInstalledCodexHooks(codexHome, hookCommand); err != nil {
		return fmt.Errorf("trust: %w", err)
	}
	return nil
}

// EnsureCodexHookScript writes a lightweight, permanent hook forwarder script inside Tako's
// data directory (e.g. %USERPROFILE%\.tako\hooks\codex-hook.cmd) and returns the command path
// for hooks.json. Because the path is stable, moving or rebuilding tako-desktop.exe never
// invalidates Codex's hook trust entry.
func EnsureCodexHookScript(dataDir string) (string, error) {
	hooksDir := filepath.Join(dataDir, "hooks")
	if err := os.MkdirAll(hooksDir, 0o700); err != nil {
		return "", err
	}
	if runtime.GOOS == "windows" {
		// Prefer invoking the native Windows GUI binary (tako.exe) directly so Windows
		// NEVER flashes a black cmd.exe console window when Codex fires lifecycle hooks.
		if exePath, exeErr := os.Executable(); exeErr == nil && strings.TrimSpace(exePath) != "" {
			cleanExe := filepath.Clean(exePath)
			lowerExe := strings.ToLower(cleanExe)
			if strings.HasSuffix(lowerExe, ".exe") && !strings.Contains(lowerExe, `\go-build`) && !strings.Contains(lowerExe, `\temp\`) {
				resolved := resolveWindowsHookExePath(cleanExe)
				if strings.Contains(resolved, " ") {
					// Codex executes Windows hooks via PowerShell, which requires `&` before a quoted path.
					return `& "` + resolved + `" hook`, nil
				}
				return resolved + " hook", nil
			}
		}

		scriptPath := filepath.Join(hooksDir, "codex-hook.cmd")
		content := "@echo off\r\n" +
			"setlocal\r\n" +
			"if \"%TAKO_HOOK_URL%\"==\"\" exit /b 0\r\n" +
			"if \"%TAKO_TERMINAL_ID%\"==\"\" exit /b 0\r\n" +
			"set \"TAKO_AUTH=%TAKO_HOOK_AUTH%\"\r\n" +
			"if \"%TAKO_AUTH%\"==\"\" set \"TAKO_AUTH=%TAKO_HOOK_TOKEN%\"\r\n" +
			"\"%SystemRoot%\\System32\\curl.exe\" -sS -X POST \"%TAKO_HOOK_URL%\" --connect-timeout 0.5 --max-time 1.5 -H \"Content-Type: application/json\" -H \"Authorization: Bearer %TAKO_AUTH%\" -H \"X-Tako-Terminal-Id: %TAKO_TERMINAL_ID%\" --data-binary @- >nul 2>&1\r\n" +
			"exit /b 0\r\n"
		if existing, err := os.ReadFile(scriptPath); err != nil || string(existing) != content {
			if err := writeFileAtomic(scriptPath, []byte(content), 0o700); err != nil {
				return "", err
			}
		}
		clean := filepath.Clean(scriptPath)
		if strings.Contains(clean, " ") {
			return `"` + clean + `"`, nil
		}
		return clean, nil
	}

	scriptPath := filepath.Join(hooksDir, "codex-hook.sh")
	content := "#!/bin/sh\n" +
		"[ -n \"$TAKO_HOOK_URL\" ] && [ -n \"$TAKO_TERMINAL_ID\" ] || exit 0\n" +
		"TAKO_AUTH=\"${TAKO_HOOK_AUTH:-$TAKO_HOOK_TOKEN}\"\n" +
		"curl -sS -X POST \"$TAKO_HOOK_URL\" --connect-timeout 0.5 --max-time 1.5 -H \"Content-Type: application/json\" -H \"Authorization: Bearer $TAKO_AUTH\" -H \"X-Tako-Terminal-Id: $TAKO_TERMINAL_ID\" --data-binary @- >/dev/null 2>&1\n" +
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
	if raw, err := os.ReadFile(hooksPath); err == nil {
		if len(strings.TrimSpace(string(raw))) > 0 {
			if err := json.Unmarshal(raw, &root); err != nil {
				return fmt.Errorf("parse Codex hooks file %s: %w", hooksPath, err)
			}
		}
	} else if !os.IsNotExist(err) {
		return fmt.Errorf("read Codex hooks file %s: %w", hooksPath, err)
	}
	if root == nil {
		root = make(map[string]any)
	}

	hooksMap, ok := root["hooks"].(map[string]any)
	if !ok || hooksMap == nil {
		if _, exists := root["hooks"]; exists {
			return fmt.Errorf("invalid hooks value in %s", hooksPath)
		}
		hooksMap = make(map[string]any)
	}

	changed := false
	for _, ev := range codexManagedHookEvents {
		var existingList []any
		if arr, ok := hooksMap[ev].([]any); ok {
			existingList = arr
		} else if _, exists := hooksMap[ev]; exists {
			return fmt.Errorf("invalid %s hook list in %s", ev, hooksPath)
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
		if err := installAndTrustCodexHooks(acc.HomePath, hookCommand); err != nil {
			// Hook installation still works if Codex cannot grant trust; it shows its review prompt.
			log.Printf("[codex-hooks] could not install/trust hooks in %s: %v", acc.HomePath, err)
		}
	}
}

// UninstallCodexHooks removes only Tako-managed entries from <codexHome>/hooks.json,
// leaving all other hooks untouched.
func UninstallCodexHooks(codexHome string, hookCommand ...string) (retErr error) {
	codexHome = strings.TrimSpace(codexHome)
	if codexHome == "" {
		return nil
	}
	var legacyKeys []string
	if len(hookCommand) > 0 && strings.TrimSpace(hookCommand[0]) != "" {
		legacyKeys, _ = legacyCodexHookTrustKeys(codexHome, hookCommand[0])
	}
	defer func() {
		if retErr == nil && len(hookCommand) > 0 && strings.TrimSpace(hookCommand[0]) != "" {
			retErr = errors.Join(retErr, RevokeCodexHookTrust(codexHome, hookCommand[0], legacyKeys...))
		}
	}()
	hooksPath := filepath.Join(codexHome, "hooks.json")
	raw, err := os.ReadFile(hooksPath)
	if os.IsNotExist(err) || (err == nil && len(strings.TrimSpace(string(raw))) == 0) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read Codex hooks file %s: %w", hooksPath, err)
	}
	root := make(map[string]any)
	if err := json.Unmarshal(raw, &root); err != nil {
		return fmt.Errorf("parse Codex hooks file %s: %w", hooksPath, err)
	}
	hooksMap, ok := root["hooks"].(map[string]any)
	if !ok || hooksMap == nil {
		if _, exists := root["hooks"]; exists {
			return fmt.Errorf("invalid hooks value in %s", hooksPath)
		}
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
func (s *Service) UninstallCodexHooksForAll(hookCommand ...string) {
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
		if err := UninstallCodexHooks(acc.HomePath, hookCommand...); err != nil {
			log.Printf("[codex-hooks] could not uninstall/revoke trust in %s: %v", acc.HomePath, err)
		}
	}
}
