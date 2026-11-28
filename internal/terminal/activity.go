package terminal

import (
	"bytes"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	startupGraceWindow = 1600 * time.Millisecond
	resizeGraceWindow  = 450 * time.Millisecond
	keyEchoGraceWindow = 350 * time.Millisecond
	normalIdleTimeout  = 3200 * time.Millisecond
	activeIdleTimeout  = 8500 * time.Millisecond
)

// activityTracker implements a multi-signal state machine for AI coding agents
// (Codex, Antigravity) running inside ConPTY. It filters out startup banners,
// terminal resize repaints, and keystroke echo while recognizing active spinners,
// thinking cues, permission/approval prompts, instant turn completion, and first prompt title.
type activityTracker struct {
	isAgent           bool
	hookAuthoritative bool
	startedAt         time.Time
	lastResizeAt      time.Time
	lastKeyAt         time.Time
	lastSubmitAt      time.Time
	lastActiveCueAt   time.Time
	promptSubmitted   bool
	state             string
	inputBuf          []byte
	capturedTitle     string
	oscTitle          string
	manualTitle       bool
}

func newActivityTracker(command, title string) *activityTracker {
	cmdLower := strings.ToLower(strings.TrimSpace(command))
	titleLower := strings.ToLower(strings.TrimSpace(title))
	isAgent := strings.Contains(cmdLower, "codex") ||
		strings.Contains(cmdLower, "agy") ||
		strings.Contains(titleLower, "codex") ||
		strings.Contains(titleLower, "agy") ||
		strings.Contains(titleLower, "antigravity")
	return &activityTracker{
		isAgent:   isAgent,
		startedAt: time.Now(),
		state:     "idle",
	}
}

// OnResize suppresses false "working" transitions caused by ConPTY redrawing on resize.
func (a *activityTracker) OnResize(now time.Time) {
	a.lastResizeAt = now
}

// OnManualRename locks the tab title so neither OSC sequences nor prompt capture overwrite it.
func (a *activityTracker) OnManualRename() {
	a.manualTitle = true
}

// OnInput records user keystrokes. Typing normal characters suppresses echo-induced
// "working" transitions; pressing Enter arms prompt execution and captures the first
// prompt line as a live tab title; answering a permission prompt clears "permission".
func (a *activityTracker) OnInput(data []byte, now time.Time) (nextState string, changed bool, newTitle string) {
	if len(data) == 0 {
		return a.state, false, ""
	}
	hasEnter := bytes.IndexByte(data, '\r') >= 0 || bytes.IndexByte(data, '\n') >= 0
	hasCtrlCOrEsc := bytes.IndexByte(data, 0x03) >= 0 || (len(data) == 1 && data[0] == 0x1b)

	if hasCtrlCOrEsc {
		a.promptSubmitted = false
		a.inputBuf = a.inputBuf[:0]
		if a.state == "working" || a.state == "permission" {
			a.state = "interrupted"
			return a.state, true, ""
		}
		return a.state, false, ""
	}

	// Accumulate typed text for instant first-prompt tab title capture (agent tabs only)
	if a.isAgent && a.capturedTitle == "" && a.state != "permission" {
		// Ignore ANSI escape sequences (arrow keys, paste brackets, etc.)
		if !(len(data) > 1 && data[0] == 0x1b) {
			for _, b := range data {
				switch b {
				case '\r', '\n':
					// Handled below
				case 0x7f, 0x08: // Backspace
					if len(a.inputBuf) > 0 {
						// Trim last UTF-8 rune
						_, size := utf8.DecodeLastRune(a.inputBuf)
						if size > 0 && size <= len(a.inputBuf) {
							a.inputBuf = a.inputBuf[:len(a.inputBuf)-size]
						} else {
							a.inputBuf = a.inputBuf[:len(a.inputBuf)-1]
						}
					}
				case 0x15: // Ctrl+U clear line
					a.inputBuf = a.inputBuf[:0]
				default:
					if b >= 0x20 && len(a.inputBuf) < 256 {
						a.inputBuf = append(a.inputBuf, b)
					}
				}
			}
		}
	}

	if hasEnter {
		a.promptSubmitted = true
		a.lastSubmitAt = now
		if a.isAgent && !a.manualTitle && a.capturedTitle == "" {
			candidate := strings.TrimSpace(string(a.inputBuf))
			a.inputBuf = a.inputBuf[:0]
			// Skip slash commands like /permissions or /status as session titles
			if candidate != "" && !strings.HasPrefix(candidate, "/") {
				runes := []rune(candidate)
				if len(runes) > 64 {
					candidate = string(runes[:64]) + "…"
				}
				a.capturedTitle = candidate
				newTitle = candidate
			}
		}
		if a.state == "permission" {
			a.state = "working"
			return a.state, true, newTitle
		}
		return a.state, false, newTitle
	}

	a.lastKeyAt = now
	if a.state == "permission" {
		b := data[0]
		if b == 'y' || b == 'Y' || b == 'a' || b == 'A' || b == '1' || b == '2' {
			a.state = "working"
			a.promptSubmitted = true
			a.lastSubmitAt = now
			return a.state, true, ""
		}
		if b == 'n' || b == 'N' || b == '3' {
			a.state = "interrupted"
			a.promptSubmitted = false
			return a.state, true, ""
		}
	}
	return a.state, false, ""
}

