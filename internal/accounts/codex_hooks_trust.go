package accounts

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

type codexHookTrustCache struct {
	Homes map[string]codexHookTrustRecord `json:"homes"`
}

type codexHookTrustRecord struct {
	Command      string              `json:"command"`
	CodexPath    string              `json:"codex_path"`
	CodexVersion string              `json:"codex_version"`
	HooksHash    string              `json:"hooks_hash"`
	ConfigHash   string              `json:"config_hash"`
	TrustEntries map[string]string   `json:"trust_entries"`
	TrustHistory map[string][]string `json:"trust_history,omitempty"`
}

var codexHookTrustMu sync.Mutex
var codexVersionByPath = make(map[string]string)

// TrustInstalledCodexHooks asks Codex for its own hook hashes, then approves only
// entries whose command exactly matches Tako's installed forwarder. This mirrors
// Codex's hooks review flow without trusting unrelated user hooks.
func TrustInstalledCodexHooks(codexHome, hookCommand string) error {
	codexHookTrustMu.Lock()
	defer codexHookTrustMu.Unlock()

	codexHome = strings.TrimSpace(codexHome)
	hookCommand = strings.TrimSpace(hookCommand)
	if codexHome == "" || hookCommand == "" {
		return nil
	}
	codex, err := exec.LookPath("codex")
	if err != nil {
		return err
	}
	version, err := getCodexVersion(codex, codexHome)
	if err != nil {
		return err
	}
	cachePath := codexHookTrustCachePath(hookCommand)
	homeKey := codexHookTrustHomeKey(codexHome)
	hooksHash, err := hashFileOrMissing(filepath.Join(codexHome, "hooks.json"))
	if err != nil {
		return err
	}
	configHash, err := hashFileOrMissing(filepath.Join(codexHome, "config.toml"))
	if err != nil {
		return err
	}
	expected := codexHookTrustRecord{
		Command: hookCommand, CodexPath: codex, CodexVersion: version,
		HooksHash: hooksHash, ConfigHash: configHash,
	}
	if isCodexHookTrustCached(cachePath, homeKey, expected) {
		return nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	// Match Orca's short-lived probe: keep plugin startup from creating side effects
	// and avoid depending on the caller's interactive approval policy.
	cmd := codexCommand(ctx, codex, "-c", "approval_policy=never", "-c", "features.plugins=false", "app-server")
	cmd.Dir = codexHome
	cmd.Env = make([]string, 0, len(os.Environ())+1)
	for _, entry := range os.Environ() {
		if !strings.EqualFold(strings.SplitN(entry, "=", 2)[0], "CODEX_HOME") {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	cmd.Env = append(cmd.Env, "CODEX_HOME="+codexHome)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		return err
	}
	defer func() {
		_ = stdin.Close()
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	}()

	reader := bufio.NewScanner(stdout)
	reader.Buffer(make([]byte, 4096), 4<<20)
	write := func(value any) error {
		data, err := json.Marshal(value)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(stdin, "%s\n", data)
		return err
	}
	readResponse := func(id int) (map[string]any, error) {
		for reader.Scan() {
			var message map[string]any
			if json.Unmarshal(reader.Bytes(), &message) != nil {
				continue
			}
			if got, ok := message["id"].(float64); ok && int(got) == id {
				return message, nil
			}
		}
		if err := reader.Err(); err != nil {
			return nil, err
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, io.EOF
	}

	if err := write(map[string]any{
		"method": "initialize", "id": 1,
		"params": map[string]any{"clientInfo": map[string]string{"name": "tako", "title": "Tako", "version": "1.0"}},
	}); err != nil {
		return err
	}
	if response, err := readResponse(1); err != nil {
		return fmt.Errorf("Codex app-server initialize: %w", err)
	} else if response["error"] != nil {
		return fmt.Errorf("Codex app-server initialize failed: %v", response["error"])
	}
	if err := write(map[string]any{"method": "initialized", "params": map[string]any{}}); err != nil {
		return err
	}
	list := func(id int) ([]map[string]any, error) {
		if err := write(map[string]any{
			"method": "hooks/list", "id": id,
			"params": map[string]any{"cwds": []string{codexHome}},
		}); err != nil {
			return nil, err
		}
		response, err := readResponse(id)
		if err != nil {
			return nil, err
		}
		if response["error"] != nil {
			return nil, fmt.Errorf("Codex hooks/list failed: %v", response["error"])
		}
		result, _ := response["result"].(map[string]any)
		data, _ := result["data"].([]any)
		out := make([]map[string]any, 0)
		for _, event := range data {
			group, _ := event.(map[string]any)
			hooks, _ := group["hooks"].([]any)
			for _, rawHook := range hooks {
				if hook, ok := rawHook.(map[string]any); ok {
					out = append(out, hook)
				}
			}
		}
		return out, nil
	}

	listed, err := list(2)
	if err != nil {
		return err
	}
	trust := make(map[string]any)
	trustEntries := make(map[string]string)
	for _, hook := range listed {
		command, _ := hook["command"].(string)
		key, _ := hook["key"].(string)
		hash, _ := hook["currentHash"].(string)
		if command == hookCommand && key != "" && hash != "" {
			// Codex's own Trust all action writes only trusted_hash. `enabled` is
			// a separate runtime toggle and must not be changed by a trust grant.
			trust[key] = map[string]any{"trusted_hash": hash}
			trustEntries[key] = hash
		}
	}
	if len(trust) == 0 {
		return errors.New("Codex did not report hashable Tako hook entries")
	}
	if len(trust) != len(codexManagedHookEvents) {
		return fmt.Errorf("Codex reported %d hashable Tako hook entries; expected %d", len(trust), len(codexManagedHookEvents))
	}
	if err := write(map[string]any{
		"method": "config/batchWrite", "id": 3,
		"params": map[string]any{"edits": []any{map[string]any{
			"keyPath": "hooks.state", "value": trust, "mergeStrategy": "upsert",
		}}, "reloadUserConfig": true},
	}); err != nil {
		return err
	}
	if response, err := readResponse(3); err != nil {
		return err
	} else if response["error"] != nil {
		return fmt.Errorf("Codex config/batchWrite failed: %v", response["error"])
	}
	verified, err := list(4)
	if err != nil {
		return err
	}
	trusted := make(map[string]bool)
	for _, hook := range verified {
		command, _ := hook["command"].(string)
		key, _ := hook["key"].(string)
		status, _ := hook["trustStatus"].(string)
		if command == hookCommand {
			trusted[key] = status == "trusted"
		}
	}
	for key := range trust {
		if !trusted[key] {
			return fmt.Errorf("Codex did not confirm trust for Tako hook %q", key)
		}
	}
	if len(trusted) != len(trust) {
		return fmt.Errorf("Codex verified %d of %d Tako hook trust entries", len(trusted), len(trust))
	}
	finalHooksHash, err := hashFileOrMissing(filepath.Join(codexHome, "hooks.json"))
	if err != nil {
		return err
	}
	finalConfigHash, err := hashFileOrMissing(filepath.Join(codexHome, "config.toml"))
	if err != nil {
		return err
	}
	if err := saveCodexHookTrustCache(cachePath, homeKey, codexHookTrustRecord{
		Command: hookCommand, CodexPath: codex, CodexVersion: version,
		HooksHash: finalHooksHash, ConfigHash: finalConfigHash, TrustEntries: trustEntries,
	}); err != nil {
		// Trust is already verified. Cache failure only means Codex is checked again next launch.
		log.Printf("[codex-hooks] could not save trust cache: %v", err)
	}
	return nil
}

// RevokeCodexHookTrust removes only trust records previously granted for Tako's hooks.
func RevokeCodexHookTrust(codexHome, hookCommand string, legacyKeys ...string) error {
	codexHookTrustMu.Lock()
	defer codexHookTrustMu.Unlock()

	cachePath := codexHookTrustCachePath(hookCommand)
	homeKey := codexHookTrustHomeKey(codexHome)
	data, err := os.ReadFile(cachePath)
	if os.IsNotExist(err) {
		return removeOwnedHookTrustEntries(filepath.Join(codexHome, "config.toml"), legacyTrustMap(legacyKeys))
	}
	if err != nil {
		return err
	}
	var cache codexHookTrustCache
	if err := json.Unmarshal(data, &cache); err != nil {
		return fmt.Errorf("parse Tako Codex hook trust cache: %w", err)
	}
	record, ok := cache.Homes[homeKey]
	if !ok {
		return removeOwnedHookTrustEntries(filepath.Join(codexHome, "config.toml"), legacyTrustMap(legacyKeys))
	}
	owned := make(map[string]string)
	for key, hashes := range record.TrustHistory {
		for _, hash := range hashes {
			owned[key] = hash
		}
	}
	for key, hash := range record.TrustEntries {
		owned[key] = hash
	}
	for _, key := range legacyKeys {
		if _, known := owned[key]; !known {
			owned[key] = "*"
		}
	}
	if err := removeOwnedHookTrustEntries(filepath.Join(codexHome, "config.toml"), owned); err != nil {
		return err
	}
	delete(cache.Homes, homeKey)
	if len(cache.Homes) == 0 {
		if err := os.Remove(cachePath); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	updated, err := json.MarshalIndent(cache, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(cachePath, append(updated, '\n'), 0o600)
}

func legacyTrustMap(keys []string) map[string]string {
	owned := make(map[string]string, len(keys))
	for _, key := range keys {
		owned[key] = "*"
	}
	return owned
}

// legacyCodexHookTrustKeys identifies trust tables from the still-installed Tako
// hook definitions. It is intentionally strict: malformed files or unrecognized
// positions produce no candidates, leaving those trust grants untouched.
func legacyCodexHookTrustKeys(home, command string) ([]string, error) {
	hooksPath := filepath.Join(home, "hooks.json")
	hooksData, err := os.ReadFile(hooksPath)
	if err != nil {
		return nil, err
	}
	var root struct {
		Hooks map[string][]struct {
			Hooks []struct {
				Command string `json:"command"`
			} `json:"hooks"`
		} `json:"hooks"`
	}
	if err := json.Unmarshal(hooksData, &root); err != nil {
		return nil, err
	}
	configData, err := os.ReadFile(filepath.Join(home, "config.toml"))
	if err != nil {
		return nil, err
	}
	path, err := filepath.Abs(hooksPath)
	if err != nil {
		return nil, err
	}
	path = filepath.Clean(path)
	if resolved, e := filepath.EvalSymlinks(path); e == nil {
		path = resolved
	}
	if runtime.GOOS == "windows" {
		path = strings.ToLower(filepath.ToSlash(path))
	}
	locations := make(map[string]struct{})
	labels := map[string]string{"SessionStart": "session_start", "UserPromptSubmit": "user_prompt_submit", "PreToolUse": "pre_tool_use", "PermissionRequest": "permission_request", "PostToolUse": "post_tool_use", "SubagentStart": "subagent_start", "SubagentStop": "subagent_stop", "Stop": "stop", "Interrupt": "interrupt"}
	for event, groups := range root.Hooks {
		label, ok := labels[event]
		if !ok {
			continue
		}
		for gi, group := range groups {
			for hi, hook := range group.Hooks {
				if hook.Command == command {
					locations[fmt.Sprintf("%s:%d:%d", label, gi, hi)] = struct{}{}
				}
			}
		}
	}
	keys := make([]string, 0)
	for _, line := range strings.Split(string(configData), "\n") {
		key, ok := parseTrustTableHeader(tomlHeaderText(line))
		if !ok {
			continue
		}
		last := strings.LastIndex(key, ":")
		if last < 0 {
			continue
		}
		handler, e1 := strconv.Atoi(key[last+1:])
		if e1 != nil {
			continue
		}
		prev := strings.LastIndex(key[:last], ":")
		if prev < 0 {
			continue
		}
		group, e2 := strconv.Atoi(key[prev+1 : last])
		if e2 != nil {
			continue
		}
		groupSep := prev
		eventSep := strings.LastIndex(key[:groupSep], ":")
		if eventSep < 0 {
			continue
		}
		event := key[eventSep+1 : groupSep]
		source := key[:eventSep]
		candidate := source
		if abs, e := filepath.Abs(candidate); e == nil {
			candidate = filepath.Clean(abs)
		}
		if resolved, e := filepath.EvalSymlinks(candidate); e == nil {
			candidate = resolved
		}
		if runtime.GOOS == "windows" {
			candidate = strings.ToLower(filepath.ToSlash(candidate))
		}
		if candidate != path {
			continue
		}
		if _, ok := locations[fmt.Sprintf("%s:%d:%d", event, group, handler)]; ok {
			keys = append(keys, key)
		}
	}
	return keys, nil
}

func removeOwnedHookTrustEntries(configPath string, owned map[string]string) error {
	if len(owned) == 0 {
		return nil
	}
	content, err := os.ReadFile(configPath)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	updated, changed := removeMatchingTrustTables(string(content), owned)
	if !changed {
		return nil
	}
	info, err := os.Stat(configPath)
	if err != nil {
		return err
	}
	return writeFileAtomic(configPath, []byte(updated), info.Mode().Perm())
}

func removeMatchingTrustTables(content string, owned map[string]string) (string, bool) {
	lines := strings.SplitAfter(content, "\n")
	starts := make([]int, len(lines)+1)
	for i, line := range lines {
		starts[i+1] = starts[i] + len(line)
	}
	mode := tomlMultilineNone
	type section struct{ start, end int }
	sections := make(map[string][]section)
	var currentHeader string
	var currentStart int
	for i, line := range lines {
		if mode == tomlMultilineNone {
			header := tomlHeaderText(line)
			if key, ok := parseTrustTableHeader(header); ok {
				if currentHeader != "" {
					sections[currentHeader] = append(sections[currentHeader], section{currentStart, starts[i]})
				}
				currentHeader, currentStart = key, starts[i]
			} else if isTomlTableHeader(header) {
				if currentHeader != "" {
					sections[currentHeader] = append(sections[currentHeader], section{currentStart, starts[i]})
					currentHeader = ""
				}
			}
		}
		mode = advanceTomlMultilineMode(line, mode)
	}
	if currentHeader != "" {
		sections[currentHeader] = append(sections[currentHeader], section{currentStart, len(content)})
	}

	remove := make([]section, 0)
	for key, expectedHash := range owned {
		for _, block := range sections[key] {
			if expectedHash == "*" || trustHashInTomlSection(content[block.start:block.end]) == expectedHash {
				remove = append(remove, block)
			}
		}
	}
	if len(remove) == 0 {
		return content, false
	}
	// Ranges are non-overlapping sections; preserve every byte outside owned tables.
	sort.Slice(remove, func(i, j int) bool { return remove[i].start < remove[j].start })
	var out strings.Builder
	cursor := 0
	for _, block := range remove {
		out.WriteString(content[cursor:block.start])
		cursor = block.end
	}
	out.WriteString(content[cursor:])
	return out.String(), true
}

func parseTrustTableHeader(header string) (string, bool) {
	prefix := "[hooks.state."
	if !strings.HasPrefix(header, prefix) || !strings.HasSuffix(header, "]") {
		return "", false
	}
	key := strings.TrimSuffix(strings.TrimPrefix(header, prefix), "]")
	if len(key) < 2 {
		return "", false
	}
	if key[0] == '\'' && key[len(key)-1] == '\'' {
		return key[1 : len(key)-1], true
	}
	if key[0] == '"' && key[len(key)-1] == '"' {
		decoded, err := strconv.Unquote(key)
		return decoded, err == nil
	}
	return "", false
}

func tomlHeaderText(line string) string {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "[") {
		return ""
	}
	var quote byte
	for i := 0; i < len(trimmed); i++ {
		c := trimmed[i]
		if quote != 0 {
			if c == quote && (quote == '\'' || !isEscaped(trimmed, i)) {
				quote = 0
			}
			continue
		}
		if c == '"' || c == '\'' {
			quote = c
			continue
		}
		if c == '#' {
			return strings.TrimSpace(trimmed[:i])
		}
	}
	return trimmed
}

func isTomlTableHeader(header string) bool {
	return strings.HasPrefix(header, "[") && strings.HasSuffix(header, "]")
}

var trustedHashLine = regexp.MustCompile(`^[ \t]*trusted_hash[ \t]*=[ \t]*("(?:[^"\\]|\\.)*"|'[^'\r\n]*')[ \t]*(?:#.*)?$`)

func trustHashInTomlSection(section string) string {
	mode := tomlMultilineNone
	for _, line := range strings.Split(section, "\n") {
		if mode == tomlMultilineNone {
			match := trustedHashLine.FindStringSubmatch(line)
			if len(match) > 1 {
				if strings.HasPrefix(match[1], "'") {
					return strings.Trim(match[1], "'")
				}
				value, err := strconv.Unquote(match[1])
				if err == nil {
					return value
				}
			}
		}
		mode = advanceTomlMultilineMode(line, mode)
	}
	return ""
}

type tomlMultilineMode uint8

const (
	tomlMultilineNone tomlMultilineMode = iota
	tomlMultilineBasic
	tomlMultilineLiteral
)

func advanceTomlMultilineMode(line string, mode tomlMultilineMode) tomlMultilineMode {
	for i := 0; i < len(line); {
		if mode == tomlMultilineBasic {
			if strings.HasPrefix(line[i:], `"""`) && !isEscaped(line, i) {
				mode = tomlMultilineNone
				i += 3
			} else {
				i++
			}
			continue
		}
		if mode == tomlMultilineLiteral {
			if strings.HasPrefix(line[i:], `'''`) {
				mode = tomlMultilineNone
				i += 3
			} else {
				i++
			}
			continue
		}
		if line[i] == '#' {
			break
		}
		if strings.HasPrefix(line[i:], `"""`) {
			mode = tomlMultilineBasic
			i += 3
			continue
		}
		if strings.HasPrefix(line[i:], `'''`) {
			mode = tomlMultilineLiteral
			i += 3
			continue
		}
		if line[i] == '"' || line[i] == '\'' {
			quote := line[i]
			i++
			for i < len(line) {
				if line[i] == quote && (quote == '\'' || !isEscaped(line, i)) {
					i++
					break
				}
				i++
			}
			continue
		}
		i++
	}
	return mode
}

func isEscaped(line string, index int) bool {
	backslashes := 0
	for i := index - 1; i >= 0 && line[i] == '\\'; i-- {
		backslashes++
	}
	return backslashes%2 == 1
}

func codexCommand(ctx context.Context, executable string, args ...string) *exec.Cmd {
	if runtime.GOOS == "windows" && (strings.EqualFold(filepath.Ext(executable), ".cmd") || strings.EqualFold(filepath.Ext(executable), ".bat")) {
		return config.HideWindow(newCodexBatchCommand(ctx, executable, args...))
	}
	return config.HideWindow(exec.CommandContext(ctx, executable, args...))
}

func getCodexVersion(executable, codexHome string) (string, error) {
	if version := codexVersionByPath[executable]; version != "" {
		return version, nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	cmd := codexCommand(ctx, executable, "--version")
	cmd.Dir = codexHome
	cmd.Env = codexHomeEnvironment(codexHome)
	output, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("Codex version probe failed: %w", err)
	}
	version := strings.TrimSpace(string(output))
	if version == "" {
		return "", errors.New("Codex returned an empty version")
	}
	codexVersionByPath[executable] = version
	return version, nil
}

func codexHomeEnvironment(codexHome string) []string {
	env := make([]string, 0, len(os.Environ())+1)
	for _, entry := range os.Environ() {
		if !strings.EqualFold(strings.SplitN(entry, "=", 2)[0], "CODEX_HOME") {
			env = append(env, entry)
		}
	}
	return append(env, "CODEX_HOME="+codexHome)
}

func codexHookTrustCachePath(hookCommand string) string {
	if paths, err := config.DefaultPaths(); err == nil && paths.DataDir != "" {
		return filepath.Join(paths.DataDir, "codex-hook-trust.json")
	}
	hookPath := filepath.FromSlash(strings.Trim(hookCommand, `"`))
	return filepath.Join(filepath.Dir(hookPath), "codex-hook-trust.json")
}

func codexHookTrustHomeKey(codexHome string) string {
	clean, err := filepath.Abs(codexHome)
	if err != nil {
		clean = filepath.Clean(codexHome)
	}
	if runtime.GOOS == "windows" {
		return strings.ToLower(clean)
	}
	return clean
}

func hashFileOrMissing(path string) (string, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return "missing", nil
	}
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:]), nil
}

func isCodexHookTrustCached(path, homeKey string, expected codexHookTrustRecord) bool {
	data, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	var cache codexHookTrustCache
	if json.Unmarshal(data, &cache) != nil {
		return false
	}
	actual, ok := cache.Homes[homeKey]
	if !ok || actual.Command != expected.Command || actual.CodexPath != expected.CodexPath ||
		actual.CodexVersion != expected.CodexVersion || actual.HooksHash != expected.HooksHash ||
		actual.ConfigHash != expected.ConfigHash {
		return false
	}
	return true
}

func saveCodexHookTrustCache(path, homeKey string, record codexHookTrustRecord) error {
	cache := codexHookTrustCache{Homes: make(map[string]codexHookTrustRecord)}
	if data, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(data, &cache)
	}
	if cache.Homes == nil {
		cache.Homes = make(map[string]codexHookTrustRecord)
	}
	if previous, ok := cache.Homes[homeKey]; ok {
		if record.TrustHistory == nil {
			record.TrustHistory = make(map[string][]string)
		}
		for key, hashes := range previous.TrustHistory {
			for _, hash := range hashes {
				record.TrustHistory[key] = appendUnique(record.TrustHistory[key], hash)
			}
		}
		for key, hash := range previous.TrustEntries {
			record.TrustHistory[key] = appendUnique(record.TrustHistory[key], hash)
		}
	}
	if record.TrustHistory == nil {
		record.TrustHistory = make(map[string][]string)
	}
	for key, hash := range record.TrustEntries {
		record.TrustHistory[key] = appendUnique(record.TrustHistory[key], hash)
	}
	cache.Homes[homeKey] = record
	data, err := json.MarshalIndent(cache, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, append(data, '\n'), 0o600)
}

func appendUnique(values []string, value string) []string {
	for _, existing := range values {
		if existing == value {
			return values
		}
	}
	return append(values, value)
}
