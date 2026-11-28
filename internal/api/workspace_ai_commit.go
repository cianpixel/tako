package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/tako-dev/tako/internal/config"
	"github.com/tako-dev/tako/internal/providers"
)

const (
	stagedDiffByteBudget     = 200_000
	stagedSummaryCharLimit   = 6_000
	customPromptCharLimit    = 4_000
	aiCommitGenerateTimeout  = 90 * time.Second
)

type gitGenerateCommitMessageRequest struct {
	Cwd            string `json:"cwd"`
	Agent          string `json:"agent"`
	PreferredAgent string `json:"preferred_agent"`
	Model          string `json:"model"`
	Effort         string `json:"effort"`
	CustomPrompt   string `json:"custom_prompt"`
}

type gitGenerateCommitMessageResponse struct {
	Message string `json:"message"`
	Agent   string `json:"agent"`
	Model   string `json:"model,omitempty"`
}

type storedCommitAISettings struct {
	DefaultAgentID  string `json:"defaultAgentId"`
	SourceControlAi struct {
		Agent        string `json:"agent"`
		Model        string `json:"model"`
		Effort       string `json:"effort"`
		CustomPrompt string `json:"customPrompt"`
	} `json:"sourceControlAi"`
}

func (s *Server) resolveCommitMessageSettings(req *gitGenerateCommitMessageRequest) {
	if s.DB == nil {
		return
	}
	raw, ok, err := s.DB.GetSetting("app_settings")
	if err != nil || !ok || len(raw) == 0 {
		return
	}
	var stored storedCommitAISettings
	if json.Unmarshal(raw, &stored) != nil {
		return
	}
	// SQLite app_settings is authoritative for Source Control AI settings.
	if stored.SourceControlAi.Agent != "" {
		req.Agent = stored.SourceControlAi.Agent
	}
	if stored.DefaultAgentID != "" {
		req.PreferredAgent = stored.DefaultAgentID
	}
	req.Model = strings.TrimSpace(stored.SourceControlAi.Model)
	req.Effort = strings.TrimSpace(stored.SourceControlAi.Effort)
	req.CustomPrompt = strings.TrimSpace(stored.SourceControlAi.CustomPrompt)
}

