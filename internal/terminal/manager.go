package terminal

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/cianpixel/tako/internal/agenttitle"
	"github.com/google/uuid"
)

const maxRingBufferBytes = 2 * 1024 * 1024 // 2 MB bounded scrollback per terminal

var (
	ErrNotFound      = errors.New("terminal not found")
	ErrNotController = errors.New("client is not the active controller for this terminal")
)

type Info struct {
	WorkloadID         string       `json:"workload_id,omitempty"`
	DesktopMirror      bool         `json:"desktop_mirror,omitempty"`
	GeometryHost       string       `json:"geometry_host,omitempty"`
	ID                 string       `json:"id"`
	ProjectID          *string      `json:"project_id,omitempty"`
	AccountID          *string      `json:"account_id,omitempty"`
	AccountName        string       `json:"account_name,omitempty"`
	ResumedSessionID   *string      `json:"resumed_session_id,omitempty"`
	NativeSessionID    string       `json:"native_session_id,omitempty"`
	Title              string       `json:"title"`
	Shell              string       `json:"shell"`
	Command            string       `json:"command,omitempty"`
	CWD                string       `json:"cwd"`
	Cols               int          `json:"cols"`
	Rows               int          `json:"rows"`
	PID                int          `json:"pid"`
	Status             string       `json:"status"`                   // running | exited
	ActivityState      string       `json:"activity_state,omitempty"` // working | monitoring | permission | failed | interrupted | done | idle | exited
	ActivityRevision   uint64       `json:"activity_revision"`
	ActivityTurnID     string       `json:"activity_turn_id"`
	ActivityChildren   []AgentChild `json:"activity_children"`
	ActivityUpdatedAt  string       `json:"activity_updated_at,omitempty"` // RFC3339 timestamp of last authoritative status/hook observation
	LastPreview        string       `json:"last_preview"`                  // latest assistant reply snippet from agent hook
	LastActiveAt       string       `json:"last_active_at,omitempty"`
	ExitCode           *int         `json:"exit_code,omitempty"`
	ControllerClientID string       `json:"controller_client_id,omitempty"`
	ControllerDevice   string       `json:"controller_device,omitempty"` // "desktop" | "mobile"
	HeldAtPhoneFit     bool         `json:"held_at_phone_fit,omitempty"`
	CreatedAt          string       `json:"created_at"`
	ExitedAt           string       `json:"exited_at,omitempty"`
}

type AgentChild struct {
	ID    string `json:"id"`
	State string `json:"state"`
}