// OnHookEvent applies an authoritative lifecycle event reported directly by Codex hooks.json.
// Once a hook event is received, PTY byte heuristics are suppressed for this terminal so
// status transitions happen instantaneously (0ms) with zero false positives.
func (a *activityTracker) OnHookEvent(eventName, toolName, prompt string) (nextState string, changed bool, newTitle string) {
	ev := strings.TrimSpace(eventName)
	if ev == "" {
		return a.state, false, ""
	}
	a.isAgent = true
	a.hookAuthoritative = true

	var target string
	evNorm := strings.NewReplacer("_", "", "-", "", " ", "").Replace(strings.ToLower(ev))
	switch evNorm {
	case "sessionstart":
		a.promptSubmitted = false
		if a.state == "" || a.state == "idle" || a.state == "interrupted" {
			target = "idle"
		} else {
			target = "done"
		}
	case "userpromptsubmit", "preinvocation":
		target = "working"
		a.promptSubmitted = true
		if p := strings.TrimSpace(prompt); p != "" && !strings.HasPrefix(p, "/") && !a.manualTitle && a.capturedTitle == "" {
			if idx := strings.IndexAny(p, "\r\n"); idx >= 0 {
				p = strings.TrimSpace(p[:idx])
			}
			runes := []rune(p)
			if len(runes) > 64 {
				p = string(runes[:64]) + "…"
			}
			if p != "" {
				a.capturedTitle = p
				newTitle = p
			}
		}
	case "pretooluse":
		tl := strings.ToLower(strings.TrimSpace(toolName))
		if strings.Contains(tl, "request_user_input") || strings.Contains(tl, "askuserquestion") || strings.Contains(tl, "ask_user_question") {
			target = "permission"
		} else {
			target = "working"
		}
	case "permissionrequest":
		target = "permission"
	case "posttooluse", "postinvocation":
		target = "working"
	case "interrupt":
		target = "interrupted"
		a.promptSubmitted = false
	case "stop", "agentturncomplete":
		a.promptSubmitted = false
		if a.state == "interrupted" || a.state == "failed" {
			target = a.state
		} else {
			target = "done"
		}
	default:
		return a.state, false, ""
	}

	if target != "" && target != a.state {
		a.state = target
		return a.state, true, newTitle
	}
	return a.state, false, newTitle
}