func (s *Server) handleWorkspaceGitGenerateCommitMessage(w http.ResponseWriter, r *http.Request) {
	var req gitGenerateCommitMessageRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	s.resolveCommitMessageSettings(&req)
	absRoot, _, err := resolveSafeWorkspacePath(req.Cwd, "")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_PATH", err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), aiCommitGenerateTimeout)
	defer cancel()

	// 1. Gather staged files summary and staged patch.
	stagedStat, _, statErr := runGitCommandWithTimeout(ctx, 15*time.Second, absRoot, "diff", "--cached", "--stat")
	if statErr != nil && ctx.Err() != nil {
		writeErr(w, http.StatusRequestTimeout, "CANCELED", "Commit message generation canceled.")
		return
	}
	stagedSummary := strings.TrimSpace(stagedStat)
	if stagedSummary == "" {
		nameStatus, _, _ := runGitCommandWithTimeout(ctx, 15*time.Second, absRoot, "diff", "--cached", "--name-status")
		stagedSummary = strings.TrimSpace(nameStatus)
	}
	if stagedSummary == "" {
		writeErr(w, http.StatusBadRequest, "NO_STAGED_CHANGES", "Stage at least one file to generate a message.")
		return
	}

	branchOut, _, branchErr := runGitCommandWithTimeout(ctx, 10*time.Second, absRoot, "symbolic-ref", "--short", "HEAD")
	branch := strings.TrimSpace(branchOut)
	if branchErr != nil || branch == "" {
		branch = "(detached)"
	}

	stagedPatch, _, _ := runGitCommandWithTimeout(ctx, 20*time.Second, absRoot, "diff", "--cached")
	if ctx.Err() != nil {
		writeErr(w, http.StatusRequestTimeout, "CANCELED", "Commit message generation canceled.")
		return
	}

	// 2. Resolve target AI CLI agent.
	agentID, cliPath, resolveErr := s.resolveCommitMessageAgent(req.Agent, req.PreferredAgent)
	if resolveErr != nil {
		writeErr(w, http.StatusBadRequest, "AGENT_UNAVAILABLE", resolveErr.Error())
		return
	}

	// 3. Build prompt matching standard commit generation contract.
	prompt := buildCommitMessagePrompt(branch, stagedSummary, stagedPatch, req.CustomPrompt)

	model := strings.TrimSpace(req.Model)
	if strings.EqualFold(model, "default") || strings.EqualFold(model, "auto") {
		model = ""
	}
	effort := strings.ToLower(strings.TrimSpace(req.Effort))
	if effort == "default" || effort == "auto" {
		effort = ""
	}

	// 4. Execute non-interactive read-only CLI.
	var rawOutput string
	switch agentID {
	case "codex":
		rawOutput, err = s.runCodexCommitMessage(ctx, absRoot, cliPath, prompt, model, effort)
	case "antigravity":
		rawOutput, err = s.runAntigravityCommitMessage(ctx, absRoot, cliPath, prompt, model, effort)
	default:
		writeErr(w, http.StatusBadRequest, "UNSUPPORTED_AGENT", fmt.Sprintf("Unsupported AI agent %q", agentID))
		return
	}

	if err != nil {
		if errors.Is(err, context.Canceled) || r.Context().Err() != nil {
			writeErr(w, http.StatusRequestTimeout, "CANCELED", "Commit message generation canceled.")
			return
		}
		if errors.Is(err, context.DeadlineExceeded) {
			writeErr(w, http.StatusGatewayTimeout, "TIMEOUT", "Timed out generating commit message.")
			return
		}
		writeErr(w, http.StatusBadGateway, "GENERATION_FAILED", err.Error())
		return
	}

	cleaned := splitGeneratedCommitMessage(rawOutput)
	if strings.TrimSpace(cleaned) == "" {
		writeErr(w, http.StatusBadGateway, "UNPARSEABLE_OUTPUT", "Agent returned an empty commit message.")
		return
	}

	writeJSON(w, http.StatusOK, gitGenerateCommitMessageResponse{
		Message: cleaned,
		Agent:   agentID,
		Model:   model,
	})
}

func (s *Server) resolveCommitMessageAgent(requested, preferred string) (string, string, error) {
	req := strings.ToLower(strings.TrimSpace(requested))
	pref := strings.ToLower(strings.TrimSpace(preferred))
	findBinary := func(name, cached string) string {
		if cached != "" {
			if _, err := os.Stat(cached); err == nil {
				return cached
			}
		}
		if p, err := exec.LookPath(name); err == nil {
			return p
		}
		return ""
	}

	switch req {
	case "codex":
		if p := findBinary("codex", s.codexProbe.CLIPath); p != "" {
			return "codex", p, nil
		}
		return "", "", errors.New("Codex CLI is not installed or not found in PATH.")
	case "antigravity", "agy":
		if p := findBinary("agy", s.agyProbe.CLIPath); p != "" {
			return "antigravity", p, nil
		}
		return "", "", errors.New("Antigravity CLI (agy) is not installed or not found in PATH.")
	default:
		if pref == "antigravity" || pref == "agy" {
			if p := findBinary("agy", s.agyProbe.CLIPath); p != "" {
				return "antigravity", p, nil
			}
			if p := findBinary("codex", s.codexProbe.CLIPath); p != "" {
				return "codex", p, nil
			}
		} else {
			if p := findBinary("codex", s.codexProbe.CLIPath); p != "" {
				return "codex", p, nil
			}
			if p := findBinary("agy", s.agyProbe.CLIPath); p != "" {
				return "antigravity", p, nil
			}
		}
		return "", "", errors.New("No supported AI CLI found. Install Codex or Antigravity CLI to generate commit messages.")
	}
}

