package terminal

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	codexTranscriptReadMaxBytes = 1 << 20   // 1 MiB per incremental read pass
	codexTranscriptLineMaxBytes = 256 << 10 // 256 KiB per JSONL line
	codexMaxTrackedTurnEnds     = 16
	codexChildUnreadableGrace   = 60 * time.Second
)

var safeCodexThreadIDRe = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

// jsonlCursor tracks incremental byte-offset reads of an append-only .jsonl rollout file,
// mirroring Orca's JsonlCursor in codex-rollout-jsonl-format.ts.
type jsonlCursor struct {
	filePath       string
	offset         int64
	carry          string
	discardingLine bool
}

type jsonlReadChunk struct {
	filePath       string
	offset         int64
	carry          string
	discardingLine bool
	from           int64
	start          int64
	data           []byte
	ok             bool
}

func normalizeCodexTranscriptPath(p string) string {
	trimmed := strings.TrimSpace(p)
	if trimmed == "" || !filepath.IsAbs(trimmed) || !strings.EqualFold(filepath.Ext(trimmed), ".jsonl") {
		return ""
	}
	return filepath.Clean(trimmed)
}

// readJsonlCursorChunk performs file I/O outside any terminal mutex so slow disk scans
// never block terminal output or WebSocket handlers.
func readJsonlCursorChunk(cur jsonlCursor) jsonlReadChunk {
	if cur.filePath == "" {
		return jsonlReadChunk{}
	}
	f, err := os.Open(cur.filePath)
	if err != nil {
		return jsonlReadChunk{filePath: cur.filePath, offset: cur.offset, carry: cur.carry, discardingLine: cur.discardingLine}
	}
	defer f.Close()

	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return jsonlReadChunk{filePath: cur.filePath, offset: cur.offset, carry: cur.carry, discardingLine: cur.discardingLine}
	}

	size := st.Size()
	from := cur.offset
	if size < from {
		from = 0
	}
	length := size - from
	if length > codexTranscriptReadMaxBytes {
		length = codexTranscriptReadMaxBytes
	}
	start := from
	if size-from > length {
		start = size - length
	}
	if length <= 0 {
		return jsonlReadChunk{
			filePath: cur.filePath, offset: cur.offset, carry: cur.carry,
			discardingLine: cur.discardingLine, from: from, start: start, ok: true,
		}
	}

	buf := make([]byte, length)
	n, readErr := io.ReadFull(io.NewSectionReader(f, start, length), buf)
	if readErr != nil && readErr != io.EOF && readErr != io.ErrUnexpectedEOF {
		return jsonlReadChunk{
			filePath: cur.filePath, offset: cur.offset, carry: cur.carry,
			discardingLine: cur.discardingLine, from: from, start: start,
		}
	}
	return jsonlReadChunk{
		filePath: cur.filePath, offset: cur.offset, carry: cur.carry,
		discardingLine: cur.discardingLine, from: from, start: start,
		data: buf[:n], ok: true,
	}
}

func isCodexStatusTranscriptLine(line string) bool {
	return strings.Contains(line, `"task_started"`) ||
		strings.Contains(line, `"turn_started"`) ||
		strings.Contains(line, `"task_complete"`) ||
		strings.Contains(line, `"turn_complete"`) ||
		strings.Contains(line, `"turn_aborted"`) ||
		strings.Contains(line, `"sub_agent_activity"`) ||
		strings.Contains(line, `"SubAgentActivity"`)
}

type codexRolloutRecord struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

