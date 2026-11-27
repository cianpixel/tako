package accounts

import (
	"encoding/json"
	"os"
	"path/filepath"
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
	lower := strings.ToLower(strings.TrimSpace(cmd))
	return strings.Contains(lower, "tako") && (strings.Contains(lower, "--hook") || strings.HasSuffix(lower, " hook"))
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