// attachCancelProcessTree ensures canceling the context terminates the entire child process tree
// (critical on Windows when launching npm .cmd shims like codex.cmd that spawn child node/exe processes).
func attachCancelProcessTree(cmd *exec.Cmd) {
	cmd.WaitDelay = 3 * time.Second
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		if runtime.GOOS == "windows" {
			killCmd := config.HideWindow(exec.Command("taskkill", "/PID", strconv.Itoa(cmd.Process.Pid), "/T", "/F"))
			_ = killCmd.Run()
		}
		return cmd.Process.Kill()
	}
}

func stripBackgroundHookEnv(env []string) []string {
	blocked := map[string]bool{
		"TAKO_SESSION_ID":       true,
		"TAKO_TERMINAL_ID":      true,
		"TAKO_DAEMON_URL":       true,
		"TAKO_HOOK_TOKEN":       true,
		"TAKO_HOOKS_DISABLED":   true,
		"CODEX_THREAD_ID":       true,
		"ANTIGRAVITY_SESSION":   true,
	}
	out := make([]string, 0, len(env)+1)
	for _, kv := range env {
		idx := strings.IndexByte(kv, '=')
		if idx <= 0 {
			continue
		}
		key := strings.ToUpper(kv[:idx])
		if blocked[key] {
			continue
		}
		out = append(out, kv)
	}
	out = append(out, "TAKO_HOOKS_DISABLED=1")
	return out
}

func (s *Server) resolveCodexHomeForWorkspace(cwd string) string {
	if s.Accounts == nil {
		return ""
	}
	// Check if a project matches this workspace and specifies a default Codex account.
	if s.Projects != nil {
		if projs, err := s.Projects.List(); err == nil {
			cleanCwd := strings.ToLower(filepath.Clean(cwd))
			bestLen := -1
			var bestAccID string
			for _, p := range projs {
				if p.DefaultCodexAccountID == nil || strings.TrimSpace(*p.DefaultCodexAccountID) == "" {
					continue
				}
				cleanRoot := strings.ToLower(filepath.Clean(p.CanonicalPath))
				if cleanCwd == cleanRoot || strings.HasPrefix(cleanCwd, cleanRoot+string(filepath.Separator)) {
					if len(cleanRoot) > bestLen {
						bestLen = len(cleanRoot)
						bestAccID = *p.DefaultCodexAccountID
					}
				}
			}
			if bestAccID != "" {
				if acc, err := s.Accounts.Get(bestAccID); err == nil && acc != nil && acc.HomePath != "" {
					return acc.HomePath
				}
			}
		}
	}
	// Fallback to global default Codex account.
	if accs, err := s.Accounts.List("codex"); err == nil {
		for _, acc := range accs {
			if acc.IsGlobalDefault && acc.HomePath != "" {
				return acc.HomePath
			}
		}
		for _, acc := range accs {
			if acc.HomePath != "" {
				return acc.HomePath
			}
		}
	}
	return ""
}

func (s *Server) runCodexCommitMessage(
	ctx context.Context,
	cwd, cliPath, prompt, model, effort string,
) (string, error) {
	args := []string{
		"exec",
		"--ephemeral",
		"--skip-git-repo-check",
		"-s", "read-only",
	}
	if model != "" {
		args = append(args, "--model", model)
	}
	if effort != "" {
		args = append(args, "-c", "model_reasoning_effort="+effort)
	}

	cmd := config.HideWindow(exec.CommandContext(ctx, cliPath, args...))
	attachCancelProcessTree(cmd)
	cmd.Dir = cwd
	var baseEnv []string
	if codexHome := s.resolveCodexHomeForWorkspace(cwd); codexHome != "" {
		baseEnv = providers.FilteredEnvWithCodexHome(codexHome)
	} else {
		baseEnv = os.Environ()
	}
	cmd.Env = stripBackgroundHookEnv(baseEnv)
	cmd.Stdin = strings.NewReader(prompt)

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		detail := excerptFailureOutput(stdout.String(), stderr.String())
		if detail != "" {
			return "", fmt.Errorf("Codex failed: %s", detail)
		}
		return "", fmt.Errorf("Codex exited with error: %w", err)
	}
	return stdout.String(), nil
}

