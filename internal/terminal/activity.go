package terminal

import (
	"bytes"
	"crypto/sha256"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	startupGraceWindow                     = 1600 * time.Millisecond
	resizeGraceWindow                      = 450 * time.Millisecond
	keyEchoGraceWindow                     = 350 * time.Millisecond
	normalIdleTimeout                      = 3200 * time.Millisecond
	activeIdleTimeout                      = 8500 * time.Millisecond
	hookSilenceBeforeProgramStatusFallback = 2 * time.Minute
	rolloutCompleteHookGrace               = 600 * time.Millisecond
)

// activityTracker implements an Orca-aligned structured state machine for AI coding agents
// (Codex, Antigravity) running inside ConPTY:
//   - Authoritative lifecycle hooks + Codex rollout .jsonl events own root turn state, verdicts
//     ("done", "failed", "interrupted"), subagent holds, and Antigravity background command monitoring.
//   - Raw visible PTY stdout text is NEVER scraped for errors/failures (preventing false red dots
//     when agents read error logs, quota docs, or Playwright test results).
//   - In-band structured OSC 7501 (Program Status Protocol) yields to hooks unless hooks go silent
//     for 2 minutes, matching Orca's hook-precedence.ts.
type activityTracker struct {
	isAgent           bool
	hookAuthoritative bool
	lastHookAt        time.Time
	retiredTurns      map[string]bool
	turnClosed        bool
	promptIdentity    string
	seenPrompts       map[[sha256.Size]byte]bool
	uniquePrompt      bool

	leadState   string // "idle" | "working" | "permission" | "done"
	leadOutcome string // "" | "success" | "failure" | "cancellation" (only meaningful when leadState == "done")

	codexSubagents             map[string]string // agent_id -> "working" | "permission"
	codexRollout               *codexRolloutTracker
	pendingRolloutCompleteTurn string
	pendingRolloutCompleteAt   time.Time

	agySubagentParent      string
	agyOpenSubagents       map[string]bool
	agySubagentStates      map[string]string
	agyOpenCommands        map[string]bool
	agyCompletedTranscript string

	startedAt       time.Time
	lastResizeAt    time.Time
	lastKeyAt       time.Time
	lastSubmitAt    time.Time
	lastActiveCueAt time.Time
	promptSubmitted bool
	state           string
	inputBuf        []byte
	osc7501Carry    string
	oscTitleCarry   []byte
	capturedTitle   string
	oscTitle        string
	manualTitle     bool
	providerTitle   bool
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
		isAgent:      isAgent,
		startedAt:    time.Now(),
		leadState:    "idle",
		state:        "idle",
		codexRollout: newCodexRolloutTracker(),
	}
}

func isInteractiveQuestionTool(toolName string) bool {
	tl := strings.ToLower(strings.TrimSpace(toolName))
	return strings.Contains(tl, "request_user_input") ||
		strings.Contains(tl, "askuserquestion") ||
		strings.Contains(tl, "ask_user_question") ||
		tl == "ask_question" ||
		tl == "ask_permission"
}