// applyJsonlCursorChunk advances cur using a previously read chunk, returning parsed status lines.
// Returns (nil, false) if the file was unreadable, or (records, true) on valid progression.
func applyJsonlCursorChunk(cur *jsonlCursor, chunk jsonlReadChunk) ([]codexRolloutRecord, bool) {
	if cur.filePath != chunk.filePath {
		return nil, false
	}
	// Align if another reader already consumed part of chunk
	if cur.offset != chunk.offset || cur.carry != chunk.carry || cur.discardingLine != chunk.discardingLine {
		end := chunk.start + int64(len(chunk.data))
		minAllowed := chunk.offset
		if chunk.start > minAllowed {
			minAllowed = chunk.start
		}
		if !chunk.ok || chunk.from != chunk.offset || cur.offset < minAllowed {
			return nil, true
		}
		var sub []byte
		if cur.offset < end {
			sub = chunk.data[cur.offset-chunk.start:]
		}
		chunk = jsonlReadChunk{
			filePath: cur.filePath, offset: cur.offset, carry: cur.carry,
			discardingLine: cur.discardingLine, from: cur.offset, start: cur.offset,
			data: sub, ok: true,
		}
	}

	carry := ""
	discarding := false
	if chunk.from == chunk.offset {
		carry = chunk.carry
		discarding = chunk.discardingLine
	}
	if !chunk.ok {
		cur.offset = chunk.from
		cur.carry = carry
		cur.discardingLine = discarding
		return nil, false
	}
	if len(chunk.data) == 0 {
		cur.offset = chunk.from
		cur.carry = carry
		cur.discardingLine = discarding
		return nil, true
	}

	skippedPrefix := chunk.start != chunk.from || discarding
	var content string
	if skippedPrefix {
		content = string(chunk.data)
	} else {
		content = carry + string(chunk.data)
	}
	lines := strings.Split(content, "\n")
	cur.offset = chunk.start + int64(len(chunk.data))
	tail := ""
	if len(lines) > 0 {
		tail = lines[len(lines)-1]
		lines = lines[:len(lines)-1]
	}
	cur.discardingLine = (skippedPrefix && len(lines) == 0) || len(tail) > codexTranscriptLineMaxBytes
	if cur.discardingLine {
		cur.carry = ""
	} else {
		cur.carry = tail
	}
	if skippedPrefix && len(lines) > 0 {
		lines = lines[1:]
	}

	var out []codexRolloutRecord
	for _, line := range lines {
		line = strings.TrimRight(line, "\r")
		if line == "" || len(line) > codexTranscriptLineMaxBytes || !isCodexStatusTranscriptLine(line) {
			continue
		}
		var rec codexRolloutRecord
		if json.Unmarshal([]byte(line), &rec) == nil && rec.Type != "" {
			out = append(out, rec)
		}
	}
	return out, true
}

type codexTrackedChild struct {
	cursor          jsonlCursor
	startedAt       time.Time
	unresolvedSince time.Time
	interrupted     bool
}

// codexRolloutTracker mirrors Orca's CodexSubagentTranscriptState + CodexTranscriptTurn
// so turn failures (quota/API/stream errors), Esc cancellations, and subagent lifecycles
// are derived strictly from structured rollout JSONL events instead of scraping PTY text.
type codexRolloutTracker struct {
	parent          jsonlCursor
	rootTurnID      string
	rootInterrupted bool
	turnEnds        map[string]string // turn_id -> "completed" | "failed"
	turnEndOrder    []string
	turnReplies     map[string]string // turn_id -> final assistant reply
	children        map[string]*codexTrackedChild
}

func newCodexRolloutTracker() *codexRolloutTracker {
	return &codexRolloutTracker{
		turnEnds:    make(map[string]string),
		turnReplies: make(map[string]string),
		children:    make(map[string]*codexTrackedChild),
	}
}

func (rt *codexRolloutTracker) resetSession(newPath string) {
	rt.parent = jsonlCursor{filePath: newPath}
	rt.rootTurnID = ""
	rt.rootInterrupted = false
	clear(rt.turnEnds)
	rt.turnEndOrder = rt.turnEndOrder[:0]
	clear(rt.turnReplies)
	clear(rt.children)
}

func (rt *codexRolloutTracker) setTranscriptPath(rawPath string) bool {
	norm := normalizeCodexTranscriptPath(rawPath)
	if norm == "" {
		return false
	}
	if rt.parent.filePath == norm {
		return true
	}
	rt.resetSession(norm)
	return true
}

func (rt *codexRolloutTracker) recordTurnEnd(turnID, verdict, reply string) {
	if turnID == "" {
		return
	}
	if _, exists := rt.turnEnds[turnID]; !exists {
		rt.turnEndOrder = append(rt.turnEndOrder, turnID)
		if len(rt.turnEndOrder) > codexMaxTrackedTurnEnds {
			oldest := rt.turnEndOrder[0]
			rt.turnEndOrder = rt.turnEndOrder[1:]
			delete(rt.turnEnds, oldest)
			delete(rt.turnReplies, oldest)
		}
	}
	rt.turnEnds[turnID] = verdict
	if strings.TrimSpace(reply) != "" {
		rt.turnReplies[turnID] = reply
	}
}

func (rt *codexRolloutTracker) turnEnd(turnID string) string {
	if rt == nil || turnID == "" {
		return ""
	}
	return rt.turnEnds[turnID]
}