type agyStreamInputEvent struct {
	Event   string                `json:"event"`
	Message agyStreamInputMessage `json:"message"`
}

type agyStreamInputMessage struct {
	Role    string                  `json:"role"`
	Content []agyStreamInputContent `json:"content"`
}

type agyStreamInputContent struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type agyStreamOutputEvent struct {
	Event  string                 `json:"event"`
	Result *agyStreamOutputResult `json:"result,omitempty"`
}

type agyStreamOutputResult struct {
	Status   string `json:"status"`
	Response string `json:"response"`
	Error    string `json:"error,omitempty"`
}

func (s *Server) runAntigravityCommitMessage(
	ctx context.Context,
	cwd, cliPath, prompt, model, effort string,
) (string, error) {
	providers.WaitAntigravityLaunchCooldown(ctx)
	if ctx.Err() != nil {
		return "", ctx.Err()
	}

	args := []string{
		"--print=",
		"--input-format=stream-json",
		"--output-format=stream-json",
		"--sandbox",
	}
	if model != "" {
		args = append(args, "--model", model)
	}
	if effort != "" {
		args = append(args, "--effort", effort)
	}

	payloadBytes, err := json.Marshal(agyStreamInputEvent{
		Event: "user",
		Message: agyStreamInputMessage{
			Role: "user",
			Content: []agyStreamInputContent{
				{Type: "text", Text: prompt},
			},
		},
	})
	if err != nil {
		return "", err
	}
	payloadBytes = append(payloadBytes, '\n')

	cmd := config.HideWindow(exec.CommandContext(ctx, cliPath, args...))
	attachCancelProcessTree(cmd)
	cmd.Dir = cwd
	cmd.Env = stripBackgroundHookEnv(os.Environ())
	cmd.Stdin = bytes.NewReader(payloadBytes)

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	providers.MarkAntigravityLaunchCooldown(2 * time.Second)
	runErr := cmd.Run()
	if runErr != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		if parsed, parseErr := parseAntigravityStreamOutput(stdout.String()); parseErr != nil && parsed == "" {
			if detail := excerptFailureOutput(stdout.String(), stderr.String()); detail != "" {
				return "", fmt.Errorf("Antigravity failed: %s", detail)
			}
			return "", parseErr
		}
		detail := excerptFailureOutput(stdout.String(), stderr.String())
		if detail != "" {
			return "", fmt.Errorf("Antigravity failed: %s", detail)
		}
		return "", fmt.Errorf("Antigravity exited with error: %w", runErr)
	}

	return parseAntigravityStreamOutput(stdout.String())
}

func parseAntigravityStreamOutput(stdout string) (string, error) {
	var finalResult *agyStreamOutputResult
	for _, rawLine := range strings.Split(stdout, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		var ev agyStreamOutputEvent
		if err := json.Unmarshal([]byte(line), &ev); err != nil {
			return "", errors.New("Antigravity returned invalid stream output.")
		}
		if ev.Event == "result" {
			if ev.Result == nil {
				return "", errors.New("Antigravity returned an incomplete result event.")
			}
			finalResult = ev.Result
			if finalResult.Status != "SUCCESS" {
				if strings.TrimSpace(finalResult.Error) != "" {
					return "", errors.New(strings.TrimSpace(finalResult.Error))
				}
				return "", errors.New("Antigravity reported an error.")
			}
		}
	}
	if finalResult == nil {
		return "", errors.New("Antigravity exited without returning a final result.")
	}
	return finalResult.Response, nil
}