// OnOutput analyzes a coalesced PTY output frame and returns:
// - nextState: updated activity state
// - changed: whether state transitioned
// - resetIdleAfter: >0 to arm/reset the silence timer, 0 to leave unchanged, <0 to stop the timer
// - newTitle: sanitized OSC title emitted by the running agent/CLI (empty if unchanged or ignored)
func (a *activityTracker) OnOutput(raw []byte, now time.Time) (nextState string, changed bool, resetIdleAfter time.Duration, newTitle string) {
	if len(raw) == 0 {
		return a.state, false, 0, ""
	}

	// Capture agent/CLI OSC window titles (ESC ] 0;... BEL/ST or ESC ] 2;... BEL/ST)
	// even when hookAuthoritative is true, unless the user manually renamed the tab.
	if !a.manualTitle {
		if osc := extractOSCTitle(raw); osc != "" && osc != a.oscTitle {
			a.oscTitle = osc
			a.capturedTitle = osc
			newTitle = osc
		}
	}

	// Non-agent plain shells stay "idle".
	if !a.isAgent {
		return a.state, false, 0, newTitle
	}

	plain := stripANSI(raw)
	plainLower := strings.ToLower(plain)

	// Even when hooks are authoritative, agent CLIs (Codex/Antigravity) often abort a turn on
	// quota/rate-limit/capacity/reconnect errors by painting a native notice without firing Stop.
	if a.state == "working" {
		if hasFatalTurnAbortCue(plain, plainLower) {
			a.state = "failed"
			a.promptSubmitted = false
			return a.state, true, -1, newTitle
		}
		if hasNativeInterruptCue(plain, plainLower) {
			a.state = "interrupted"
			a.promptSubmitted = false
			return a.state, true, -1, newTitle
		}
	}

	// Hook-authoritative agents ignore noisy general PTY heuristics beyond fatal abort notices above.
	if a.hookAuthoritative {
		return a.state, false, 0, newTitle
	}

	// 1. Detect permission / approval prompts (highest priority)
	if hasPermissionPrompt(plainLower) {
		if a.state != "permission" {
			a.state = "permission"
			return a.state, true, -1, newTitle
		}
		return a.state, false, -1, newTitle
	}

	// 2. Detect explicit turn-completion cues (instant 0ms transition to "done"!)
	// Check before active cues if the chunk does NOT contain an active interrupt/spinner cue.
	activeCue := hasActiveWorkCue(plain, plainLower)
	if a.state == "working" && !activeCue && hasTurnCompleteCue(plainLower) {
		a.state = "done"
		a.promptSubmitted = false
		return a.state, true, -1, newTitle
	}

	// 3. Detect explicit active work cues (spinners, "esc to interrupt", "thinking", etc.)
	if activeCue {
		a.lastActiveCueAt = now
		a.promptSubmitted = true
		if a.state != "working" {
			a.state = "working"
			return a.state, true, activeIdleTimeout, newTitle
		}
		return a.state, false, activeIdleTimeout, newTitle
	}

	// 4. Ignore startup banner, resize redraw, and recent typing echo noise
	if now.Sub(a.startedAt) < startupGraceWindow && !a.promptSubmitted {
		return a.state, false, 0, newTitle
	}
	if !a.lastResizeAt.IsZero() && now.Sub(a.lastResizeAt) < resizeGraceWindow {
		return a.state, false, 0, newTitle
	}
	if !a.lastKeyAt.IsZero() && now.Sub(a.lastKeyAt) < keyEchoGraceWindow && a.state != "working" {
		return a.state, false, 0, newTitle
	}

	// 5. Substantial output after a prompt was submitted indicates active generation
	if a.promptSubmitted && len(strings.TrimSpace(plain)) >= 20 {
		timeout := normalIdleTimeout
		if !a.lastActiveCueAt.IsZero() && now.Sub(a.lastActiveCueAt) < 15*time.Second {
			timeout = activeIdleTimeout
		}
		if a.state != "working" {
			a.state = "working"
			return a.state, true, timeout, newTitle
		}
		return a.state, false, timeout, newTitle
	}

	return a.state, false, 0, newTitle
}

// OnIdleTimeout is called when no qualifying output arrived within the active idle window.
func (a *activityTracker) OnIdleTimeout() (nextState string, changed bool) {
	if !a.isAgent || a.hookAuthoritative || a.state != "working" {
		return a.state, false
	}
	a.state = "done"
	a.promptSubmitted = false
	return a.state, true
}

func hasTurnCompleteCue(plainLower string) bool {
	cues := []string{
		"worked for ",
		"ask codex to do anything",
		"? for shortcuts",
		"for agents · ? for shortcuts",
		"for agents  ? for shortcuts",
	}
	for _, cue := range cues {
		if strings.Contains(plainLower, cue) {
			return true
		}
	}
	return false
}