// refreshAgentChildrenLocked projects only children with live evidence.
func refreshAgentChildrenLocked(mt *ManagedTerminal) bool {
	if mt.activity == nil {
		return false
	}
	children := map[string]string{}
	for id, state := range mt.activity.codexSubagents {
		children[id] = state
	}
	if mt.activity.codexRollout != nil {
		for id := range mt.activity.codexRollout.children {
			if _, ok := children[id]; !ok {
				children[id] = "working"
			}
		}
	}
	for id := range mt.activity.agyOpenSubagents {
		state := mt.activity.agySubagentStates[id]
		if state == "" {
			state = "working"
		}
		children[id] = state
	}
	ids := make([]string, 0, len(children))
	for id := range children {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	result := make([]AgentChild, 0, len(ids))
	for _, id := range ids {
		result = append(result, AgentChild{ID: id, State: children[id]})
	}
	if len(result) == len(mt.info.ActivityChildren) {
		equal := true
		for i := range result {
			if result[i] != mt.info.ActivityChildren[i] {
				equal = false
				break
			}
		}
		if equal {
			return false
		}
	}
	mt.info.ActivityChildren = result
	return true
}

type Subscriber struct {
	ReplayPrefix string // Emulator state; excluded from stream byte offsets.
	ClientID     string
	Device       string // "desktop" | "mobile"
	Out          chan []byte
	Ctrl         chan ControlEvent
	outputGap    atomic.Bool
}

// NeedsReplay is sticky for this stream once its bounded output queue overflows.
func (s *Subscriber) NeedsReplay() bool { return s.outputGap.Load() }

type ControlEvent struct {
	DesktopMirror      bool   `json:"desktop_mirror,omitempty"`
	GeometryHost       string `json:"geometry_host,omitempty"`
	Type               string `json:"type"`
	ControllerClientID string `json:"controller_client_id,omitempty"`
	ControllerDevice   string `json:"controller_device,omitempty"`
	HeldAtPhoneFit     bool   `json:"held_at_phone_fit,omitempty"`
	Role               string `json:"role,omitempty"`
	Cols               int    `json:"cols,omitempty"`
	Rows               int    `json:"rows,omitempty"`
	ExitCode           *int   `json:"exit_code,omitempty"`
}

type ringBuffer struct {
	data    []byte
	maxSize int
	baseSeq int64
	modes   replayModes
}

func newRingBuffer(maxSize int) *ringBuffer {
	return &ringBuffer{maxSize: maxSize}
}

func (r *ringBuffer) Write(p []byte) int64 {
	r.data = append(r.data, p...)
	if len(r.data) > r.maxSize {
		drop := len(r.data) - r.maxSize
		r.modes.consume(r.data[:drop])
		copy(r.data, r.data[drop:])
		r.data = r.data[:r.maxSize]
		r.baseSeq += int64(drop)
	}
	return r.baseSeq + int64(len(r.data))
}

func (r *ringBuffer) Snapshot(afterSeq int64) ([]byte, int64) {
	cur := r.baseSeq + int64(len(r.data))
	if afterSeq <= r.baseSeq {
		cp := make([]byte, len(r.data))
		copy(cp, r.data)
		return cp, cur
	}
	if afterSeq >= cur {
		return nil, cur
	}
	offset := int(afterSeq - r.baseSeq)
	cp := make([]byte, len(r.data)-offset)
	copy(cp, r.data[offset:])
	return cp, cur
}

type ManagedTerminal struct {
	nativeNotifiedTurn      string
	nativeNotifiedActivity  string
	mu                      sync.Mutex
	info                    Info
	pty                     PTYProcess
	ring                    *ringBuffer
	subs                    map[string]*Subscriber
	activity                *activityTracker
	rolloutWatcherStarted   bool
	agyTitleWatcherStarted  bool
	rolloutPollWake         chan struct{}
	lastEvidenceBroadcastAt time.Time
	resizedByMobile         bool
	desktopReclaimed        bool
	lastDesktopClient       string
	lastDesktopCols         int
	lastDesktopRows         int
	restoreTimer            *time.Timer
}

type Manager struct {
	db               *sql.DB
	onEvent          func(eventType string, payload any)
	mu               sync.RWMutex
	sessions         map[string]*ManagedTerminal
	hookURL          string
	hookToken        string
	autoRestoreFitMs *int64
}

const (
	minAutoRestoreFitMs = 5_000
	maxAutoRestoreFitMs = 3_600_000
)

// SetAutoRestoreFitMs configures the backend auto-restore delay after a mobile driver leaves.
// Passing nil keeps terminals at phone size until manually restored and cancels all pending timers.
func (m *Manager) SetAutoRestoreFitMs(ms *int64) {
	m.mu.Lock()
	if ms == nil {
		m.autoRestoreFitMs = nil
	} else {
		v := *ms
		if v < minAutoRestoreFitMs {
			v = minAutoRestoreFitMs
		} else if v > maxAutoRestoreFitMs {
			v = maxAutoRestoreFitMs
		}
		m.autoRestoreFitMs = &v
	}
	sessions := make([]*ManagedTerminal, 0, len(m.sessions))
	for _, mt := range m.sessions {
		sessions = append(sessions, mt)
	}
	m.mu.Unlock()

	if ms == nil {
		for _, mt := range sessions {
			mt.mu.Lock()
			if mt.restoreTimer != nil {
				mt.restoreTimer.Stop()
				mt.restoreTimer = nil
			}
			mt.mu.Unlock()
		}
	}
}

func (m *Manager) getAutoRestoreFitMs() *int64 {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.autoRestoreFitMs == nil {
		return nil
	}
	v := *m.autoRestoreFitMs
	return &v
}

func NewManager(db *sql.DB, onEvent func(eventType string, payload any)) *Manager {
	return &Manager{
		db:       db,
		onEvent:  onEvent,
		sessions: make(map[string]*ManagedTerminal),
	}
}

// SetHookEndpoint configures the daemon HTTP callback URL and Bearer token injected into
// every spawned terminal so Codex lifecycle hooks can report instant state transitions.
func (m *Manager) SetHookEndpoint(hookURL, hookToken string) {
	m.mu.Lock()
	m.hookURL = hookURL
	m.hookToken = hookToken
	m.mu.Unlock()
}

type CreateRequest struct {
	WorkloadID       string
	ProjectID        *string
	AccountID        *string
	AccountName      string
	ResumedSessionID *string
	Title            string
	Shell            string
	Command          string
	CWD              string
	Env              []string
	Cols             int
	Rows             int
	ClientID         string
}

func (m *Manager) Create(req CreateRequest) (*Info, error) {
	if req.Cols <= 0 {
		req.Cols = 120
	}
	if req.Rows <= 0 {
		req.Rows = 36
	}
	if req.Shell == "" {
		req.Shell = defaultShell()
	}
	if req.Title == "" {
		if req.Command != "" {
			req.Title = req.Command
		} else {
			req.Title = req.Shell
		}
	}

	id := "trm_" + uuid.NewString()[:8]

	m.mu.RLock()
	hookURL := m.hookURL
	hookToken := m.hookToken
	m.mu.RUnlock()

	spawnEnv := terminalEnvironment(req.Env)
	if hookURL != "" {
		if len(spawnEnv) == 0 {
			spawnEnv = os.Environ()
		} else {
			cp := make([]string, len(spawnEnv), len(spawnEnv)+3)
			copy(cp, spawnEnv)
			spawnEnv = cp
		}
		spawnEnv = append(spawnEnv,
			"TAKO_TERMINAL_ID="+id,
			"TAKO_HOOK_URL="+hookURL,
			// Named TAKO_HOOK_AUTH (not *TOKEN/*SECRET/*KEY) so Codex CLI's
			// default shell_environment_policy does not strip it from hook subprocesses.
			"TAKO_HOOK_AUTH="+hookToken,
		)
	}

	ptyProc, err := startPlatformPTY(req.Shell, req.Command, req.CWD, spawnEnv, req.Cols, req.Rows)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC().Format(time.RFC3339)
	tracker := newActivityTracker(req.Command, req.Title)
	info := Info{
		WorkloadID:         req.WorkloadID,
		ID:                 id,
		ProjectID:          req.ProjectID,
		AccountID:          req.AccountID,
		AccountName:        req.AccountName,
		ResumedSessionID:   req.ResumedSessionID,
		Title:              req.Title,
		Shell:              req.Shell,
		Command:            req.Command,
		CWD:                req.CWD,
		Cols:               req.Cols,
		Rows:               req.Rows,
		PID:                ptyProc.Pid(),
		Status:             "running",
		ActivityState:      tracker.state,
		LastActiveAt:       now,
		ControllerClientID: req.ClientID,
		CreatedAt:          now,
	}

	mt := &ManagedTerminal{
		lastDesktopCols: req.Cols,
		lastDesktopRows: req.Rows,
		info:            info,
		pty:             ptyProc,
		ring:            newRingBuffer(maxRingBufferBytes),
		subs:            make(map[string]*Subscriber),
		activity:        tracker,
	}

	m.mu.Lock()
	m.sessions[id] = mt
	m.mu.Unlock()

	if m.db != nil {
		_, _ = m.db.Exec(`INSERT INTO terminal_sessions(id, project_id, account_id, resumed_session_id, title, shell, command, cwd, cols, rows, pid, status, controller_client_id, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
			info.ID, info.ProjectID, info.AccountID, info.ResumedSessionID, info.Title, info.Shell, info.Command, info.CWD, info.Cols, info.Rows, info.PID, info.ControllerClientID, info.CreatedAt)
	}

	go m.pumpOutput(mt)

	if m.onEvent != nil {
		m.onEvent("terminal.created", info)
	}
	return &info, nil
}

func (m *Manager) pumpOutput(mt *ManagedTerminal) {
	// Coalesce fragmented ConPTY reads over 12ms windows (max 32 KB) so TUI redraws
	// arrive as complete frames over WebSocket without mid-frame flicker.
	rawCh := make(chan []byte, 64)
	go func() {
		defer close(rawCh)
		buf := make([]byte, 16*1024)
		for {
			n, err := mt.pty.Read(buf)
			if n > 0 {
				chunk := make([]byte, n)
				copy(chunk, buf[:n])
				rawCh <- chunk
			}
			if err != nil {
				return
			}
		}
	}()

	var batch []byte
	idleTimer := time.NewTimer(time.Hour)
	idleTimer.Stop()
	defer idleTimer.Stop()

	flush := func() {
		if len(batch) == 0 {
			return
		}
		out := batch
		batch = nil
		var stateChanged bool
		var titleChanged bool
		var infoCopy Info
		now := time.Now()
		mt.mu.Lock()
		mt.ring.Write(out)
		if mt.info.Status == "running" && mt.activity != nil {
			nextState, changed, resetAfter, newTitle := mt.activity.OnOutput(out, now)
			if resetAfter > 0 {
				idleTimer.Reset(resetAfter)
			} else if resetAfter < 0 {
				idleTimer.Stop()
			}
			if changed {
				mt.info.ActivityRevision++
				mt.info.ActivityState = nextState
				mt.info.LastActiveAt = now.UTC().Format(time.RFC3339)
				stateChanged = true
			} else if nextState == "working" {
				mt.info.LastActiveAt = now.UTC().Format(time.RFC3339)
			}
			if newTitle != "" && newTitle != mt.info.Title {
				mt.info.Title = newTitle
				titleChanged = true
			}
			if stateChanged || titleChanged {
				infoCopy = mt.info
			}
		}
		for _, sub := range mt.subs {
			if sub.NeedsReplay() {
				continue
			}
			select {
			case sub.Out <- out:
			default:
				// Keep draining the PTY, but never silently continue after a gap:
				// the client's byte offset must describe a contiguous prefix.
				sub.outputGap.Store(true)
				select {
				case sub.Ctrl <- ControlEvent{Type: "output_gap"}:
				default:
				}
			}
		}
		mt.mu.Unlock()
		if titleChanged {
			if m.db != nil {
				_, _ = m.db.Exec(`UPDATE terminal_sessions SET title=? WHERE id=?`, infoCopy.Title, infoCopy.ID)
			}
			m.syncNativeSessionTitle(infoCopy)
			if m.onEvent != nil {
				m.onEvent("terminal.updated", infoCopy)
			}
		}
		if stateChanged && m.onEvent != nil {
			m.onEvent("terminal.activity", infoCopy)
		}
	}

	timer := time.NewTimer(time.Hour)
	timer.Stop()
	defer timer.Stop()

	for {
		select {
		case chunk, ok := <-rawCh:
			if !ok {
				flush()
				goto exited
			}
			if len(batch) == 0 {
				timer.Reset(12 * time.Millisecond)
			}
			batch = append(batch, chunk...)
			if len(batch) >= 32*1024 {
				timer.Stop()
				flush()
			}
		case <-timer.C:
			flush()
		case <-idleTimer.C:
			var idleChanged bool
			var infoCopy Info
			mt.mu.Lock()
			if mt.info.Status == "running" && mt.activity != nil {
				if nextState, changed := mt.activity.OnIdleTimeout(); changed {
					mt.info.ActivityRevision++
					mt.info.ActivityState = nextState
					mt.info.LastActiveAt = time.Now().UTC().Format(time.RFC3339)
					idleChanged = true
					infoCopy = mt.info
				}
			}
			mt.mu.Unlock()
			if idleChanged && m.onEvent != nil {
				m.onEvent("terminal.activity", infoCopy)
			}
		}
	}

exited:
	exitCode, _ := mt.pty.Wait()
	_ = mt.pty.Close()
	now := time.Now().UTC().Format(time.RFC3339)

	mt.mu.Lock()
	if mt.restoreTimer != nil {
		mt.restoreTimer.Stop()
		mt.restoreTimer = nil
	}
	mt.info.Status = "exited"
	if mt.rolloutPollWake != nil {
		select {
		case mt.rolloutPollWake <- struct{}{}:
		default:
		}
	}
	mt.info.ActivityRevision++
	mt.info.ActivityState = "exited"
	mt.info.LastActiveAt = now
	mt.info.ExitCode = &exitCode
	mt.info.ExitedAt = now
	mt.info.ControllerClientID = ""
	mt.info.ControllerDevice = ""
	mt.info.HeldAtPhoneFit = false
	mt.resizedByMobile = false
	mt.desktopReclaimed = false
	for _, sub := range mt.subs {
		select {
		case sub.Ctrl <- ControlEvent{Type: "exited", ExitCode: &exitCode}:
		default:
		}
	}
	infoCopy := mt.info
	mt.mu.Unlock()

	if m.db != nil {
		_, _ = m.db.Exec(`UPDATE terminal_sessions SET status='exited', exit_code=?, exited_at=? WHERE id=?`, exitCode, now, infoCopy.ID)
	}
	if m.onEvent != nil {
		m.onEvent("terminal.exited", infoCopy)
	}
}

func (m *Manager) List() []Info {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]Info, 0, len(m.sessions))
	for _, mt := range m.sessions {
		mt.mu.Lock()
		out = append(out, mt.info)
		mt.mu.Unlock()
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CreatedAt != out[j].CreatedAt {
			return out[i].CreatedAt > out[j].CreatedAt
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func (m *Manager) Get(id string) (*Info, error) {
	m.mu.RLock()
	mt, ok := m.sessions[id]
	m.mu.RUnlock()
	if !ok {
		return nil, ErrNotFound
	}
	mt.mu.Lock()
	cp := mt.info
	mt.mu.Unlock()
	return &cp, nil
}

// OutputSnapshot reads retained output without attaching a subscriber, changing
// control ownership, resizing, or requesting a TUI redraw.
func (m *Manager) OutputSnapshot(id string) ([]byte, error) {
	m.mu.RLock()
	mt, ok := m.sessions[id]
	m.mu.RUnlock()
	if !ok {
		return nil, ErrNotFound
	}
	mt.mu.Lock()
	defer mt.mu.Unlock()
	data, _ := mt.ring.Snapshot(0)
	return append([]byte(nil), data...), nil
}

func normalizeDeviceKind(device string) string {
	if strings.EqualFold(strings.TrimSpace(device), "mobile") {
		return "mobile"
	}
	return "desktop"
}

func (m *Manager) Attach(id, clientID, device string, afterSeq int64, requestRedraw bool) (*Subscriber, []byte, int64, Info, string, error) {
	m.mu.RLock()
	mt, ok := m.sessions[id]
	m.mu.RUnlock()
	if !ok {
		return nil, nil, 0, Info{}, "", ErrNotFound
	}

	devKind := normalizeDeviceKind(device)
	sub := &Subscriber{
		ClientID: clientID,
		Device:   devKind,
		Out:      make(chan []byte, 256),
		Ctrl:     make(chan ControlEvent, 16),
	}

	var broadcastControl bool
	var infoCopy Info
	mt.mu.Lock()
	if devKind == "mobile" {
		// If Desktop explicitly reclaimed this terminal ("Take back"), a passive mobile reconnect
		// stays viewer until the user deliberately interacts (types or taps Take Control).
		// Keep this intent even while the desktop stream itself is reconnecting.
		blockedByDesktopReclaim := mt.desktopReclaimed
		if !blockedByDesktopReclaim && (mt.info.ControllerClientID != clientID || mt.info.ControllerDevice != "mobile" || mt.info.HeldAtPhoneFit) {
			if mt.restoreTimer != nil {
				mt.restoreTimer.Stop()
				mt.restoreTimer = nil
			}
			mt.info.DesktopMirror, mt.info.GeometryHost = false, ""
			mt.info.ControllerClientID = clientID
			mt.info.ControllerDevice = "mobile"
			mt.info.HeldAtPhoneFit = false
			broadcastControl = true
		}
	} else {
		if mt.info.ControllerClientID == clientID && mt.info.ControllerDevice == "" {
			mt.info.ControllerDevice = "desktop"
		} else if mt.info.ControllerClientID == "" && !mt.info.HeldAtPhoneFit {
			// Desktop auto-claims only when no controller is active AND not parked in held-at-phone-fit.
			mt.info.ControllerClientID = clientID
			mt.info.ControllerDevice = "desktop"
		}
	}
	role := "viewer"
	if mt.info.ControllerClientID == clientID {
		role = "controller"
	}
	if oldSub, exists := mt.subs[clientID]; exists && oldSub != nil {
		select {
		case oldSub.Ctrl <- ControlEvent{
			Type:               "replaced",
			ControllerClientID: mt.info.ControllerClientID,
			ControllerDevice:   mt.info.ControllerDevice,
			HeldAtPhoneFit:     mt.info.HeldAtPhoneFit,
			Role:               "viewer",
		}:
		default:
		}
	}
	mt.subs[clientID] = sub
	if mt.info.DesktopMirror && devKind == "desktop" && mt.info.GeometryHost == "" {
		mt.info.GeometryHost = clientID
	}
	if broadcastControl {
		for cid, s := range mt.subs {
			if cid == clientID {
				continue
			}
			select {
			case s.Ctrl <- ControlEvent{
				Type:               "control_changed",
				ControllerClientID: mt.info.ControllerClientID,
				ControllerDevice:   mt.info.ControllerDevice,
				HeldAtPhoneFit:     mt.info.HeldAtPhoneFit,
				Role:               "viewer",
				Cols:               mt.info.Cols,
				Rows:               mt.info.Rows,
			}:
			default:
			}
		}
	}
	replay, curSeq := mt.ring.Snapshot(afterSeq)
	if afterSeq < mt.ring.baseSeq {
		sub.ReplayPrefix = mt.ring.modes.prefix()
	}
	infoCopy = mt.info
	cols, rows := mt.info.Cols, mt.info.Rows
	mt.mu.Unlock()

	if broadcastControl && m.onEvent != nil {
		m.onEvent("terminal.control_changed", infoCopy)
	}

	// Trigger a gentle ConPTY resize refresh on reconnect without holding mt.mu across sleep
	if requestRedraw && infoCopy.Status == "running" && cols > 2 && rows > 2 {
		go func() {
			mt.mu.Lock()
			if mt.info.Status != "running" {
				mt.mu.Unlock()
				return
			}
			_ = mt.pty.Resize(cols-1, rows)
			mt.mu.Unlock()

			time.Sleep(25 * time.Millisecond)

			mt.mu.Lock()
			// A phone may have resized the PTY while the repaint nudge was in
			// flight. Never restore the obsolete desktop grid over that resize.
			if mt.info.Status == "running" && mt.info.Cols == cols && mt.info.Rows == rows {
				_ = mt.pty.Resize(cols, rows)
			}
			mt.mu.Unlock()
		}()
	}

	return sub, replay, curSeq, infoCopy, role, nil
}

func (m *Manager) Detach(id, clientID string) {
	m.detach(id, clientID, nil)
}

// DetachSubscriber ignores a stale stream's deferred cleanup after a reconnect
// has already attached a replacement stream with the same client ID.
func (m *Manager) DetachSubscriber(id string, sub *Subscriber) {
	m.detach(id, sub.ClientID, sub)
}

func (m *Manager) detach(id, clientID string, expected *Subscriber) {
	m.mu.RLock()
	mt, ok := m.sessions[id]
	m.mu.RUnlock()
	if !ok {
		return
	}
	var controlCleared bool
	var infoCopy Info
	mt.mu.Lock()
	if expected != nil && mt.subs[clientID] != expected {
		mt.mu.Unlock()
		return
	}
	delete(mt.subs, clientID)
	if mt.info.GeometryHost == clientID && mt.info.DesktopMirror {
		mt.info.GeometryHost = mt.desktopSubscriber()
		mt.broadcastGeometry()
	}
	if mt.info.ControllerClientID == clientID {
		wasMobile := mt.info.ControllerDevice == "mobile"
		mirrorHost := mt.info.GeometryHost
		mt.info.DesktopMirror, mt.info.GeometryHost = false, ""
		// Multi-mobile handoff: if another phone subscriber is still attached, hand control to it
		// instead of dropping into held-fit.
		var nextMobileID string
		if wasMobile && mt.info.Status == "running" {
			for cid, s := range mt.subs {
				if s != nil && s.Device == "mobile" {
					nextMobileID = cid
					break
				}
			}
		}
		if nextMobileID != "" {
			mt.info.ControllerClientID = nextMobileID
			mt.info.ControllerDevice = "mobile"
			mt.info.HeldAtPhoneFit = false
			controlCleared = true
			infoCopy = mt.info
			for cid, sub := range mt.subs {
				role := "viewer"
				if cid == nextMobileID {
					role = "controller"
				}
				select {
				case sub.Ctrl <- ControlEvent{
					Type:               "control_changed",
					ControllerClientID: nextMobileID,
					ControllerDevice:   "mobile",
					HeldAtPhoneFit:     false,
					Role:               role,
					Cols:               mt.info.Cols,
					Rows:               mt.info.Rows,
				}:
				default:
				}
			}
		} else {
			mt.info.ControllerClientID = ""
			mt.info.ControllerDevice = ""
			// Only hold at phone dimensions if mobile actually resized the PTY.
			if wasMobile && mt.resizedByMobile && mt.info.Status == "running" {
				mt.info.HeldAtPhoneFit = true
				if delayPtr := m.getAutoRestoreFitMs(); delayPtr != nil {
					delay := time.Duration(*delayPtr) * time.Millisecond
					if mt.restoreTimer != nil {
						mt.restoreTimer.Stop()
					}
					termID := id
					mt.restoreTimer = time.AfterFunc(delay, func() {
						m.autoRestoreHeldTerminal(termID)
					})
				}
			}
			if mirrorHost != "" {
				mt.info.ControllerClientID, mt.info.ControllerDevice = mirrorHost, "desktop"
			}
			controlCleared = true
			infoCopy = mt.info
			for cid, sub := range mt.subs {
				role := "viewer"
				if cid == mirrorHost {
					role = "controller"
				}
				select {
				case sub.Ctrl <- ControlEvent{
					Type:               "control_changed",
					ControllerClientID: mt.info.ControllerClientID,
					ControllerDevice:   mt.info.ControllerDevice,
					HeldAtPhoneFit:     mt.info.HeldAtPhoneFit,
					Role:               role,
					Cols:               mt.info.Cols,
					Rows:               mt.info.Rows,
				}:
				default:
				}
			}
		}
	}
	mt.mu.Unlock()
	if controlCleared && m.onEvent != nil {
		m.onEvent("terminal.control_changed", infoCopy)
	}
}

func (m *Manager) autoRestoreHeldTerminal(id string) {
	m.mu.RLock()
	mt, ok := m.sessions[id]
	m.mu.RUnlock()
	if !ok {
		return
	}
	mt.mu.Lock()
	mt.restoreTimer = nil
	if !mt.info.HeldAtPhoneFit || mt.info.ControllerDevice == "mobile" || mt.info.Status != "running" {
		mt.mu.Unlock()
		return
	}
	mt.info.HeldAtPhoneFit = false
	mt.resizedByMobile = false
	if mt.lastDesktopCols > 0 && mt.lastDesktopRows > 0 {
		if err := mt.pty.Resize(mt.lastDesktopCols, mt.lastDesktopRows); err == nil {
			mt.info.Cols = mt.lastDesktopCols
			mt.info.Rows = mt.lastDesktopRows
		}
	}
	var nextDesktopID string
	for cid, sub := range mt.subs {
		if sub != nil && sub.Device == "desktop" {
			nextDesktopID = cid
			break
		}
	}
	if nextDesktopID != "" {
		mt.info.ControllerClientID = nextDesktopID
		mt.info.ControllerDevice = "desktop"
	}
	for cid, sub := range mt.subs {
		role := "viewer"
		if cid == nextDesktopID && nextDesktopID != "" {
			role = "controller"
		}
		select {
		case sub.Ctrl <- ControlEvent{
			Type:               "control_changed",
			ControllerClientID: mt.info.ControllerClientID,
			ControllerDevice:   mt.info.ControllerDevice,
			HeldAtPhoneFit:     false,
			Role:               role,
			Cols:               mt.info.Cols,
			Rows:               mt.info.Rows,
		}:
		default:
		}
	}
	cp := mt.info
	mt.mu.Unlock()
	if m.onEvent != nil {
		m.onEvent("terminal.control_changed", cp)
	}
}

func isGenericTerminalTitle(title string) bool {
	switch strings.ToLower(strings.TrimSpace(title)) {
	case "", "codex", "agy", "antigravity", "claude", "powershell", "pwsh", "cmd", "bash", "zsh", "terminal":
		return true
	default:
		return false
	}
}

// syncNativeSessionTitle persists a meaningful live terminal/OSC/renamed title onto the
// matching native_sessions record so Agent Session History keeps the tab title even after close.
func (m *Manager) syncNativeSessionTitle(info Info) {
	if m.db == nil || strings.TrimSpace(info.NativeSessionID) == "" || isGenericTerminalTitle(info.Title) {
		return
	}
	// A native ID is unique only within a provider and owner. With no owner, update
	// only an unambiguous match; a collision must never rename another session.
	var res sql.Result
	var err error
	if info.AccountID != nil && *info.AccountID != "" {
		res, err = m.db.Exec(`UPDATE native_sessions SET title=? WHERE native_session_id=? AND owner_account_id=? AND provider=(SELECT provider FROM accounts WHERE id=?) AND title != ?`, info.Title, info.NativeSessionID, *info.AccountID, *info.AccountID, info.Title)
	} else {
		res, err = m.db.Exec(`UPDATE native_sessions SET title=? WHERE native_session_id=? AND title != ? AND (SELECT COUNT(*) FROM native_sessions WHERE native_session_id=?)=1`, info.Title, info.NativeSessionID, info.Title, info.NativeSessionID)
	}
	if err == nil {
		if rows, _ := res.RowsAffected(); rows > 0 && m.onEvent != nil {
			m.onEvent("history.updated", map[string]string{"native_session_id": info.NativeSessionID})
		}
	}
}

func (m *Manager) startCodexRolloutWatcherLocked(id string, mt *ManagedTerminal) {
	if mt.rolloutWatcherStarted || mt.info.Status != "running" {
		return
	}
	mt.rolloutWatcherStarted = true
	if mt.rolloutPollWake == nil {
		mt.rolloutPollWake = make(chan struct{}, 1)
	}
	go m.watchCodexRollout(id, mt)
}

func (m *Manager) startAntigravityTitleWatcherLocked(mt *ManagedTerminal) {
	if mt.agyTitleWatcherStarted || mt.info.Status != "running" {
		return
	}
	mt.agyTitleWatcherStarted = true
	go m.watchAntigravityTitle(mt)
}

func (m *Manager) watchAntigravityTitle(mt *ManagedTerminal) {
	home, err := os.UserHomeDir()
	if err != nil {
		return
	}
	root := filepath.Join(home, ".gemini", "antigravity-cli")
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		mt.mu.Lock()
		if mt.info.Status != "running" || mt.activity == nil || mt.activity.manualTitle {
			mt.mu.Unlock()
			return
		}
		sessionID := mt.info.NativeSessionID
		mt.mu.Unlock()
		title := agenttitle.AntigravityTitles(root)[sessionID]
		if title != "" {
			mt.mu.Lock()
			if mt.info.Status != "running" || mt.activity == nil || mt.activity.manualTitle {
				mt.mu.Unlock()
				return
			}
			if mt.info.NativeSessionID == sessionID && mt.info.Title == title {
				mt.activity.providerTitle = true
			}
			if mt.info.NativeSessionID == sessionID && mt.info.Title != title {
				mt.info.Title = title
				mt.activity.capturedTitle = title
				mt.activity.providerTitle = true
				info := mt.info
				mt.mu.Unlock()
				if m.db != nil {
					_, _ = m.db.Exec(`UPDATE terminal_sessions SET title=? WHERE id=?`, title, info.ID)
					_, _ = m.db.Exec(`UPDATE native_sessions SET title=? WHERE provider='antigravity' AND native_session_id=? AND title != ?`, title, sessionID, title)
				}
				if m.onEvent != nil {
					m.onEvent("terminal.updated", info)
					m.onEvent("history.updated", map[string]string{"native_session_id": sessionID})
				}
			} else {
				mt.mu.Unlock()
			}
		}
		<-ticker.C
	}
}

func (m *Manager) signalCodexRolloutPollLocked(mt *ManagedTerminal) {
	if mt.rolloutPollWake != nil {
		select {
		case mt.rolloutPollWake <- struct{}{}:
		default:
		}
	}
}

func (m *Manager) watchCodexRollout(id string, mt *ManagedTerminal) {
	ticker := time.NewTicker(750 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case <-ticker.C:
		case <-mt.rolloutPollWake:
		}

		var snap codexPollSnapshot
		var startedAtByID map[string]time.Time
		var needPoll bool
		now := time.Now()

		mt.mu.Lock()
		if mt.info.Status != "running" || mt.activity == nil {
			mt.mu.Unlock()
			return
		}
		tr := mt.activity
		rt := tr.codexRollout
		hasActiveWork := tr.leadState == "working" || tr.leadState == "permission" ||
			tr.pendingRolloutCompleteTurn != "" ||
			len(tr.codexSubagents) > 0 || (rt != nil && len(rt.children) > 0)
		if hasActiveWork && rt != nil && rt.parent.filePath != "" {
			if tr.codexSubagents == nil {
				tr.codexSubagents = make(map[string]string)
			}
			snap, needPoll = rt.snapshotForPoll(tr.codexSubagents, now)
			if needPoll && len(rt.children) > 0 {
				startedAtByID = make(map[string]time.Time, len(rt.children))
				for cid, ch := range rt.children {
					startedAtByID[cid] = ch.startedAt
				}
			}
		}
		mt.mu.Unlock()

		if !needPoll {
			continue
		}

		// Perform rollout file I/O completely outside mt.mu
		snap = readCodexPollIO(snap, startedAtByID)

		var stateChanged, completed bool
		var infoCopy Info
		now = time.Now()
		nowStr := now.UTC().Format(time.RFC3339)

		mt.mu.Lock()
		if mt.info.Status != "running" || mt.activity == nil {
			mt.mu.Unlock()
			return
		}
		tr = mt.activity
		if tr.codexSubagents == nil {
			tr.codexSubagents = make(map[string]string)
		}
		tr.codexRollout.applyPollSnapshot(snap, tr.codexSubagents, now)
		// Hook prefetch can consume task_complete before a hook is admitted.
		// A rejected/unidentified Stop must not strand that cached completion:
		// reconcile it even when this poll has no new transcript bytes.
		{
			nextState, changed, comp, reply := tr.reconcileCodexRollout(&mt.info, now)
			childrenChanged := refreshAgentChildrenLocked(mt)
			if changed {
				mt.info.ActivityRevision++
				mt.info.ActivityState = nextState
				mt.info.ActivityUpdatedAt = nowStr
				mt.info.LastActiveAt = nowStr
				mt.lastEvidenceBroadcastAt = now
				stateChanged = true
			}
			if childrenChanged && !stateChanged {
				mt.info.ActivityRevision++
				stateChanged = true
			}
			if comp {
				completed = true
				if trimmed := strings.TrimSpace(reply); trimmed != "" {
					runes := []rune(trimmed)
					if len(runes) > 320 {
						trimmed = string(runes[:320]) + "…"
					}
					mt.info.LastPreview = trimmed
				}
			}
			if stateChanged || completed {
				infoCopy = mt.info
			}
		}
		mt.mu.Unlock()

		if stateChanged && m.onEvent != nil {
			m.onEvent("terminal.activity", infoCopy)
		}
		if completed && m.onEvent != nil {
			m.onEvent("terminal.turn_completed", infoCopy)
		}
	}
}

func (m *Manager) ApplyHookEvent(id string, h AgentHook) (Info, bool) {
	m.mu.RLock()
	mt, ok := m.sessions[id]
	m.mu.RUnlock()
	if !ok {
		return Info{}, false
	}

	evNorm := strings.NewReplacer("_", "", "-", "", " ", "").Replace(strings.ToLower(strings.TrimSpace(h.Event)))
	if evNorm == "" {
		return Info{}, false
	}
	isAgy := h.Provider == "antigravity" || evNorm == "preinvocation" || evNorm == "postinvocation"

	// Prefetch any newly appended Codex parent rollout records outside mt.mu before evaluating the hook,
	// matching Orca's CodexHookRolloutPrefetcher.
	if !isAgy && h.AgentID == "" && strings.TrimSpace(h.TranscriptPath) != "" && evNorm != "sessionstart" {
		var curCopy jsonlCursor
		var hasCur bool
		mt.mu.Lock()
		if mt.info.Status == "running" && mt.activity != nil && mt.activity.codexRollout != nil {
			if mt.activity.codexRollout.setTranscriptPath(h.TranscriptPath) {
				curCopy = mt.activity.codexRollout.parent
				hasCur = true
			}
		}
		mt.mu.Unlock()
		if hasCur {
			chunk := readJsonlCursorChunk(curCopy)
			mt.mu.Lock()
			if mt.info.Status == "running" && mt.activity != nil && mt.activity.codexRollout != nil {
				if mt.activity.codexSubagents == nil {
					mt.activity.codexSubagents = make(map[string]string)
				}
				if recs, ok := applyJsonlCursorChunk(&mt.activity.codexRollout.parent, chunk); ok && len(recs) > 0 {
					mt.activity.codexRollout.applyParentRecords(recs, mt.activity.codexSubagents, time.Now())
				}
			}
			mt.mu.Unlock()
		}
	}

	var stateChanged bool
	var evidenceBroadcast bool
	var titleChanged bool
	var turnChanged, completed bool
	var sessionIDChanged bool
	var infoCopy Info
	now := time.Now()
	nowStr := now.UTC().Format(time.RFC3339)

	mt.mu.Lock()
	if mt.info.Status == "running" && mt.activity != nil {
		tr := mt.activity
		ev := evNorm
		sid := strings.TrimSpace(h.SessionID)
		tid := strings.TrimSpace(h.TurnID)
		agentID := strings.TrimSpace(h.AgentID)

		tr.isAgent = true
		tr.hookAuthoritative = true
		tr.lastHookAt = now
		mt.info.ActivityUpdatedAt = nowStr

		if !isAgy && agentID == "" && strings.TrimSpace(h.TranscriptPath) != "" && tr.codexRollout != nil {
			if tr.codexRollout.setTranscriptPath(h.TranscriptPath) {
				m.startCodexRolloutWatcherLocked(id, mt)
			}
		}

		// 1. Antigravity subagent conversations & background command tracking (Orca antigravity-events.ts)
		if isAgy {
			if tr.agySubagentParent != "" && sid != "" && sid != tr.agySubagentParent {
				if !h.HasLastUserInput {
					if tr.agyOpenSubagents == nil {
						tr.agyOpenSubagents = make(map[string]bool)
					}
					if (ev == "stop" || ev == "turnfailed") && !h.StopStillBusy {
						delete(tr.agyOpenSubagents, sid)
						delete(tr.agySubagentStates, sid)
					} else {
						tr.agyOpenSubagents[sid] = true
						if tr.agySubagentStates == nil {
							tr.agySubagentStates = make(map[string]string)
						}
						if ev == "permissionrequest" || (ev == "pretooluse" && isInteractiveQuestionTool(h.Tool)) {
							tr.agySubagentStates[sid] = "permission"
						} else {
							tr.agySubagentStates[sid] = "working"
						}
					}
					childrenChanged := refreshAgentChildrenLocked(mt)
					if nextState, ch := tr.recomputeState(); ch {
						mt.info.ActivityRevision++
						mt.info.ActivityState = nextState
						mt.info.LastActiveAt = nowStr
						mt.lastEvidenceBroadcastAt = now
						stateChanged = true
						infoCopy = mt.info
					}
					if childrenChanged && !stateChanged {
						mt.info.ActivityRevision++
						stateChanged = true
						infoCopy = mt.info
					}
					mt.mu.Unlock()
					if stateChanged && m.onEvent != nil {
						m.onEvent("terminal.activity", infoCopy)
					}
					return infoCopy, stateChanged
				}
				tr.agySubagentParent = ""
				clear(tr.agyOpenSubagents)
				clear(tr.agySubagentStates)
			}

			if ev == "preinvocation" {
				tr.agyCompletedTranscript = ""
			} else if strings.TrimSpace(h.TranscriptPath) != "" &&
				ev != "stop" && ev != "turnfailed" &&
				tr.agyCompletedTranscript == strings.TrimSpace(h.TranscriptPath) {
				mt.mu.Unlock()
				return Info{}, false
			}

			tl := strings.ToLower(strings.TrimSpace(h.Tool))
			if sid != "" && (ev == "pretooluse" || ev == "posttooluse") {
				if tl == "invoke_subagent" || tl == "send_message" {
					tr.agySubagentParent = sid
				}
				if tl == "run_command" && h.StepIdx != nil {
					if tr.agyOpenCommands == nil {
						tr.agyOpenCommands = make(map[string]bool)
					}
					cmdKey := fmt.Sprintf("%s:%d", sid, *h.StepIdx)
					if ev == "posttooluse" {
						delete(tr.agyOpenCommands, cmdKey)
					} else if !h.ToolInputIsDaemon {
						tr.agyOpenCommands[cmdKey] = true
					}
				}
			}

			// Antigravity busy Stop (fullyIdle=false): hold open as "working" (helpers) or "monitoring" (background commands)
			if ev == "stop" && h.StopStillBusy {
				if sid != "" && mt.info.NativeSessionID != "" && sid != mt.info.NativeSessionID {
					mt.mu.Unlock()
					return Info{}, false
				}
				if sid != "" && sid != mt.info.NativeSessionID {
					mt.info.NativeSessionID = sid
					sessionIDChanged = true
				}
				if len(tr.agyOpenSubagents) > 0 || len(tr.agyOpenCommands) > 0 {
					tr.leadState = "done"
					tr.leadOutcome = ""
				} else {
					tr.leadState = "working"
					tr.leadOutcome = ""
				}
				if nextState, ch := tr.recomputeState(); ch {
					mt.info.ActivityRevision++
					mt.info.ActivityState = nextState
					mt.info.LastActiveAt = nowStr
					mt.lastEvidenceBroadcastAt = now
					stateChanged = true
				}
				infoCopy = mt.info
				mt.mu.Unlock()
				if sessionIDChanged {
					m.syncNativeSessionTitle(infoCopy)
					if m.onEvent != nil {
						m.onEvent("terminal.updated", infoCopy)
					}
				}
				if stateChanged && m.onEvent != nil {
					m.onEvent("terminal.activity", infoCopy)
				}
				return infoCopy, true
			}
		}

		// 2. Codex subagent lifecycle hooks (Orca codex-events.ts)
		if !isAgy && (ev == "subagentstart" || ev == "subagentstop" || agentID != "") {
			if agentID == "" {
				mt.mu.Unlock()
				return Info{}, false
			}
			if tr.codexSubagents == nil {
				tr.codexSubagents = make(map[string]string)
			}
			if tr.leadState == "idle" {
				tr.leadState = "working"
			}
			switch ev {
			case "subagentstop", "stop", "turnfailed", "interrupt":
				delete(tr.codexSubagents, agentID)
				if tr.codexRollout != nil {
					delete(tr.codexRollout.children, agentID)
				}
			case "permissionrequest":
				tr.codexSubagents[agentID] = "permission"
			case "pretooluse":
				if isInteractiveQuestionTool(h.Tool) {
					tr.codexSubagents[agentID] = "permission"
				} else {
					tr.codexSubagents[agentID] = "working"
				}
			default:
				tr.codexSubagents[agentID] = "working"
				if tr.codexRollout != nil && tr.codexRollout.parent.filePath != "" {
					if _, ok := tr.codexRollout.children[agentID]; !ok {
						tr.codexRollout.children[agentID] = &codexTrackedChild{startedAt: now}
					}
					m.startCodexRolloutWatcherLocked(id, mt)
					m.signalCodexRolloutPollLocked(mt)
				}
			}
			if nextState, ch := tr.recomputeState(); ch {
				mt.info.ActivityRevision++
				mt.info.ActivityState = nextState
				mt.info.LastActiveAt = nowStr
				mt.lastEvidenceBroadcastAt = now
				stateChanged = true
			}
			if refreshAgentChildrenLocked(mt) && !stateChanged {
				mt.info.ActivityRevision++
				stateChanged = true
			}
			infoCopy = mt.info
			mt.mu.Unlock()
			if stateChanged && m.onEvent != nil {
				m.onEvent("terminal.activity", infoCopy)
			}
			return infoCopy, true
		}

		// 3. Codex rollout ended-turn promotion (Orca codex-ended-turn-event.ts + codex-events.ts)
		if !isAgy && tid != "" && tr.codexRollout != nil {
			endVerdict := tr.codexRollout.turnEnd(tid)
			if ev != "stop" && ev != "turnfailed" && ev != "interrupt" && endVerdict != "" {
				if mt.info.ActivityTurnID != "" && !strings.HasPrefix(mt.info.ActivityTurnID, "local/") &&
					sid != "" && mt.info.ActivityTurnID != sid+"/"+tid {
					mt.mu.Unlock()
					return Info{}, false
				}
				if endVerdict == "failed" {
					ev = "turnfailed"
				} else {
					ev = "stop"
				}
			} else if ev == "stop" && endVerdict == "failed" {
				ev = "turnfailed"
			}
			if (ev == "stop" || ev == "turnfailed") && strings.TrimSpace(h.Reply) == "" {
				if r := tr.codexRollout.turnReplies[tid]; r != "" {
					h.Reply = r
				}
			}
		}

		// 4. Root turn admission & state transition
		var accepted bool
		turnChanged, accepted = tr.acceptTurn(&mt.info, h, ev)
		verifiedCompletion := accepted
		if !accepted {
			sameSession := sid == "" || mt.info.NativeSessionID == "" || sid == mt.info.NativeSessionID
			if (ev == "stop" || ev == "agentturncomplete" || ev == "turnfailed") &&
				tid == "" && strings.HasPrefix(mt.info.ActivityTurnID, "local/") &&
				sameSession && !tr.turnClosed && (mt.info.ActivityState == "working" || mt.info.ActivityState == "monitoring") {
				accepted = true
			} else {
				mt.mu.Unlock()
				return Info{}, false
			}
		}

		stop := ev == "stop" || ev == "agentturncomplete"
		if sid != "" && sid != mt.info.NativeSessionID {
			if ev == "sessionstart" && mt.info.NativeSessionID != "" {
				clear(tr.codexSubagents)
			}
			mt.info.NativeSessionID = sid
			sessionIDChanged = true
			if isAgy {
				tr.providerTitle = false
				tr.capturedTitle = ""
			}
		}
		if isAgy && mt.info.NativeSessionID != "" {
			m.startAntigravityTitleWatcherLocked(mt)
		}

		if isAgy && (stop || ev == "turnfailed") && !h.StopStillBusy {
			clear(tr.agyOpenSubagents)
			clear(tr.agySubagentStates)
			clear(tr.agyOpenCommands)
			if tp := strings.TrimSpace(h.TranscriptPath); tp != "" {
				tr.agyCompletedTranscript = tp
			}
		}
		if !isAgy && (stop || ev == "turnfailed") && (tr.codexRollout == nil || len(tr.codexRollout.children) == 0) {
			clear(tr.codexSubagents)
		}
		childrenChanged := refreshAgentChildrenLocked(mt)

		nextState, changed, newTitle := tr.OnHookEvent(ev, h.Tool, h.Prompt)
		if stop || ev == "interrupt" || ev == "turnfailed" {
			tr.turnClosed = true
			completed = verifiedCompletion && stop && changed && nextState == "done"
		} else if !isAgy && tr.codexRollout != nil && tr.codexRollout.parent.filePath != "" {
			m.signalCodexRolloutPollLocked(mt)
		}

		if changed || turnChanged {
			mt.info.ActivityRevision++
			mt.info.ActivityState = nextState
			mt.info.LastActiveAt = nowStr
			mt.lastEvidenceBroadcastAt = now
			stateChanged = true
		} else if childrenChanged {
			mt.info.ActivityRevision++
			stateChanged = true
		} else if (nextState == "working" || nextState == "monitoring" || nextState == "permission") &&
			now.Sub(mt.lastEvidenceBroadcastAt) >= time.Minute {
			mt.info.ActivityRevision++
			mt.info.LastActiveAt = nowStr
			mt.lastEvidenceBroadcastAt = now
			evidenceBroadcast = true
		}
		if newTitle != "" && isGenericTerminalTitle(mt.info.Title) {
			mt.info.Title = newTitle
			titleChanged = true
		}
		if trimmedPreview := strings.TrimSpace(h.Reply); completed && trimmedPreview != "" {
			runes := []rune(trimmedPreview)
			if len(runes) > 320 {
				trimmedPreview = string(runes[:320]) + "…"
			}
			mt.info.LastPreview = trimmedPreview
		}
		infoCopy = mt.info
	}
	mt.mu.Unlock()

	if titleChanged || sessionIDChanged {
		if titleChanged && m.db != nil {
			_, _ = m.db.Exec(`UPDATE terminal_sessions SET title=? WHERE id=?`, infoCopy.Title, infoCopy.ID)
		}
		m.syncNativeSessionTitle(infoCopy)
		if m.onEvent != nil {
			m.onEvent("terminal.updated", infoCopy)
		}
	}
	if (stateChanged || evidenceBroadcast) && m.onEvent != nil {
		m.onEvent("terminal.activity", infoCopy)
	}
	if completed && m.onEvent != nil {
		m.onEvent("terminal.turn_completed", infoCopy)
	}
	return infoCopy, true
}

func (m *Manager) WriteInput(id, clientID string, data []byte) error {
	m.mu.RLock()
	mt, ok := m.sessions[id]
	m.mu.RUnlock()
	if !ok {
		return ErrNotFound
	}
	var stateChanged bool
	var titleChanged bool
	var infoCopy Info
	now := time.Now()
	mt.mu.Lock()
	if mt.info.ControllerClientID != clientID {
		mt.mu.Unlock()
		return ErrNotController
	}
	if mt.activity != nil && mt.info.Status == "running" {
		nextState, changed, newTitle := mt.activity.OnInput(data, now)
		if changed {
			mt.info.ActivityRevision++
			mt.info.ActivityState = nextState
			mt.info.LastActiveAt = now.UTC().Format(time.RFC3339)
			stateChanged = true
		}
		if newTitle != "" && isGenericTerminalTitle(mt.info.Title) {
			mt.info.Title = newTitle
			titleChanged = true
		}
		if stateChanged || titleChanged {
			infoCopy = mt.info
		}
	}
	ptyProc := mt.pty
	mt.mu.Unlock()

	if titleChanged {
		if m.db != nil {
			_, _ = m.db.Exec(`UPDATE terminal_sessions SET title=? WHERE id=?`, infoCopy.Title, infoCopy.ID)
		}
		m.syncNativeSessionTitle(infoCopy)
		if m.onEvent != nil {
			m.onEvent("terminal.updated", infoCopy)
		}
	}
	if stateChanged && m.onEvent != nil {
		m.onEvent("terminal.activity", infoCopy)
	}
	_, err := ptyProc.Write(data)
	return err
}

func (mt *ManagedTerminal) desktopSubscriber() string {
	if sub := mt.subs[mt.lastDesktopClient]; sub != nil && sub.Device == "desktop" {
		return mt.lastDesktopClient
	}
	for id, sub := range mt.subs {
		if sub.Device == "desktop" {
			return id
		}
	}
	return ""
}

func (mt *ManagedTerminal) broadcastGeometry() {
	for _, sub := range mt.subs {
		select {
		case sub.Ctrl <- ControlEvent{Type: "resized", DesktopMirror: mt.info.DesktopMirror, GeometryHost: mt.info.GeometryHost, Cols: mt.info.Cols, Rows: mt.info.Rows}:
		default:
		}
	}
}

func (m *Manager) SetDesktopMirror(id, clientID string, enabled bool) error {
	m.mu.RLock()
	mt := m.sessions[id]
	m.mu.RUnlock()
	if mt == nil {
		return ErrNotFound
	}
	mt.mu.Lock()
	defer mt.mu.Unlock()
	if mt.info.ControllerClientID != clientID || mt.info.ControllerDevice != "mobile" {
		return ErrNotController
	}
	if enabled && !mt.info.DesktopMirror {
		if mt.lastDesktopCols > 0 && mt.lastDesktopRows > 0 && (mt.info.Cols != mt.lastDesktopCols || mt.info.Rows != mt.lastDesktopRows) {
			if err := mt.pty.Resize(mt.lastDesktopCols, mt.lastDesktopRows); err != nil {
				return err
			}
			mt.info.Cols, mt.info.Rows = mt.lastDesktopCols, mt.lastDesktopRows
		}
		mt.info.GeometryHost = mt.desktopSubscriber()
		mt.resizedByMobile = false
	}
	mt.info.DesktopMirror = enabled
	if !enabled {
		mt.info.GeometryHost = ""
	}
	mt.broadcastGeometry()
	return nil
}

func (m *Manager) Resize(id, clientID string, cols, rows int) error {
	if cols <= 0 || rows <= 0 {
		return fmt.Errorf("invalid dimensions %dx%d", cols, rows)
	}
	m.mu.RLock()
	mt, ok := m.sessions[id]
	m.mu.RUnlock()
	if !ok {
		return ErrNotFound
	}
	mt.mu.Lock()
	defer mt.mu.Unlock()
	resizeOwner := mt.info.ControllerClientID
	if mt.info.DesktopMirror {
		resizeOwner = mt.info.GeometryHost
	}
	if resizeOwner == "" || resizeOwner != clientID {
		return ErrNotController
	}
	if mt.activity != nil {
		mt.activity.OnResize(time.Now())
	}
	if err := mt.pty.Resize(cols, rows); err != nil {
		return err
	}
	mt.info.Cols = cols
	mt.info.Rows = rows
	if mt.info.ControllerDevice == "mobile" && !mt.info.DesktopMirror {
		mt.resizedByMobile = true
	} else {
		mt.lastDesktopClient = clientID
		mt.lastDesktopCols = cols
		mt.lastDesktopRows = rows
	}
	mt.broadcastGeometry()
	return nil
}

func (m *Manager) TakeControl(id, clientID, device string, fitCols, fitRows int) (*Info, error) {
	m.mu.RLock()
	mt, ok := m.sessions[id]
	m.mu.RUnlock()
	if !ok {
		return nil, ErrNotFound
	}
	mt.mu.Lock()
	devKind := strings.TrimSpace(device)
	if devKind == "" {
		if sub, exists := mt.subs[clientID]; exists && sub != nil && sub.Device != "" {
			devKind = sub.Device
		}
	}
	devKind = normalizeDeviceKind(devKind)
	if mt.restoreTimer != nil {
		mt.restoreTimer.Stop()
		mt.restoreTimer = nil
	}
	mt.info.DesktopMirror, mt.info.GeometryHost = false, ""
	mt.info.ControllerClientID = clientID
	mt.info.ControllerDevice = devKind
	mt.info.HeldAtPhoneFit = false
	if devKind == "desktop" {
		mt.desktopReclaimed = true
		mt.resizedByMobile = false
	} else {
		mt.desktopReclaimed = false
	}
	if fitCols > 0 && fitRows > 0 && mt.info.Status == "running" {
		if err := mt.pty.Resize(fitCols, fitRows); err == nil {
			mt.info.Cols = fitCols
			mt.info.Rows = fitRows
			if devKind == "mobile" {
				mt.resizedByMobile = true
			} else {
				mt.lastDesktopClient = clientID
				mt.lastDesktopCols = fitCols
				mt.lastDesktopRows = fitRows
			}
		}
	} else if devKind == "desktop" && mt.lastDesktopCols > 0 && mt.lastDesktopRows > 0 && mt.info.Status == "running" {
		if err := mt.pty.Resize(mt.lastDesktopCols, mt.lastDesktopRows); err == nil {
			mt.info.Cols = mt.lastDesktopCols
			mt.info.Rows = mt.lastDesktopRows
		}
	}
	for cid, sub := range mt.subs {
		role := "viewer"
		if cid == clientID {
			role = "controller"
		}
		select {
		case sub.Ctrl <- ControlEvent{
			Type:               "control_changed",
			ControllerClientID: clientID,
			ControllerDevice:   devKind,
			HeldAtPhoneFit:     false,
			Role:               role,
			Cols:               mt.info.Cols,
			Rows:               mt.info.Rows,
		}:
		default:
		}
	}
	cp := mt.info
	mt.mu.Unlock()

	if m.onEvent != nil {
		m.onEvent("terminal.control_changed", cp)
	}
	return &cp, nil
}

// PhoneControlAll handles global "restore_all" (held-fit terminals only, never cutting an active phone)
// or "take_back_all" (both active mobile-driven and held-fit terminals) across all workspaces/tabs.
func (m *Manager) PhoneControlAll(clientID, mode string) []Info {
	m.mu.RLock()
	all := make([]*ManagedTerminal, 0, len(m.sessions))
	for _, mt := range m.sessions {
		all = append(all, mt)
	}
	m.mu.RUnlock()

	var updated []Info
	for _, mt := range all {
		mt.mu.Lock()
		if mt.info.Status != "running" {
			mt.mu.Unlock()
			continue
		}
		match := false
		if mode == "restore_all" {
			match = mt.info.HeldAtPhoneFit && mt.info.ControllerDevice != "mobile"
		} else if mode == "take_back_all" {
			match = mt.info.ControllerDevice == "mobile" || mt.info.HeldAtPhoneFit
		}
		if !match {
			mt.mu.Unlock()
			continue
		}
		if mt.restoreTimer != nil {
			mt.restoreTimer.Stop()
			mt.restoreTimer = nil
		}
		mt.info.ControllerClientID = clientID
		mt.info.ControllerDevice = "desktop"
		mt.info.DesktopMirror, mt.info.GeometryHost = false, ""
		mt.info.HeldAtPhoneFit = false
		mt.resizedByMobile = false
		mt.desktopReclaimed = true
		if mt.lastDesktopCols > 0 && mt.lastDesktopRows > 0 {
			if err := mt.pty.Resize(mt.lastDesktopCols, mt.lastDesktopRows); err == nil {
				mt.info.Cols = mt.lastDesktopCols
				mt.info.Rows = mt.lastDesktopRows
			}
		}
		for cid, sub := range mt.subs {
			role := "viewer"
			if cid == clientID {
				role = "controller"
			}
			select {
			case sub.Ctrl <- ControlEvent{
				Type:               "control_changed",
				ControllerClientID: clientID,
				ControllerDevice:   "desktop",
				HeldAtPhoneFit:     false,
				Role:               role,
				Cols:               mt.info.Cols,
				Rows:               mt.info.Rows,
			}:
			default:
			}
		}
		cp := mt.info
		mt.mu.Unlock()
		updated = append(updated, cp)
		if m.onEvent != nil {
			m.onEvent("terminal.control_changed", cp)
		}
	}
	return updated
}

func (m *Manager) Rename(id, title string) (*Info, error) {
	m.mu.RLock()
	mt, ok := m.sessions[id]
	m.mu.RUnlock()
	if !ok {
		return nil, ErrNotFound
	}
	mt.mu.Lock()
	mt.info.Title = title
	if mt.activity != nil {
		mt.activity.OnManualRename()
	}
	cp := mt.info
	mt.mu.Unlock()
	if m.db != nil {
		_, _ = m.db.Exec(`UPDATE terminal_sessions SET title=? WHERE id=?`, title, id)
	}
	m.syncNativeSessionTitle(cp)
	if m.onEvent != nil {
		m.onEvent("terminal.updated", cp)
	}
	return &cp, nil
}

func (m *Manager) Kill(id string) error {
	m.mu.Lock()
	mt, ok := m.sessions[id]
	if ok {
		delete(m.sessions, id)
	}
	m.mu.Unlock()
	if !ok {
		return ErrNotFound
	}
	mt.mu.Lock()
	err := mt.pty.Close()
	mt.mu.Unlock()
	if m.onEvent != nil {
		m.onEvent("terminal.deleted", map[string]string{"id": id})
	}
	return err
}

func (m *Manager) KillAll() {
	m.mu.Lock()
	all := make([]*ManagedTerminal, 0, len(m.sessions))
	for _, mt := range m.sessions {
		all = append(all, mt)
	}
	m.sessions = make(map[string]*ManagedTerminal)
	m.mu.Unlock()

	for _, mt := range all {
		mt.mu.Lock()
		_ = mt.pty.Close()
		mt.mu.Unlock()
	}
}