func buildCommitMessagePrompt(branch, stagedSummary, stagedPatch, customPrompt string) string {
	patch := "(diff omitted — too large to read; infer the change from the staged file list above)"
	if strings.TrimSpace(stagedPatch) != "" {
		patch = truncateDiffForPrompt(stagedPatch, stagedDiffByteBudget)
	}

	var b strings.Builder
	b.WriteString("You are generating a single git commit message.\n")
	b.WriteString("Return only the commit message text. Do not include a preamble, quotes, or code fences.\n\n")
	b.WriteString("Rules:\n")
	b.WriteString("- First line: imperative mood, <= 72 chars, no trailing period.\n")
	b.WriteString("- Optional body: blank line, then short wrapped bullet points or prose explaining WHY.\n")
	b.WriteString("- Capture the primary user-visible or developer-visible change.\n")
	b.WriteString("- Use only the staged changes below as context.\n")
	b.WriteString("- Do not include \"Co-authored-by\" or other git trailers.\n\n")
	b.WriteString("Branch: ")
	b.WriteString(branch)
	b.WriteString("\n\nStaged files:\n")
	b.WriteString(limitTextSection(stagedSummary, stagedSummaryCharLimit))
	b.WriteString("\n\nStaged patch:\n```diff\n")
	b.WriteString(patch)
	b.WriteString("\n```")

	if trimmedCustom := strings.TrimSpace(customPrompt); trimmedCustom != "" {
		b.WriteString("\n\nAdditional user prompt:\n")
		b.WriteString(limitTextSection(trimmedCustom, customPromptCharLimit))
	}
	return b.String()
}

func trimUTF8Prefix(s string, maxBytes int) string {
	if maxBytes <= 0 {
		return ""
	}
	if len(s) <= maxBytes {
		return s
	}
	end := maxBytes
	for end > 0 && !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end]
}

func limitTextSection(value string, maxChars int) string {
	if len(value) <= maxChars {
		return value
	}
	prefix := trimUTF8Prefix(value, maxChars)
	omitted := len(value) - len(prefix)
	return fmt.Sprintf("%s\n\n[truncated: %d characters omitted]", prefix, omitted)
}

func splitDiffIntoFileSections(diff string) []string {
	const boundary = "\ndiff --git "
	var sections []string
	start := 0
	for {
		idx := strings.Index(diff[start:], boundary)
		if idx == -1 {
			break
		}
		next := start + idx
		sections = append(sections, diff[start:next+1])
		start = next + 1
	}
	sections = append(sections, diff[start:])
	return sections
}

func clipDiffSectionOnLineBoundary(section string, limit int) string {
	if len(section) <= limit {
		return section
	}
	if limit <= 0 {
		return ""
	}
	markerFor := func(omitted int) string {
		return fmt.Sprintf("\n...(diff truncated, %d bytes omitted)\n", omitted)
	}
	marker := markerFor(len(section))
	if len(marker) >= limit {
		return marker[:limit]
	}
	target := limit - len(marker)
	lineBreak := strings.LastIndexByte(section[:target], '\n')
	cut := target
	if lineBreak > target/2 {
		cut = lineBreak
	}
	omitted := len(section) - cut
	marker = markerFor(omitted)
	end := cut
	if maxEnd := limit - len(marker); end > maxEnd {
		end = maxEnd
	}
	if end < 0 {
		end = 0
	}
	return trimUTF8Prefix(section, end) + marker
}

func allocateDiffBudgetFairly(sizes []int, budget int) []int {
	alloc := make([]int, len(sizes))
	active := make([]int, len(sizes))
	for i := range sizes {
		active[i] = i
	}
	remaining := budget
	for len(active) > 0 && remaining > 0 {
		share := remaining / len(active)
		if share == 0 {
			break
		}
		var stillActive []int
		for _, i := range active {
			need := sizes[i] - alloc[i]
			grant := need
			if grant > share {
				grant = share
			}
			alloc[i] += grant
			remaining -= grant
			if grant < need {
				stillActive = append(stillActive, i)
			}
		}
		active = stillActive
	}
	return alloc
}

func truncateDiffForPrompt(diff string, budget int) string {
	if len(diff) <= budget {
		return diff
	}
	sections := splitDiffIntoFileSections(diff)
	if len(sections) <= 1 {
		return clipDiffSectionOnLineBoundary(diff, budget)
	}
	sizes := make([]int, len(sections))
	for i, sec := range sections {
		sizes[i] = len(sec)
	}
	allocs := allocateDiffBudgetFairly(sizes, budget)
	var b strings.Builder
	for i, sec := range sections {
		b.WriteString(clipDiffSectionOnLineBoundary(sec, allocs[i]))
	}
	return b.String()
}