// hasFatalTurnAbortCue detects terminal turn-abort notices (usage/quota limits, model capacity,
// exhausted retries, reconnect failure) where agent CLIs stop working without emitting a Stop hook.
func hasFatalTurnAbortCue(plain, plainLower string) bool {
	// Never trip while the CLI is still actively retrying/reconnecting.
	if strings.Contains(plainLower, "retrying") || strings.Contains(plainLower, "reconnecting...") {
		return false
	}

	// Unmistakable fatal notices (Codex / Antigravity / OpenAI / Gemini APIs)
	strongCues := []string{
		"you've hit your usage limit",
		"hit your usage limit",
		"usage limit reached",
		"usage limit exceeded",
		"selected model is at capacity",
		"automatic reconnect could not restore this session",
		"exceeded retry limit",
		"stream disconnected before completion",
		"insufficient_quota",
		"model quota reached",
		"exhausted your capacity",
		"out of credits",
	}
	for _, cue := range strongCues {
		if strings.Contains(plainLower, cue) {
			return true
		}
	}

	// Broader rate-limit / quota cues require a native error/warning glyph (■ or ⚠) or error prefix
	// so ordinary code/chat text discussing rate limits never causes a false positive.
	hasNoticeGlyph := strings.ContainsRune(plain, '■') || strings.ContainsRune(plain, '⚠') ||
		strings.Contains(plainLower, "error:") || strings.Contains(plainLower, "api error")
	if !hasNoticeGlyph {
		return false
	}
	guardedCues := []string{
		"usage limit",
		"rate limit exceeded",
		"rate limit reached",
		"quota exceeded",
		"resource_exhausted",
		"too many requests",
		"credit limit",
	}
	for _, cue := range guardedCues {
		if strings.Contains(plainLower, cue) {
			return true
		}
	}
	return false
}

func hasNativeInterruptCue(plain, plainLower string) bool {
	return strings.ContainsRune(plain, '■') && strings.Contains(plainLower, "conversation interrupted")
}

func hasActiveWorkCue(plain, plainLower string) bool {
	// Standard CLI Braille spinner glyphs (U+2800..U+28FF) used by Codex, AGY, Ora, Ink
	for _, r := range plain {
		if r >= 0x2801 && r <= 0x28ff {
			return true
		}
	}
	cues := []string{
		"esc to interrupt",
		"ctrl+c to interrupt",
		"thinking...",
		"working...",
		"compacting conversation",
		"running command",
		"searching files",
		"applying patch",
	}
	for _, cue := range cues {
		if strings.Contains(plainLower, cue) {
			return true
		}
	}
	return false
}

func hasPermissionPrompt(plainLower string) bool {
	cues := []string{
		"would you like to run",
		"allow this command",
		"allow command",
		"approve this",
		"do you want to proceed",
		"press enter to confirm",
		"yes, proceed",
		"yes, allow",
		"approve once",
		"allow for this session",
		"waiting for approval",
		"needs approval",
	}
	for _, cue := range cues {
		if strings.Contains(plainLower, cue) {
			return true
		}
	}
	return false
}

// stripANSI removes ANSI CSI, OSC, and 2-byte ESC sequences without regex allocations.
func stripANSI(b []byte) string {
	var out strings.Builder
	out.Grow(len(b))
	n := len(b)
	for i := 0; i < n; {
		c := b[i]
		if c == 0x1b { // ESC
			if i+1 >= n {
				break
			}
			next := b[i+1]
			switch next {
			case '[': // CSI: ESC [ ... final byte 0x40..0x7E
				i += 2
				for i < n && (b[i] < 0x40 || b[i] > 0x7e) {
					i++
				}
				if i < n {
					i++
				}
				continue
			case ']': // OSC: ESC ] ... BEL or ST (ESC \)
				i += 2
				for i < n {
					if b[i] == 0x07 {
						i++
						break
					}
					if b[i] == 0x1b && i+1 < n && b[i+1] == '\\' {
						i += 2
						break
					}
					i++
				}
				continue
			default:
				i += 2
				continue
			}
		}
		if c < 0x20 && c != '\n' && c != '\r' && c != '\t' {
			i++
			continue
		}
		r, size := utf8.DecodeRune(b[i:])
		if r == utf8.RuneError && size == 1 {
			i++
			continue
		}
		out.WriteRune(r)
		i += size
	}
	return out.String()
}