func (rt *codexRolloutTracker) applyParentRecords(records []codexRolloutRecord, subagents map[string]string, now time.Time) bool {
	changed := len(records) > 0
	for _, rec := range records {
		if rec.Type != "event_msg" {
			continue
		}
		var p struct {
			Type        string          `json:"type"`
			TurnID      string          `json:"turn_id"`
			Reason      string          `json:"reason"`
			Error       json.RawMessage `json:"error"`
			LastReply   string          `json:"last_agent_message"`
			AgentThread string          `json:"agent_thread_id"`
			Kind        string          `json:"kind"`
			OccurredMs  int64           `json:"occurred_at_ms"`
			Item        struct {
				Type        string `json:"type"`
				AgentThread string `json:"agent_thread_id"`
				Kind        string `json:"kind"`
				OccurredMs  int64  `json:"occurred_at_ms"`
			} `json:"item"`
		}
		if json.Unmarshal(rec.Payload, &p) != nil {
			continue
		}
		tid := strings.TrimSpace(p.TurnID)

		switch p.Type {
		case "task_started", "turn_started":
			rt.rootTurnID = tid
			rt.rootInterrupted = false

		case "turn_aborted":
			if tid == "" || rt.rootTurnID == "" || tid == rt.rootTurnID {
				if p.Reason == "interrupted" {
					rt.rootInterrupted = true
				} else if p.Reason == "error" && tid != "" {
					rt.recordTurnEnd(tid, "failed", "")
				}
			}

		case "task_complete", "turn_complete":
			if tid == "" || rt.rootTurnID == "" || tid == rt.rootTurnID {
				rt.rootInterrupted = false
			}
			if tid != "" {
				verdict := "completed"
				trimmedErr := bytes.TrimSpace(p.Error)
				if len(trimmedErr) > 0 && string(trimmedErr) != "null" {
					verdict = "failed"
				}
				rt.recordTurnEnd(tid, verdict, p.LastReply)
			}

		case "sub_agent_activity", "item_completed":
			threadID := strings.TrimSpace(p.AgentThread)
			kind := strings.ToLower(strings.TrimSpace(p.Kind))
			fromItem := false
			occurredMs := p.OccurredMs
			if p.Type == "item_completed" {
				if p.Item.Type != "SubAgentActivity" {
					continue
				}
				threadID = strings.TrimSpace(p.Item.AgentThread)
				kind = strings.ToLower(strings.TrimSpace(p.Item.Kind))
				occurredMs = p.Item.OccurredMs
				fromItem = true
			}
			if !safeCodexThreadIDRe.MatchString(threadID) {
				continue
			}
			switch kind {
			case "interrupted":
				delete(subagents, threadID)
				if ch := rt.children[threadID]; ch != nil {
					ch.interrupted = true
				}
				delete(rt.children, threadID)
			case "started", "interacted":
				if fromItem {
					// Mirrors Orca: paginated item_completed records do not resurrect finished children on resume.
					continue
				}
				startedAt := now
				if occurredMs > 0 {
					startedAt = time.UnixMilli(occurredMs)
				}
				if _, ok := rt.children[threadID]; !ok {
					rt.children[threadID] = &codexTrackedChild{startedAt: startedAt}
				}
				if subagents != nil && subagents[threadID] == "" {
					subagents[threadID] = "working"
				}
			}
		}
	}
	return changed
}

// resolveCodexChildTranscript locates a child subagent rollout .jsonl in the parent directory
// or the child's local start-date directory (handling sessions crossing midnight, like Orca).
func resolveCodexChildTranscript(parentPath, threadID string, startedAt time.Time) string {
	if parentPath == "" || !safeCodexThreadIDRe.MatchString(threadID) {
		return ""
	}
	parentDir := filepath.Dir(parentPath)
	dirs := []string{parentDir}

	dayDir := filepath.Base(parentDir)
	monthParent := filepath.Dir(parentDir)
	monthDir := filepath.Base(monthParent)
	yearParent := filepath.Dir(monthParent)
	yearDir := filepath.Base(yearParent)
	if len(dayDir) == 2 && len(monthDir) == 2 && len(yearDir) == 4 && !startedAt.IsZero() {
		local := startedAt.Local()
		alt := filepath.Join(filepath.Dir(yearParent), local.Format("2006"), local.Format("01"), local.Format("02"))
		if alt != parentDir {
			dirs = append(dirs, alt)
		}
	}

	suffix := "-" + threadID + ".jsonl"
	for _, dir := range dirs {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if !entry.IsDir() && strings.HasSuffix(entry.Name(), suffix) {
				return filepath.Join(dir, entry.Name())
			}
		}
	}
	return ""
}

