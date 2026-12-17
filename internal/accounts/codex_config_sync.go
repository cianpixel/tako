package accounts

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"

	"github.com/pelletier/go-toml/v2"
)

var syncedCodexSettings = []string{"model", "model_reasoning_effort", "approval_policy", "sandbox_mode", "tui.status_line", "tui.status_line_use_colors", "tui.terminal_title", "tui.theme", "features.daemon_auto_start"}

const codexConfigBaseline = ".tako-config-baseline.json"

type codexSetting struct {
	Present bool            `json:"present"`
	Value   json.RawMessage `json:"value,omitempty"`
}

func readCodexConfig(path string) ([]byte, map[string]any, error) {
	info, statErr := os.Lstat(path)
	if statErr != nil && !os.IsNotExist(statErr) {
		return nil, nil, statErr
	}
	if statErr == nil && (!info.Mode().IsRegular() || isReparsePoint(path)) {
		return nil, nil, fmt.Errorf("refusing to replace linked or non-regular Codex configuration")
	}
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		raw, err = []byte{}, nil
	}
	if err != nil {
		return nil, nil, err
	}
	data := map[string]any{}
	if err = toml.Unmarshal(raw, &data); err != nil {
		return nil, nil, err
	}
	return raw, data, nil
}

func configSetting(data map[string]any, key string) (codexSetting, error) {
	parts := strings.Split(key, ".")
	var value any
	var ok bool
	if len(parts) == 1 {
		value, ok = data[key]
	} else {
		if raw, exists := data[parts[0]]; exists {
			table, valid := raw.(map[string]any)
			if !valid {
				return codexSetting{}, fmt.Errorf("cannot synchronize %s: parent is not a table", key)
			}
			value, ok = table[parts[1]]
		}
	}
	if !ok {
		return codexSetting{}, nil
	}
	encoded, err := json.Marshal(value)
	return codexSetting{Present: true, Value: encoded}, err
}

func sameSetting(a, b codexSetting) bool {
	return a.Present == b.Present && (!a.Present || bytes.Equal(a.Value, b.Value))
}

// editCodexSetting only edits simple assignments; ambiguous TOML is left untouched.
func editCodexSetting(input []byte, key string, value codexSetting, existed bool) ([]byte, error) {
	text := string(input)
	if strings.Contains(text, `"""`) || strings.Contains(text, "'''") {
		return nil, fmt.Errorf("multiline TOML requires manual synchronization")
	}
	parts := strings.Split(key, ".")
	table, name := "", parts[0]
	if len(parts) == 2 {
		table, name = parts[0], parts[1]
	}
	lines := strings.Split(text, "\n")
	section, tableStart, tableEnd, found := "", -1, len(lines), -1
	assignment := regexp.MustCompile(`^\s*` + regexp.QuoteMeta(name) + `\s*=`)
	header := regexp.MustCompile(`^\s*\[([^\[\]]+)\]\s*(?:#.*)?$`)
	for i, line := range lines {
		if match := header.FindStringSubmatch(line); match != nil {
			if section == table && tableStart >= 0 && tableEnd == len(lines) {
				tableEnd = i
			}
			section = strings.TrimSpace(match[1])
			if section == table {
				if tableStart >= 0 {
					return nil, fmt.Errorf("duplicate TOML table %s", table)
				}
				tableStart = i
			}
			continue
		}
		if strings.HasPrefix(strings.TrimSpace(line), "[") {
			if section == table && tableEnd == len(lines) {
				tableEnd = i
			}
			section = "<other>"
			continue
		}
		if section == table && assignment.MatchString(line) {
			if found >= 0 || strings.Contains(line, "#") {
				return nil, fmt.Errorf("cannot safely edit %s", key)
			}
			found = i
		}
	}
	if existed && found < 0 {
		return nil, fmt.Errorf("cannot safely locate %s", key)
	}
	line := ""
	if value.Present {
		var decoded any
		if err := json.Unmarshal(value.Value, &decoded); err != nil {
			return nil, err
		}
		encoded, err := toml.Marshal(map[string]any{name: decoded})
		if err != nil {
			return nil, err
		}
		line = strings.TrimSpace(string(encoded))
		if strings.Contains(line, "\n") {
			return nil, fmt.Errorf("cannot safely edit complex setting %s", key)
		}
	}
	if found >= 0 {
		if value.Present {
			lines[found] = line
		} else {
			lines = append(lines[:found], lines[found+1:]...)
		}
	} else if value.Present {
		insert := 0
		if table != "" {
			if tableStart < 0 {
				lines = append(lines, "["+table+"]", line)
				return []byte(strings.Join(lines, "\n")), nil
			}
			insert = tableEnd
		}
		lines = append(lines, "")
		copy(lines[insert+1:], lines[insert:])
		lines[insert] = line
	}
	return []byte(strings.Join(lines, "\n")), nil
}