var (
	reProgressPreamble = regexp.MustCompile(`(?i)^(generating|thinking)\b|^[.\x{2026}]+$`)
	reLeadingListMark  = regexp.MustCompile(`^(\s*)(?:[-*\x{2022}\x{25CF}]\s+|\d+[.)]\s+)`)
	reAnsiControl      = regexp.MustCompile(`\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b\r\n]*(?:\x07|\x1b\\))`)
)

func stripLeadingReasoningBlock(text string) string {
	tags := [][2]string{
		{"<think>", "</think>"},
		{"◁think▷", "◁/think▷"},
	}
	for _, pair := range tags {
		if !strings.HasPrefix(text, pair[0]) {
			continue
		}
		idx := strings.Index(text[len(pair[0]):], pair[1])
		if idx == -1 {
			return text
		}
		return strings.TrimSpace(text[len(pair[0])+idx+len(pair[1]):])
	}
	return text
}

func stripEnclosingFence(text string) string {
	if !strings.HasPrefix(text, "```") {
		return text
	}
	headerEnd := strings.IndexByte(text, '\n')
	if headerEnd == -1 {
		return text
	}
	info := text[3:headerEnd]
	for i := 0; i < len(info); i++ {
		c := info[i]
		isValid := (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '-' || c == '_'
		if !isValid {
			return text
		}
	}
	if !strings.HasSuffix(text, "```") {
		return text
	}
	closeStart := len(text) - 3
	if closeStart <= headerEnd || text[closeStart-1] != '\n' {
		return text
	}
	return strings.TrimSpace(text[headerEnd+1 : closeStart-1])
}

func cleanGeneratedCommitMessage(raw string) string {
	text := strings.ReplaceAll(raw, "\r\n", "\n")
	text = strings.TrimSpace(text)

	// Discard CLI progress preamble line before the actual answer.
	if nl := strings.IndexByte(text, '\n'); nl != -1 {
		firstLine := strings.TrimSpace(text[:nl])
		if reProgressPreamble.MatchString(firstLine) {
			text = strings.TrimSpace(text[nl+1:])
		}
	}

	text = stripLeadingReasoningBlock(text)
	text = stripEnclosingFence(text)
	text = strings.TrimSpace(reLeadingListMark.ReplaceAllString(text, "$1"))
	return text
}

func splitGeneratedCommitMessage(raw string) string {
	normalized := cleanGeneratedCommitMessage(raw)
	if normalized == "" {
		return ""
	}
	nl := strings.IndexByte(normalized, '\n')
	var subjectLine, body string
	if nl == -1 {
		subjectLine = normalized
	} else {
		subjectLine = normalized[:nl]
		body = strings.TrimSpace(normalized[nl+1:])
	}
	subject := strings.TrimRight(strings.TrimSpace(subjectLine), ".")
	subject = strings.TrimRight(subject, " \t")
	if subject == "" {
		return ""
	}
	if body != "" {
		return subject + "\n\n" + body
	}
	return subject
}

func excerptFailureOutput(stdout, stderr string) string {
	source := stderr
	if strings.TrimSpace(source) == "" {
		source = stdout
	}
	source = reAnsiControl.ReplaceAllString(source, "")
	var lines []string
	for _, raw := range strings.FieldsFunc(source, func(r rune) bool {
		return r == '\n' || r == '\r'
	}) {
		line := strings.TrimSpace(raw)
		if line != "" {
			lines = append(lines, line)
		}
	}
	if len(lines) == 0 {
		return ""
	}
	var joined string
	if len(lines) <= 3 {
		joined = strings.Join(lines, " ")
	} else {
		joined = strings.Join(lines[:2], " ") + " … " + lines[len(lines)-1]
	}
	if len(joined) > 240 {
		return strings.TrimSpace(trimUTF8Prefix(joined, 240)) + "…"
	}
	return joined
}