func codexChildTurnEnded(records []codexRolloutRecord, interruptEnds bool) bool {
	state := ""
	for _, rec := range records {
		if rec.Type != "event_msg" {
			continue
		}
		var p struct {
			Type   string `json:"type"`
			Reason string `json:"reason"`
		}
		if json.Unmarshal(rec.Payload, &p) != nil {
			continue
		}
		if p.Type == "task_started" || p.Type == "turn_started" {
			state = "running"
		} else if p.Type == "task_complete" || p.Type == "turn_complete" ||
			(interruptEnds && p.Type == "turn_aborted" && p.Reason == "interrupted") {
			state = "ended"
		}
	}
	return state == "ended"
}

type codexPollSnapshot struct {
	parentPath  string
	parentChunk jsonlReadChunk
	childChunks map[string]jsonlReadChunk
	childPaths  map[string]string
}

// snapshotForPoll copies cursors under mt.mu so readCodexPollIO can run with zero lock contention.
func (rt *codexRolloutTracker) snapshotForPoll(subagents map[string]string, now time.Time) (codexPollSnapshot, bool) {
	if rt == nil || rt.parent.filePath == "" {
		return codexPollSnapshot{}, false
	}
	for id := range subagents {
		if _, ok := rt.children[id]; !ok {
			rt.children[id] = &codexTrackedChild{startedAt: now}
		}
	}
	snap := codexPollSnapshot{
		parentPath:  rt.parent.filePath,
		parentChunk: jsonlReadChunk{filePath: rt.parent.filePath, offset: rt.parent.offset, carry: rt.parent.carry, discardingLine: rt.parent.discardingLine},
		childChunks: make(map[string]jsonlReadChunk, len(rt.children)),
		childPaths:  make(map[string]string, len(rt.children)),
	}
	for id, ch := range rt.children {
		snap.childPaths[id] = ch.cursor.filePath
		snap.childChunks[id] = jsonlReadChunk{
			filePath: ch.cursor.filePath, offset: ch.cursor.offset,
			carry: ch.cursor.carry, discardingLine: ch.cursor.discardingLine,
		}
	}
	return snap, true
}

func readCodexPollIO(snap codexPollSnapshot, startedAtByID map[string]time.Time) codexPollSnapshot {
	snap.parentChunk = readJsonlCursorChunk(jsonlCursor{
		filePath: snap.parentChunk.filePath, offset: snap.parentChunk.offset,
		carry: snap.parentChunk.carry, discardingLine: snap.parentChunk.discardingLine,
	})
	for id, cur := range snap.childChunks {
		p := snap.childPaths[id]
		if p == "" {
			p = resolveCodexChildTranscript(snap.parentPath, id, startedAtByID[id])
			snap.childPaths[id] = p
		}
		if p != "" {
			snap.childChunks[id] = readJsonlCursorChunk(jsonlCursor{
				filePath: p, offset: cur.offset, carry: cur.carry, discardingLine: cur.discardingLine,
			})
		}
	}
	return snap
}

func (rt *codexRolloutTracker) applyPollSnapshot(snap codexPollSnapshot, subagents map[string]string, now time.Time) bool {
	if rt == nil || rt.parent.filePath == "" || rt.parent.filePath != snap.parentPath {
		return false
	}
	changed := false
	if recs, ok := applyJsonlCursorChunk(&rt.parent, snap.parentChunk); ok && len(recs) > 0 {
		if rt.applyParentRecords(recs, subagents, now) {
			changed = true
		}
	}
	for id, ch := range rt.children {
		resolvedPath, seenInSnap := snap.childPaths[id]
		if !seenInSnap {
			continue
		}
		if ch.cursor.filePath == "" && resolvedPath != "" {
			ch.cursor.filePath = resolvedPath
		}
		chunk := snap.childChunks[id]
		if ch.cursor.filePath == "" || !chunk.ok {
			ch.cursor.filePath = ""
			if ch.unresolvedSince.IsZero() {
				ch.unresolvedSince = now
			}
			if now.Sub(ch.unresolvedSince) <= codexChildUnreadableGrace {
				continue
			}
			delete(subagents, id)
			delete(rt.children, id)
			changed = true
			continue
		}
		ch.unresolvedSince = time.Time{}
		recs, ok := applyJsonlCursorChunk(&ch.cursor, chunk)
		if !ok {
			continue
		}
		if len(recs) > 0 {
			changed = true
		}
		if codexChildTurnEnded(recs, ch.interrupted) {
			delete(subagents, id)
			delete(rt.children, id)
			changed = true
		}
	}
	return changed
}