// recomputeState folds leadState + leadOutcome + live child work into the combined ActivityState,
// matching Orca's foldAgentLeadStatus + agentVerdictDisplayMark + rankWorktreeStatus rules.
func (a *activityTracker) recomputeState() (nextState string, changed bool) {
	hasChildWaiting := false
	hasChildWorking := len(a.agyOpenSubagents) > 0
	for id := range a.agyOpenSubagents {
		if a.agySubagentStates[id] == "permission" {
			hasChildWaiting = true
		}
	}
	for _, st := range a.codexSubagents {
		if st == "permission" {
			hasChildWaiting = true
		} else if st == "working" {
			hasChildWorking = true
		}
	}

	var target string
	switch {
	case a.leadState == "permission" || a.leadState == "waiting" || a.leadState == "blocked":
		target = a.leadState
	case hasChildWaiting:
		target = "permission"
	case a.leadState == "done" && a.leadOutcome == "failure":
		// Mirrors Orca: main-agent failure outranks surviving child work; only a human wait comes first.
		target = "failed"
	case a.leadState == "working":
		target = "working"
	case a.leadState == "done":
		if hasChildWorking {
			target = "working"
		} else if len(a.agyOpenCommands) > 0 {
			target = "monitoring"
		} else {
			switch a.leadOutcome {
			case "cancellation":
				target = "interrupted"
			case "success":
				target = "done"
			default:
				target = "idle"
			}
		}
	default:
		if hasChildWorking {
			target = "working"
		} else {
			target = "idle"
		}
	}

	if target != a.state {
		a.state = target
		return a.state, true
	}
	return a.state, false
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
		if a.state == "working" || a.state == "permission" || a.state == "waiting" || a.state == "blocked" || a.state == "monitoring" {
			// Do not close turnClosed here: if Esc only interrupted a background command or closed
			// a TUI popup while the agent turn continues, the next PreToolUse/PostToolUse hook
			// seamlessly restores "working"; if the turn actually ended, trailing Stop preserves "interrupted".
			a.leadState = "done"
			a.leadOutcome = "cancellation"
			next, ch := a.recomputeState()
			return next, ch, ""
		}
		return a.state, false, ""
	}

	// Accumulate typed text for instant first-prompt tab title capture (agent tabs only)
	if a.isAgent && a.capturedTitle == "" && a.state != "permission" && a.state != "waiting" && a.state != "blocked" {
		// Ignore ANSI escape sequences (arrow keys, paste brackets, etc.)
		if !(len(data) > 1 && data[0] == 0x1b) {
			for _, b := range data {
				switch b {
				case '\r', '\n':
					// Handled below
				case 0x7f, 0x08: // Backspace
					if len(a.inputBuf) > 0 {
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
		a.lastKeyAt = time.Time{}
		if a.isAgent && !a.manualTitle && a.capturedTitle == "" {
			candidate := strings.TrimSpace(string(a.inputBuf))
			a.inputBuf = a.inputBuf[:0]
			if candidate != "" && !strings.HasPrefix(candidate, "/") {
				runes := []rune(candidate)
				if len(runes) > 64 {
					candidate = string(runes[:64]) + "…"
				}
				a.capturedTitle = candidate
				newTitle = candidate
			}
		}
		if a.state == "done" && !a.hookAuthoritative {
			a.leadState = "idle"
			a.leadOutcome = ""
			next, ch := a.recomputeState()
			return next, ch, newTitle
		}
		if a.state == "done" && a.hookAuthoritative {
			// Keep hook-authoritative enter aligned with existing behavior: clear settled green check to idle
			// while waiting for the next turn's UserPromptSubmit hook.
			a.leadState = "idle"
			a.leadOutcome = ""
			next, ch := a.recomputeState()
			return next, ch, newTitle
		}
		if a.state == "permission" || a.state == "waiting" || a.state == "blocked" {
			a.leadState = "working"
			a.leadOutcome = ""
			next, ch := a.recomputeState()
			return next, ch, newTitle
		}
		return a.state, false, newTitle
	}

	a.lastKeyAt = now
	if a.state == "permission" || a.state == "waiting" || a.state == "blocked" {
		b := data[0]
		if b == 'y' || b == 'Y' || b == 'a' || b == 'A' || b == '1' || b == '2' {
			a.leadState = "working"
			a.leadOutcome = ""
			a.promptSubmitted = true
			a.lastSubmitAt = now
			next, ch := a.recomputeState()
			return next, ch, ""
		}
		if b == 'n' || b == 'N' || b == '3' {
			a.leadState = "done"
			a.leadOutcome = "cancellation"
			a.promptSubmitted = false
			next, ch := a.recomputeState()
			return next, ch, ""
		}
	}
	return a.state, false, ""
}

// OnHookEvent applies an authoritative root lifecycle event reported by Codex or Antigravity hooks.
func (a *activityTracker) OnHookEvent(eventName, toolName, prompt string) (nextState string, changed bool, newTitle string) {
	ev := strings.TrimSpace(eventName)
	if ev == "" {
		return a.state, false, ""
	}
	a.isAgent = true
	a.hookAuthoritative = true
	a.lastHookAt = time.Now()
	a.pendingRolloutCompleteTurn = ""

	evNorm := strings.NewReplacer("_", "", "-", "", " ", "").Replace(strings.ToLower(ev))
	switch evNorm {
	case "sessionstart":
		return a.state, false, ""
	case "userpromptsubmit", "preinvocation":
		a.leadState = "working"
		a.leadOutcome = ""
		a.promptSubmitted = true
		if a.codexRollout != nil {
			a.codexRollout.rootInterrupted = false
		}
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
		if isInteractiveQuestionTool(toolName) {
			a.leadState = "permission"
		} else {
			a.leadState = "working"
		}
		a.leadOutcome = ""
	case "permissionrequest":
		a.leadState = "permission"
		a.leadOutcome = ""
	case "posttooluse", "postinvocation":
		a.leadState = "working"
		a.leadOutcome = ""
	case "turnfailed":
		a.leadState = "done"
		a.leadOutcome = "failure"
		a.promptSubmitted = false
	case "interrupt":
		a.leadState = "done"
		a.leadOutcome = "cancellation"
		a.promptSubmitted = false
	case "stop", "agentturncomplete":
		a.promptSubmitted = false
		if a.leadState == "done" && (a.leadOutcome == "cancellation" || a.leadOutcome == "failure") {
			// Late Stop on an already cancelled/failed turn restates its verdict.
		} else {
			a.leadState = "done"
			a.leadOutcome = "success"
		}
	default:
		return a.state, false, ""
	}

	next, ch := a.recomputeState()
	return next, ch, newTitle
}

// reconcileCodexRollout applies turn-end and subagent changes read from Codex's .jsonl rollout.
func (a *activityTracker) reconcileCodexRollout(info *Info, now time.Time) (nextState string, changed bool, completed bool, reply string) {
	if a.codexRollout == nil {
		return a.state, false, false, ""
	}
	tid := currentTurnIDFromActivityKey(info.ActivityTurnID)
	if tid == "" && strings.HasPrefix(info.ActivityTurnID, "local/") {
		tid = a.codexRollout.rootTurnID
	}

	if (a.leadState == "working" || a.leadState == "permission") && !a.turnClosed {
		endVerdict := a.codexRollout.turnEnd(tid)
		switch {
		case endVerdict == "failed":
			// Codex emits no Stop hook when a turn aborts on quota/capacity/API error;
			// rollout JSONL task_complete/turn_complete (error != null) is authoritative.
			if strings.HasPrefix(info.ActivityTurnID, "local/") && info.NativeSessionID != "" && tid != "" {
				info.ActivityTurnID = info.NativeSessionID + "/" + tid
			}
			a.leadState = "done"
			a.leadOutcome = "failure"
			a.turnClosed = true
			a.promptSubmitted = false
			a.pendingRolloutCompleteTurn = ""
			a.lastHookAt = now
			if len(a.codexRollout.children) == 0 {
				clear(a.codexSubagents)
			}

		case endVerdict == "completed" && tid != "":
			// Give an in-flight HTTP Stop hook a brief grace window to arrive first;
			// if Codex skipped Stop (e.g. /review), complete cleanly from the rollout.
			if a.pendingRolloutCompleteTurn != tid {
				a.pendingRolloutCompleteTurn = tid
				a.pendingRolloutCompleteAt = now
			} else if now.Sub(a.pendingRolloutCompleteAt) >= rolloutCompleteHookGrace {
				if strings.HasPrefix(info.ActivityTurnID, "local/") && info.NativeSessionID != "" {
					info.ActivityTurnID = info.NativeSessionID + "/" + tid
				}
				a.leadState = "done"
				a.leadOutcome = "success"
				a.turnClosed = true
				a.promptSubmitted = false
				a.pendingRolloutCompleteTurn = ""
				a.lastHookAt = now
				reply = a.codexRollout.turnReplies[tid]
				if len(a.codexRollout.children) == 0 {
					clear(a.codexSubagents)
				}
				completed = true
			}

		case a.codexRollout.rootInterrupted:
			a.leadState = "done"
			a.leadOutcome = "cancellation"
			a.turnClosed = true
			a.promptSubmitted = false
			a.pendingRolloutCompleteTurn = ""
			a.lastHookAt = now
		}
	}

	prev := a.state
	nextState, changed = a.recomputeState()
	if !completed && changed && prev != "done" && nextState == "done" && a.turnClosed && a.leadOutcome == "success" {
		completed = true
	}
	return nextState, changed, completed, reply
}

// OnOutput analyzes a coalesced PTY output frame:
//   - Extracts OSC 0/2 window titles and structured OSC 7501 Program Status reports.
//   - Never scrapes raw visible terminal text when hookAuthoritative is true (nor guesses "failed"
//     from terminal text in hookless mode), matching Orca's structured-only PTY architecture.
func (a *activityTracker) OnOutput(raw []byte, now time.Time) (nextState string, changed bool, resetIdleAfter time.Duration, newTitle string) {
	if len(raw) == 0 {
		return a.state, false, 0, ""
	}

	// 1. Capture agent/CLI OSC window titles (ESC ] 0;... BEL/ST or ESC ] 2;... BEL/ST)
	if !a.manualTitle && !a.providerTitle {
		if osc := a.consumeOSCTitle(raw); osc != "" && osc != a.oscTitle {
			a.oscTitle = osc
			a.capturedTitle = osc
			newTitle = osc
		}
	}

	// 2. Structured OSC 7501 Program Status Protocol (yields to active hooks until 2m hook silence)
	if oscChanged := a.consumeOSC7501(raw, now); oscChanged {
		return a.state, true, -1, newTitle
	}

	// Non-agent plain shells stay "idle"; hook-authoritative agents never scrape raw PTY stdout.
	if !a.isAgent || a.hookAuthoritative {
		return a.state, false, 0, newTitle
	}

	// Hookless fallback (working / permission / idle only — never guesses "failed" from text):
	if a.lastSubmitAt.IsZero() && !a.promptSubmitted {
		return a.state, false, 0, newTitle
	}
	if !a.lastResizeAt.IsZero() && now.Sub(a.lastResizeAt) < resizeGraceWindow {
		return a.state, false, 0, newTitle
	}
	if !a.lastKeyAt.IsZero() && now.Sub(a.lastKeyAt) < keyEchoGraceWindow && a.state != "working" {
		return a.state, false, 0, newTitle
	}

	plain := stripANSI(raw)
	plainLower := strings.ToLower(plain)

	if a.promptSubmitted && hasPermissionPrompt(plainLower) {
		a.leadState = "permission"
		a.leadOutcome = ""
		next, ch := a.recomputeState()
		return next, ch, -1, newTitle
	}

	if hasActiveWorkCue(plain, plainLower) {
		a.lastActiveCueAt = now
		a.promptSubmitted = true
		a.leadState = "working"
		a.leadOutcome = ""
		next, ch := a.recomputeState()
		return next, ch, activeIdleTimeout, newTitle
	}

	if a.promptSubmitted && len(strings.TrimSpace(plain)) >= 20 {
		timeout := normalIdleTimeout
		if !a.lastActiveCueAt.IsZero() && now.Sub(a.lastActiveCueAt) < 15*time.Second {
			timeout = activeIdleTimeout
		}
		a.leadState = "working"
		a.leadOutcome = ""
		next, ch := a.recomputeState()
		return next, ch, timeout, newTitle
	}

	return a.state, false, 0, newTitle
}

// consumeOSCTitle retains only an incomplete, bounded OSC title across PTY reads.
func (a *activityTracker) consumeOSCTitle(raw []byte) string {
	data := append(a.oscTitleCarry, raw...)
	a.oscTitleCarry = nil
	title := extractOSCTitle(data)
	for i := 0; i < len(data); i++ {
		if data[i] != 0x1b {
			continue
		}
		tail := data[i:]
		prefix0, prefix2 := []byte("\x1b]0;"), []byte("\x1b]2;")
		partial := len(tail) < len(prefix0) && (bytes.HasPrefix(prefix0, tail) || bytes.HasPrefix(prefix2, tail))
		started := bytes.HasPrefix(tail, prefix0) || bytes.HasPrefix(tail, prefix2)
		if (partial || (started && !bytes.Contains(tail, []byte{0x07}) && !bytes.Contains(tail, []byte("\x1b\\")))) && len(tail) <= 264 {
			a.oscTitleCarry = append([]byte(nil), tail...)
			break
		}
	}
	return title
}

// consumeOSC7501 parses in-band ESC ] 7501 ; ... BEL/ST Program Status Protocol reports,
// applying root state updates only when hooks are absent or silent past Orca's 2m fallback window.
func (a *activityTracker) consumeOSC7501(raw []byte, now time.Time) bool {
	const prefix = "\x1b]7501;"
	if a.osc7501Carry == "" && !bytes.Contains(raw, []byte("\x1b]7501")) && raw[len(raw)-1] != 0x1b {
		return false
	}
	combined := a.osc7501Carry + string(raw)
	a.osc7501Carry = ""

	canApply := !a.hookAuthoritative || a.lastHookAt.IsZero() || now.Sub(a.lastHookAt) >= hookSilenceBeforeProgramStatusFallback
	var stateChanged bool
	cursor := 0
	for cursor < len(combined) {
		idx := strings.Index(combined[cursor:], prefix)
		if idx < 0 {
			// Preserve split prefix at chunk tail
			tail := combined[cursor:]
			maxCarry := len(prefix) - 1
			if len(tail) < maxCarry {
				maxCarry = len(tail)
			}
			for l := maxCarry; l > 0; l-- {
				suf := tail[len(tail)-l:]
				if strings.HasPrefix(prefix, suf) {
					a.osc7501Carry = suf
					break
				}
			}
			break
		}
		bodyStart := cursor + idx + len(prefix)
		belIdx := strings.IndexByte(combined[bodyStart:], 0x07)
		stIdx := strings.Index(combined[bodyStart:], "\x1b\\")
		termIdx := -1
		termLen := 0
		if belIdx >= 0 && (stIdx < 0 || belIdx < stIdx) {
			termIdx = bodyStart + belIdx
			termLen = 1
		} else if stIdx >= 0 {
			termIdx = bodyStart + stIdx
			termLen = 2
		}
		if termIdx < 0 {
			rem := combined[cursor+idx:]
			if len(rem) <= 4096 {
				a.osc7501Carry = rem
			}
			break
		}
		body := combined[bodyStart:termIdx]
		cursor = termIdx + termLen
		if !canApply || strings.TrimSpace(body) == "?" || len(body) > 4087 {
			continue
		}
		var repID, repState, repKind string
		for _, pair := range strings.Split(body, ":") {
			eq := strings.IndexByte(pair, '=')
			if eq <= 0 {
				continue
			}
			k := strings.TrimSpace(pair[:eq])
			v := strings.TrimSpace(pair[eq+1:])
			switch k {
			case "id":
				repID = v
			case "state":
				repState = v
			case "kind":
				repKind = v
			}
		}
		if repID != "" || repState == "" {
			continue
		}
		a.isAgent = true
		switch repState {
		case "working":
			a.leadState = "working"
			a.leadOutcome = ""
		case "blocked":
			switch repKind {
			case "permission":
				a.leadState = "permission"
			case "question":
				a.leadState = "waiting"
			default:
				a.leadState = "blocked"
			}
			a.leadOutcome = ""
		case "done":
			a.leadState = "done"
			a.leadOutcome = "success"
		case "error":
			a.leadState = "done"
			a.leadOutcome = "failure"
		case "idle", "clear":
			a.leadState = "idle"
			a.leadOutcome = ""
		default:
			continue
		}
		if _, ch := a.recomputeState(); ch {
			stateChanged = true
		}
	}
	return stateChanged
}

// OnIdleTimeout is called when no qualifying output arrived within the active idle window.
func (a *activityTracker) OnIdleTimeout() (nextState string, changed bool) {
	if !a.isAgent || a.hookAuthoritative || a.state != "working" {
		return a.state, false
	}
	a.promptSubmitted = false
	a.leadState = "idle"
	a.leadOutcome = ""
	return a.recomputeState()
}

func hasActiveWorkCue(plain, plainLower string) bool {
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
	for strings.HasPrefix(s, "[") {
		closeIdx := strings.IndexByte(s, ']')
		if closeIdx > 0 && closeIdx <= 4 {
			s = strings.TrimSpace(s[closeIdx+1:])
			continue
		}
		break
	}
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
	if idx := strings.LastIndex(s, " | "); idx > 0 {
		if left := strings.TrimSpace(s[:idx]); left != "" {
			s = left
		}
	}
	lower := strings.ToLower(s)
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
