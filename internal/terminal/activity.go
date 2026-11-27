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
			a.state = "idle"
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
		if a.isAgent && a.capturedTitle == "" {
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
			a.state = "idle"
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
	switch ev {
	case "SessionStart":
		if a.state == "" || a.state == "idle" {
			target = "idle"
		} else {
			target = "done"
		}
	case "UserPromptSubmit":
		target = "working"
		a.promptSubmitted = true
		if p := strings.TrimSpace(prompt); p != "" && !strings.HasPrefix(p, "/") && a.capturedTitle == "" {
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
	case "PreToolUse":
		tl := strings.ToLower(strings.TrimSpace(toolName))
		if strings.Contains(tl, "request_user_input") || strings.Contains(tl, "askuserquestion") || strings.Contains(tl, "ask_user_question") {
			target = "permission"
		} else {
			target = "working"
		}
	case "PermissionRequest":
		target = "permission"
	case "PostToolUse":
		target = "working"
	case "Stop", "Interrupt":
		target = "done"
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
func (a *activityTracker) OnOutput(raw []byte, now time.Time) (nextState string, changed bool, resetIdleAfter time.Duration) {
	if len(raw) == 0 {
		return a.state, false, 0
	}

	// Non-agent plain shells stay "idle", and hook-authoritative agents ignore noisy PTY heuristics.
	if !a.isAgent || a.hookAuthoritative {
		return a.state, false, 0
	}

	plain := stripANSI(raw)
	plainLower := strings.ToLower(plain)

	// 1. Detect permission / approval prompts (highest priority)
	if hasPermissionPrompt(plainLower) {
		if a.state != "permission" {
			a.state = "permission"
			return a.state, true, -1
		}
		return a.state, false, -1
	}

	// 2. Detect explicit turn-completion cues (instant 0ms transition to "done"!)
	// Check before active cues if the chunk does NOT contain an active interrupt/spinner cue.
	activeCue := hasActiveWorkCue(plain, plainLower)
	if a.state == "working" && !activeCue && hasTurnCompleteCue(plainLower) {
		a.state = "done"
		return a.state, true, -1
	}

	// 3. Detect explicit active work cues (spinners, "esc to interrupt", "thinking", etc.)
	if activeCue {
		a.lastActiveCueAt = now
		a.promptSubmitted = true
		if a.state != "working" {
			a.state = "working"
			return a.state, true, activeIdleTimeout
		}
		return a.state, false, activeIdleTimeout
	}

	// 4. Ignore startup banner, resize redraw, and recent typing echo noise
	if now.Sub(a.startedAt) < startupGraceWindow && !a.promptSubmitted {
		return a.state, false, 0
	}
	if !a.lastResizeAt.IsZero() && now.Sub(a.lastResizeAt) < resizeGraceWindow {
		return a.state, false, 0
	}
	if !a.lastKeyAt.IsZero() && now.Sub(a.lastKeyAt) < keyEchoGraceWindow && a.state != "working" {
		return a.state, false, 0
	}

	// 5. Substantial output after a prompt was submitted indicates active generation
	if a.promptSubmitted && len(strings.TrimSpace(plain)) >= 20 {
		timeout := normalIdleTimeout
		if !a.lastActiveCueAt.IsZero() && now.Sub(a.lastActiveCueAt) < 15*time.Second {
			timeout = activeIdleTimeout
		}
		if a.state != "working" {
			a.state = "working"
			return a.state, true, timeout
		}
		return a.state, false, timeout
	}

	return a.state, false, 0
}

// OnIdleTimeout is called when no qualifying output arrived within the active idle window.
func (a *activityTracker) OnIdleTimeout() (nextState string, changed bool) {
	if !a.isAgent || a.hookAuthoritative || a.state != "working" {
		return a.state, false
	}
	a.state = "done"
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