// SyncCodexConfig synchronizes Orca's promoted settings on launch. Conflicts remain untouched.
func (s *Service) SyncCodexConfig(home string) error {
	s.codexConfigMu.Lock()
	defer s.codexConfigMu.Unlock()
	var sourceType string
	if err := s.db.QueryRow(`SELECT source_type FROM accounts WHERE provider='codex' AND home_path=?`, home).Scan(&sourceType); err != nil || sourceType != "managed" {
		return nil
	}
	root, rootErr := filepath.Abs(s.codexHomesDir)
	managed, homeErr := filepath.Abs(home)
	info, statErr := os.Lstat(managed)
	if rootErr != nil || homeErr != nil || !strings.EqualFold(filepath.Dir(managed), root) || statErr != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || isReparsePoint(managed) {
		return fmt.Errorf("refusing to synchronize an untrusted Codex home")
	}
	userHome, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	systemPath := filepath.Join(userHome, ".codex", "config.toml")
	runtimePath := filepath.Join(home, "config.toml")
	systemRaw, system, err := readCodexConfig(systemPath)
	if err != nil {
		return err
	}
	runtimeRaw, current, err := readCodexConfig(runtimePath)
	if err != nil {
		return err
	}
	baseline := map[string]codexSetting{}
	baselineRaw, err := os.ReadFile(filepath.Join(home, codexConfigBaseline))
	if err == nil {
		if err = json.Unmarshal(baselineRaw, &baseline); err != nil {
			return err
		}
		if baseline == nil {
			return fmt.Errorf("invalid Codex configuration baseline")
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	newSystem, newRuntime := systemRaw, runtimeRaw
	for _, key := range syncedCodexSettings {
		a, err := configSetting(system, key)
		if err != nil {
			return err
		}
		b, err := configSetting(current, key)
		if err != nil {
			return err
		}
		previous, known := baseline[key]
		if !known {
			if sameSetting(a, b) {
				baseline[key] = a
			}
			continue
		}
		if sameSetting(a, b) {
			baseline[key] = a
			continue
		}
		if sameSetting(a, previous) {
			newSystem, err = editCodexSetting(newSystem, key, b, a.Present)
			if err != nil {
				return err
			}
			baseline[key] = b
		} else if sameSetting(b, previous) {
			newRuntime, err = editCodexSetting(newRuntime, key, a, b.Present)
			if err != nil {
				return err
			}
			baseline[key] = a
		}
	}
	if reflect.DeepEqual(systemRaw, newSystem) && reflect.DeepEqual(runtimeRaw, newRuntime) && baselineRaw != nil {
		encoded, _ := json.Marshal(baseline)
		if bytes.Equal(encoded, baselineRaw) {
			return nil
		}
	}
	for _, item := range []struct {
		path          string
		before, after []byte
	}{{systemPath, systemRaw, newSystem}, {runtimePath, runtimeRaw, newRuntime}} {
		if bytes.Equal(item.before, item.after) {
			continue
		}
		now, _, readErr := readCodexConfig(item.path)
		if readErr != nil {
			return readErr
		}
		if !bytes.Equal(now, item.before) {
			return fmt.Errorf("Codex configuration changed during synchronization")
		}
		if err = os.MkdirAll(filepath.Dir(item.path), 0700); err != nil {
			return err
		}
		if err = writeFileAtomic(item.path, item.after, 0600); err != nil {
			return err
		}
	}
	encoded, err := json.Marshal(baseline)
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(home, codexConfigBaseline), encoded, 0600)
}