// extractOSCTitle scans raw PTY bytes for OSC 0 or OSC 2 window title sequences
// (ESC ] 0;<title> BEL/ST or ESC ] 2;<title> BEL/ST) and returns the last
// sanitized meaningful title found in the frame.
func extractOSCTitle(b []byte) string {
	var best string
	n := len(b)
	for i := 0; i+3 < n; i++ {
		if b[i] != 0x1b || b[i+1] != ']' {
			continue
		}
		code := b[i+2]
		if (code != '0' && code != '2') || b[i+3] != ';' {
			continue
		}
		start := i + 4
		end := start
		terminated := false
		for end < n {
			if b[end] == 0x07 {
				terminated = true
				break
			}
			if b[end] == 0x1b && end+1 < n && b[end+1] == '\\' {
				terminated = true
				break
			}
			// Guard against unterminated or absurdly long OSC payloads
			if end-start > 256 {
				break
			}
			end++
		}
		if terminated && end > start {
			if clean := sanitizeOSCTitle(string(b[start:end])); clean != "" {
				best = clean
			}
		}
		i = end
	}
	return best
}

func sanitizeOSCTitle(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	// Strip leading spinner glyphs, bullets, sparkles, and whitespace
	for len(s) > 0 {
		r, size := utf8.DecodeRuneInString(s)
		if r == utf8.RuneError && size == 1 {
			s = s[1:]
			continue
		}
		if (r >= 0x2800 && r <= 0x28ff) ||
			r == '✳' || r == '✻' || r == '✽' || r == '✢' ||
			r == '·' || r == '•' || r == '●' || r == '○' ||
			r == '◆' || r == '◇' || r == '▶' || r == '▸' ||
			r == '⚡' || r == ' ' || r == '\t' || r == '-' {
			s = s[size:]
			continue
		}
		break
	}
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	// Strip blinking status bracket prefixes like "[!] ", "[.] ", "[ ] ", "[*] "
	for strings.HasPrefix(s, "[") {
		closeIdx := strings.IndexByte(s, ']')
		if closeIdx > 0 && closeIdx <= 4 {
			s = strings.TrimSpace(s[closeIdx+1:])
			continue
		}
		break
	}
	// Strip leading status alert prefixes like "Action Required | ", "Needs Approval: "
	alertPrefixes := []string{
		"action required",
		"approval required",
		"needs approval",
		"waiting for approval",
		"permission required",
		"input required",
	}
	for _, pfx := range alertPrefixes {
		if len(s) >= len(pfx) && strings.EqualFold(s[:len(pfx)], pfx) {
			rest := strings.TrimSpace(s[len(pfx):])
			if rest == "" {
				return ""
			}
			if strings.HasPrefix(rest, "|") || strings.HasPrefix(rest, ":") || strings.HasPrefix(rest, "-") || strings.HasPrefix(rest, "·") || strings.HasPrefix(rest, "—") {
				s = strings.TrimSpace(strings.TrimLeft(rest, "|:-·— \t"))
			}
			break
		}
	}
	if s == "" {
		return ""
	}
	// Strip trailing " | <project/folder>" suffix emitted by Codex CLI OSC titles
	if idx := strings.LastIndex(s, " | "); idx > 0 {
		if left := strings.TrimSpace(s[:idx]); left != "" {
			s = left
		}
	}
	lower := strings.ToLower(s)
	// Ignore noisy Windows executable paths and generic shell/app titles
	if strings.HasSuffix(lower, ".exe") ||
		strings.Contains(lower, `\windows\system32\`) ||
		strings.Contains(lower, `/windows/system32/`) ||
		strings.HasPrefix(lower, "administrator:") ||
		strings.HasPrefix(lower, "select ") {
		return ""
	}
	switch lower {
	case "powershell", "windows powershell", "pwsh", "cmd", "command prompt",
		"bash", "sh", "zsh", "fish", "terminal",
		"codex", "openai codex", "claude", "claude code", "agy", "antigravity", "tako":
		return ""
	}
	runes := []rune(s)
	if len(runes) > 64 {
		s = string(runes[:64]) + "…"
	}
	return s
}
