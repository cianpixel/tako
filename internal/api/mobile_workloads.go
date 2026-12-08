package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
	_ "time/tzdata"

	"github.com/cianpixel/tako/internal/terminal"
	"github.com/google/uuid"
	"github.com/teambition/rrule-go"
)

// Definitions, execution leases and recurrence belong to the PC. The Hub is a
// remote client and never executes jobs or receives provider credentials.
type mobileBot struct {
	Interactive     bool   `json:"-"`
	RuntimeCWD      string `json:"-"`
	Hidden          bool   `json:"hidden,omitempty"`
	ID              string `json:"id"`
	Name            string `json:"name"`
	Provider        string `json:"provider"`
	AccountID       string `json:"account_id"`
	ProjectID       string `json:"project_id"`
	CWD             string `json:"cwd"`
	Instructions    string `json:"instructions"`
	Group           string `json:"group,omitempty"`
	NativeSessionID string `json:"native_session_id,omitempty"`
	UpdatedAt       int64  `json:"updated_at"`
}
type mobileAutomation struct {
	WorkspaceMode         string `json:"workspace_mode"`
	BaseBranch            string `json:"base_branch,omitempty"`
	Provider              string `json:"provider,omitempty"`
	AccountID             string `json:"account_id,omitempty"`
	ProjectID             string `json:"project_id,omitempty"`
	CWD                   string `json:"cwd,omitempty"`
	ReuseSession          bool   `json:"reuse_session"`
	ID                    string `json:"id"`
	Name                  string `json:"name"`
	BotID                 string `json:"bot_id"`
	Prompt                string `json:"prompt"`
	Enabled               bool   `json:"enabled"`
	Timezone              string `json:"timezone"`
	RRule                 string `json:"rrule"`
	DTStart               int64  `json:"dtstart"`
	NextRunAt             int64  `json:"next_run_at"`
	LastRunAt             int64  `json:"last_run_at,omitempty"`
	LastError             string `json:"last_error,omitempty"`
	MissedRunGraceMinutes int    `json:"missed_run_grace_minutes"`
}
type mobileRun struct {
	WorkspacePath string `json:"workspace_path,omitempty"`
	ReuseSession  bool   `json:"reuse_session"`
	ID            string `json:"id"`
	BotID         string `json:"bot_id"`
	AutomationID  string `json:"automation_id,omitempty"`
	Prompt        string `json:"prompt"`
	Status        string `json:"status"`
	TerminalID    string `json:"terminal_id,omitempty"`
	Error         string `json:"error,omitempty"`
	CreatedAt     int64  `json:"created_at"`
	StartedAt     int64  `json:"started_at,omitempty"`
	FinishedAt    int64  `json:"finished_at,omitempty"`
	BotRevision   int64  `json:"bot_revision"`
}
type mobileWorkloads struct {
	mu      sync.Mutex
	db      *sql.DB
	server  *Server
	cancel  context.CancelFunc
	done    chan struct{}
	launch  func(mobileBot, string) (string, error)
	inspect func(string) (string, string, error)
	ctx     context.Context
	workers sync.WaitGroup
}

func newMobileWorkloads(s *Server) (*mobileWorkloads, error) {
	if s.DB == nil {
		return nil, errors.New("PC database is unavailable")
	}
	_, err := s.DB.SQL.Exec(`CREATE TABLE IF NOT EXISTS mobile_workloads(kind TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id))`)
	if err != nil {
		return nil, err
	}
	m := &mobileWorkloads{db: s.DB.SQL, server: s, done: make(chan struct{})}
	m.launch = s.launchMobileBot
	m.inspect = func(id string) (string, string, error) {
		info, err := s.Terminals.Get(id)
		if err != nil {
			return "", "", err
		}
		state := info.ActivityState
		if info.Status == "running" && (state == "done" || state == "exited") {
			state = "working"
		}
		if info.Status == "exited" {
			if info.ExitCode != nil && *info.ExitCode != 0 {
				state = "failed"
			} else {
				state = "done"
			}
		}
		native := info.NativeSessionID
		if native == "" && (state == "done" || state == "failed") {
			if output, e := s.Terminals.OutputSnapshot(id); e == nil {
				for _, line := range strings.Split(string(output), "\n") {
					start := strings.Index(line, "{")
					if start < 0 {
						continue
					}
					var event struct {
						Type     string `json:"type"`
						ThreadID string `json:"thread_id"`
					}
					if json.Unmarshal([]byte(line[start:]), &event) == nil && event.Type == "thread.started" && event.ThreadID != "" {
						native = event.ThreadID
						break
					}
				}
			}
		}
		return state, native, nil
	}
	// A crash cannot prove whether a dispatched turn completed. Keep its outcome
	// explicit instead of retrying a potentially destructive action on restart.
	var runs []mobileRun
	if err = m.read("run", &runs); err != nil {
		return nil, err
	}
	for _, run := range runs {
		if run.Status == "running" || run.Status == "starting" {
			run.Status = "outcome-unknown"
			run.Error = "PC restarted during this run. Check the agent before retrying."
			_ = m.save("run", run.ID, run)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	m.ctx = ctx
	m.cancel = cancel
	go func() {
		defer close(m.done)
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				m.tick(now)
			}
		}
	}()
	return m, nil
}
func (m *mobileWorkloads) close() { m.cancel(); <-m.done; m.workers.Wait() }
func (m *mobileWorkloads) save(kind, id string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = m.db.Exec(`INSERT INTO mobile_workloads(kind,id,payload) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET payload=excluded.payload`, kind, id, string(raw))
	if err == nil && m.server.Events != nil {
		m.server.Events.Publish("workload.updated", map[string]string{"kind": kind, "id": id})
	}
	return err
}
func (m *mobileWorkloads) read(kind string, out any) error {
	rows, err := m.db.Query(`SELECT payload FROM mobile_workloads WHERE kind=? ORDER BY rowid`, kind)
	if err != nil {
		return err
	}
	defer rows.Close()
	raw := []json.RawMessage{}
	for rows.Next() {
		var value string
		if err = rows.Scan(&value); err != nil {
			return err
		}
		raw = append(raw, json.RawMessage(value))
	}
	if err = rows.Err(); err != nil {
		return err
	}
	all, err := json.Marshal(raw)
	if err != nil {
		return err
	}
	return json.Unmarshal(all, out)
}
func (m *mobileWorkloads) bot(id string) (mobileBot, error) {
	var raw string
	err := m.db.QueryRow(`SELECT payload FROM mobile_workloads WHERE kind='bot' AND id=?`, id).Scan(&raw)
	var bot mobileBot
	if err == nil {
		err = json.Unmarshal([]byte(raw), &bot)
	}
	return bot, err
}
func automationRule(a mobileAutomation) (*rrule.RRule, error) {
	loc, err := time.LoadLocation(a.Timezone)
	if err != nil {
		return nil, fmt.Errorf("invalid timezone: %w", err)
	}
	opt, err := rrule.StrToROptionInLocation(strings.TrimPrefix(a.RRule, "RRULE:"), loc)
	if err != nil {
		return nil, err
	}
	if opt.Freq == rrule.SECONDLY {
		return nil, errors.New("schedule must be at least one minute apart")
	}
	opt.Dtstart = time.UnixMilli(a.DTStart).In(loc)
	return rrule.NewRRule(*opt)
}
func (m *mobileWorkloads) enqueue(botID, prompt, automationID string) (mobileRun, error) {
	if _, err := m.bot(botID); err != nil {
		return mobileRun{}, errors.New("bot not found")
	}
	if strings.TrimSpace(prompt) == "" {
		return mobileRun{}, errors.New("prompt is required")
	}
	if len(prompt) > 32000 {
		return mobileRun{}, errors.New("Prompt exceeds 32 KB.")
	}
	var queued int
	if err := m.db.QueryRow(`SELECT COUNT(*) FROM mobile_workloads WHERE kind='run' AND json_extract(payload,'$.status')='queued'`).Scan(&queued); err != nil {
		return mobileRun{}, err
	}
	if queued >= 100 {
		return mobileRun{}, errors.New("The PC has 100 queued runs. Wait for or cancel pending work before adding more.")
	}
	run := mobileRun{ID: uuid.NewString(), BotID: botID, Prompt: prompt, AutomationID: automationID, Status: "queued", CreatedAt: time.Now().UnixMilli()}
	run.ReuseSession = true
	if automationID != "" {
		var raw string
		if err := m.db.QueryRow(`SELECT payload FROM mobile_workloads WHERE kind='automation' AND id=?`, automationID).Scan(&raw); err != nil {
			return mobileRun{}, err
		}
		var a mobileAutomation
		if err := json.Unmarshal([]byte(raw), &a); err != nil {
			return mobileRun{}, err
		}
		run.ReuseSession = a.ReuseSession
	}
	return run, m.save("run", run.ID, run)
}
func (m *mobileWorkloads) tick(now time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var runs []mobileRun
	if m.read("run", &runs) != nil {
		return
	}
	busy := map[string]bool{}
	agyBusy := false
	for _, run := range runs {
		if run.Status == "running" || run.Status == "starting" {
			if bot, err := m.bot(run.BotID); err == nil && bot.Provider == "antigravity" {
				agyBusy = true
			}
		}
		if run.Status == "starting" {
			busy[run.BotID] = true
			continue
		}
		if run.Status != "running" {
			continue
		}
		state, native, err := m.inspect(run.TerminalID)
		if err != nil || state == "done" || state == "failed" || state == "exited" || state == "interrupted" {
			run.Status = "completed"
			if err != nil || state == "failed" || state == "interrupted" {
				run.Status = "failed"
				run.Error = "Agent stopped before completing the run."
			}
			run.FinishedAt = now.UnixMilli()
			_ = m.save("run", run.ID, run)
			if native != "" && run.ReuseSession {
				if bot, e := m.bot(run.BotID); e == nil {
					if bot.UpdatedAt == run.BotRevision {
						bot.NativeSessionID = native
						_ = m.save("bot", bot.ID, bot)
					}
				}
			}
		} else {
			busy[run.BotID] = true
		}
	}
	var schedules []mobileAutomation
	if m.read("automation", &schedules) != nil {
		return
	}
	for _, a := range schedules {
		if !a.Enabled || a.NextRunAt == 0 || a.NextRunAt > now.UnixMilli() {
			continue
		}
		scheduledFor := a.NextRunAt
		rule, err := automationRule(a)
		if err != nil {
			a.Enabled = false
			a.LastError = err.Error()
			_ = m.save("automation", a.ID, a)
			continue
		}
		next := rule.After(now, false)
		a.NextRunAt = 0
		if !next.IsZero() {
			a.NextRunAt = next.UnixMilli()
		}
		a.LastRunAt = now.UnixMilli()
		if now.UnixMilli()-scheduledFor > int64(a.MissedRunGraceMinutes)*60000 {
			_ = m.save("automation", a.ID, a)
			continue
		}
		if err = m.scheduleRun(a); err != nil {
			a.LastError = err.Error()
			_ = m.save("automation", a.ID, a)
		}
	}
	if m.read("run", &runs) != nil {
		return
	}
	sort.SliceStable(runs, func(i, j int) bool { return runs[i].CreatedAt < runs[j].CreatedAt })
	for _, run := range runs {
		if run.Status != "queued" || busy[run.BotID] || len(busy) >= 4 {
			continue
		}
		bot, err := m.bot(run.BotID)
		if err != nil {
			run.Status = "failed"
			run.Error = "Bot was removed."
			_ = m.save("run", run.ID, run)
			continue
		}
		if bot.Provider == "antigravity" && agyBusy {
			continue
		}
		run.Status = "starting"
		if !run.ReuseSession {
			bot.NativeSessionID = ""
		}
		run.BotRevision = bot.UpdatedAt
		run.StartedAt = now.UnixMilli()
		if m.save("run", run.ID, run) != nil {
			continue
		}
		busy[run.BotID] = true
		if bot.Provider == "antigravity" {
			agyBusy = true
		}
		m.workers.Add(1)
		go m.startRun(run, bot)
	}
}

// Advance the schedule and queue its turn in one transaction. A crash can
// neither duplicate the old slot nor advance it without recording the work.
func (m *mobileWorkloads) scheduleRun(a mobileAutomation) error {
	if _, err := m.bot(a.BotID); err != nil {
		return err
	}
	run := mobileRun{ID: uuid.NewString(), BotID: a.BotID, Prompt: a.Prompt, AutomationID: a.ID, ReuseSession: a.ReuseSession, Status: "queued", CreatedAt: time.Now().UnixMilli()}
	tx, err := m.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var count int
	if err = tx.QueryRow(`SELECT COUNT(*) FROM mobile_workloads WHERE kind='run' AND json_extract(payload,'$.status')='queued'`).Scan(&count); err != nil {
		return err
	}
	if count >= 100 {
		return errors.New("The PC run queue is full.")
	}
	autoRaw, _ := json.Marshal(a)
	runRaw, _ := json.Marshal(run)
	if _, err = tx.Exec(`UPDATE mobile_workloads SET payload=? WHERE kind='automation' AND id=?`, string(autoRaw), a.ID); err != nil {
		return err
	}
	if _, err = tx.Exec(`INSERT INTO mobile_workloads(kind,id,payload) VALUES('run',?,?)`, run.ID, string(runRaw)); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if m.server.Events != nil {
		m.server.Events.Publish("workload.updated", map[string]string{"kind": "run", "id": run.ID})
	}
	return nil
}
func (m *mobileWorkloads) startRun(run mobileRun, bot mobileBot) {
	defer m.workers.Done()
	ctx, cancel := context.WithTimeout(m.ctx, 45*time.Second)
	defer cancel()
	var launchErr error
	if run.AutomationID != "" {
		var raw string
		launchErr = m.db.QueryRowContext(ctx, `SELECT payload FROM mobile_workloads WHERE kind='automation' AND id=?`, run.AutomationID).Scan(&raw)
		if launchErr == nil {
			var a mobileAutomation
			launchErr = json.Unmarshal([]byte(raw), &a)
			if launchErr == nil && a.WorkspaceMode == "new_per_run" {
				if m.server.Projects == nil || bot.ProjectID == "" {
					launchErr = errors.New("A Git project is required for a new worktree.")
				} else {
					wt, err := m.server.Projects.CreateWorktree(ctx, bot.ProjectID, "automation/"+a.ID[:8]+"/"+run.ID[:8], a.BaseBranch, "")
					launchErr = err
					if err == nil {
						bot.RuntimeCWD = wt.Path
						run.WorkspacePath = wt.Path
						bot.NativeSessionID = ""
						run.ReuseSession = false
					}
				}
			}
		}
	}
	if launchErr == nil {
		launchErr = ctx.Err()
	}
	id := ""
	if launchErr == nil {
		id, launchErr = m.launch(bot, run.Prompt)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	var raw string
	err := m.db.QueryRow(`SELECT payload FROM mobile_workloads WHERE kind='run' AND id=?`, run.ID).Scan(&raw)
	var current mobileRun
	if err == nil {
		err = json.Unmarshal([]byte(raw), &current)
	}
	if err != nil || current.Status == "cancelled" || m.ctx.Err() != nil {
		if id != "" && m.server.Terminals != nil {
			_ = m.server.Terminals.Kill(id)
		}
		return
	}
	if launchErr != nil {
		run.Status = "failed"
		run.Error = launchErr.Error()
		run.FinishedAt = time.Now().UnixMilli()
	} else {
		run.TerminalID = id
		run.Status = "running"
	}
	_ = m.save("run", run.ID, run)
}
func (s *Server) launchMobileBot(bot mobileBot, prompt string) (string, error) {
	if s.Terminals == nil {
		return "", errors.New("terminal service is unavailable")
	}
	skipAgySwitch := false
	if bot.Provider == "antigravity" {
		for _, info := range s.Terminals.List() {
			command := strings.ToLower(strings.TrimSpace(info.Command))
			if info.Status == "running" && (command == "agy" || strings.HasPrefix(command, "agy ") || strings.HasPrefix(command, "agy.exe ")) {
				if info.AccountID != nil && *info.AccountID == bot.AccountID {
					skipAgySwitch = true
					continue
				}
				return "", errors.New("Antigravity is already running on this PC. Finish that session before starting a bot with a different profile.")
			}
		}
	}
	cwd := bot.CWD
	var projectID, accountID *string
	if bot.ProjectID != "" {
		project, err := s.Projects.Get(bot.ProjectID)
		if err != nil {
			return "", err
		}
		cwd = project.DisplayPath
		projectID = &bot.ProjectID
	}
	if cwd == "" {
		return "", errors.New("choose a project or working folder")
	}
	if bot.RuntimeCWD != "" {
		cwd = bot.RuntimeCWD
	}
	stat, err := os.Stat(cwd)
	if err != nil || !stat.IsDir() {
		return "", errors.New("working folder does not exist")
	}
	var env []string
	accountName := ""
	if bot.AccountID != "" {
		acc, err := s.Accounts.Get(bot.AccountID)
		if err != nil {
			return "", err
		}
		if acc.Provider != bot.Provider {
			return "", errors.New("account provider does not match bot")
		}
		accountID = &bot.AccountID
		accountName = acc.DisplayName
		if bot.Provider == "codex" {
			env = s.Accounts.CodexEnv(acc.HomePath)
		} else if !skipAgySwitch {
			if _, err = s.Accounts.SwitchAntigravityAccount(context.Background(), acc.ID); err != nil {
				return "", err
			}
		}
	}
	if bot.AccountID == "" {
		return "", errors.New("Select an account for this bot before running it.")
	}
	if bot.Instructions != "" && bot.NativeSessionID == "" {
		prompt = bot.Instructions + "\n\n" + prompt
	}
	quote := func(value string) string { return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'" }
	shell := "bash"
	if runtime.GOOS == "windows" {
		shell = "powershell"
		quote = func(value string) string { return "'" + strings.ReplaceAll(value, "'", "''") + "'" }
	}
	command := s.agentCommandPrefix(bot.Provider, nil)
	if bot.Interactive {
		if bot.Provider == "codex" {
			command += " --no-alt-screen"
			if prompt != "" {
				command += " -- " + quote(prompt)
			}
		} else if prompt != "" {
			command += " --prompt-interactive " + quote(prompt)
		}
	} else if bot.Provider == "codex" {
		command += " exec --json"
		if bot.NativeSessionID != "" {
			command += " resume " + quote(bot.NativeSessionID)
		}
		command += " -- " + quote(prompt)
	} else {
		if bot.NativeSessionID != "" {
			command += " --conversation " + quote(bot.NativeSessionID)
		}
		command += " --print " + quote(prompt)
	}
	if !bot.Interactive && runtime.GOOS == "windows" {
		command += "; exit $LASTEXITCODE"
	} else if !bot.Interactive {
		command += "; exit $?"
	}
	workloadID := bot.ID
	if bot.Interactive {
		workloadID = ""
	}
	info, err := s.Terminals.Create(terminal.CreateRequest{WorkloadID: workloadID, Title: bot.Name, Command: command, Shell: shell, CWD: cwd, Env: env, ProjectID: projectID, AccountID: accountID, AccountName: accountName, Cols: 120, Rows: 36})
	if err != nil {
		return "", err
	}
	return info.ID, nil
}

func (s *Server) handleCreateMobileAgent(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 128*1024)
	var bot mobileBot
	if err := json.NewDecoder(r.Body).Decode(&bot); err != nil {
		writeErr(w, 400, "INVALID_JSON", err.Error())
		return
	}
	if bot.Provider != "codex" && bot.Provider != "antigravity" {
		writeErr(w, 400, "INVALID_PROVIDER", "Choose Codex or Antigravity.")
		return
	}
	bot.Interactive = true
	if bot.Name == "" {
		bot.Name = "New agent"
	}
	id, err := s.launchMobileBot(bot, "")
	if err != nil {
		writeErr(w, 400, "LAUNCH_FAILED", err.Error())
		return
	}
	writeJSON(w, 201, map[string]string{"terminal_id": id, "project_id": bot.ProjectID, "cwd": bot.CWD})
}
func (s *Server) handleMobileWorkloads(w http.ResponseWriter, r *http.Request) {
	m := s.mobileWorkloads
	if m == nil {
		writeErr(w, 503, "WORKLOADS_UNAVAILABLE", "Bots and Automations are unavailable on this PC.")
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	kind := r.PathValue("kind")
	if kind != "bot" && kind != "automation" && kind != "run" {
		writeErr(w, 404, "NOT_FOUND", "Unknown workload type")
		return
	}
	id := r.PathValue("id")
	if r.Method == http.MethodGet {
		var items []json.RawMessage
		if err := m.read(kind, &items); err != nil {
			writeErr(w, 500, "DB_ERROR", err.Error())
			return
		}
		if kind == "bot" {
			visible := []json.RawMessage{}
			for _, item := range items {
				var bot mobileBot
				if json.Unmarshal(item, &bot) == nil && !bot.Hidden {
					visible = append(visible, item)
				}
			}
			items = visible
		}
		writeJSON(w, 200, map[string]any{"items": items})
		return
	}
	if r.Method == http.MethodDelete {
		if kind == "run" {
			var raw string
			if err := m.db.QueryRow(`SELECT payload FROM mobile_workloads WHERE kind='run' AND id=?`, id).Scan(&raw); err != nil {
				writeErr(w, 404, "NOT_FOUND", "Run not found")
				return
			}
			var run mobileRun
			_ = json.Unmarshal([]byte(raw), &run)
			if run.Status == "running" && run.TerminalID != "" {
				if err := s.Terminals.Kill(run.TerminalID); err != nil {
					writeErr(w, 409, "STOP_UNKNOWN", "Could not confirm that this run stopped.")
					return
				}
			}
			run.Status = "cancelled"
			run.FinishedAt = time.Now().UnixMilli()
			if err := m.save("run", id, run); err != nil {
				writeErr(w, 500, "DB_ERROR", err.Error())
				return
			}
			writeJSON(w, 200, run)
			return
		}
		if kind == "bot" {
			var schedules []mobileAutomation
			_ = m.read("automation", &schedules)
			for _, a := range schedules {
				if a.BotID == id {
					writeErr(w, 409, "BOT_IN_USE", "Remove this bot's automations first.")
					return
				}
			}
			var runs []mobileRun
			_ = m.read("run", &runs)
			for _, run := range runs {
				if run.BotID == id && (run.Status == "running" || run.Status == "queued" || run.Status == "starting") {
					writeErr(w, 409, "BOT_BUSY", "Wait for or stop the bot's runs before removing it.")
					return
				}
			}
		}
		result, err := m.db.Exec(`DELETE FROM mobile_workloads WHERE kind=? AND id=?`, kind, id)
		if err != nil {
			writeErr(w, 500, "DB_ERROR", err.Error())
			return
		}
		count, _ := result.RowsAffected()
		if count == 0 {
			writeErr(w, 404, "NOT_FOUND", "Item not found")
			return
		}
		if kind == "automation" {
			_, _ = m.db.Exec(`DELETE FROM mobile_workloads WHERE kind='bot' AND id=?`, "automation:"+id)
		}
		if s.Events != nil {
			s.Events.Publish("workload.updated", map[string]string{"kind": kind, "id": id})
		}
		writeJSON(w, 200, map[string]bool{"removed": true})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 128*1024)
	if kind == "run" {
		if r.Method != http.MethodPost {
			writeErr(w, 405, "METHOD_NOT_ALLOWED", "Create a new run with POST.")
			return
		}
		var body struct {
			BotID  string `json:"bot_id"`
			Prompt string `json:"prompt"`
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			writeErr(w, 400, "INVALID_JSON", "Invalid request")
			return
		}
		run, err := m.enqueue(body.BotID, body.Prompt, "")
		if err != nil {
			writeErr(w, 400, "RUN_FAILED", err.Error())
			return
		}
		writeJSON(w, 201, run)
		return
	}
	if id != "" {
		var exists int
		if err := m.db.QueryRow(`SELECT 1 FROM mobile_workloads WHERE kind=? AND id=?`, kind, id).Scan(&exists); err != nil {
			writeErr(w, 404, "NOT_FOUND", "Item not found")
			return
		}
	}
	if kind == "bot" {
		var bot mobileBot
		if json.NewDecoder(r.Body).Decode(&bot) != nil {
			writeErr(w, 400, "INVALID_JSON", "Invalid request")
			return
		}
		if strings.TrimSpace(bot.Name) == "" || (bot.Provider != "codex" && bot.Provider != "antigravity") || (bot.ProjectID == "" && bot.CWD == "") {
			writeErr(w, 400, "INVALID_BOT", "Name, provider and project or folder are required.")
			return
		}
		if id == "" {
			id = uuid.NewString()
		} else {
			old, _ := m.bot(id)
			if bot.AccountID == old.AccountID && bot.ProjectID == old.ProjectID && bot.CWD == old.CWD && bot.Provider == old.Provider && bot.Instructions == old.Instructions {
				bot.NativeSessionID = old.NativeSessionID
			} else {
				bot.NativeSessionID = ""
			}
		}
		bot.ID = id
		bot.UpdatedAt = time.Now().UnixMilli()
		if old, err := m.bot(id); err == nil && bot.UpdatedAt <= old.UpdatedAt {
			bot.UpdatedAt = old.UpdatedAt + 1
		}
		if err := m.save(kind, id, bot); err != nil {
			writeErr(w, 500, "DB_ERROR", err.Error())
			return
		}
		writeJSON(w, 200, bot)
		return
	}
	var a mobileAutomation
	if json.NewDecoder(r.Body).Decode(&a) != nil {
		writeErr(w, 400, "INVALID_JSON", "Invalid request")
		return
	}
	if a.Name == "" || strings.TrimSpace(a.Prompt) == "" {
		writeErr(w, 400, "INVALID_AUTOMATION", "Name and prompt are required.")
		return
	}
	if a.WorkspaceMode == "" {
		a.WorkspaceMode = "existing"
	}
	if a.WorkspaceMode != "existing" && a.WorkspaceMode != "new_per_run" {
		writeErr(w, 400, "INVALID_WORKSPACE_MODE", "Choose an existing workspace or a new worktree per run.")
		return
	}
	if a.BotID != "" {
		if _, err := m.bot(a.BotID); err != nil {
			writeErr(w, 400, "INVALID_BOT", "Choose a bot on this PC.")
			return
		}
	} else if a.AccountID == "" || (a.Provider != "codex" && a.Provider != "antigravity") || (a.ProjectID == "" && a.CWD == "") {
		writeErr(w, 400, "INVALID_AGENT", "Choose an agent, account and project for this automation.")
		return
	}
	if a.Timezone == "" {
		a.Timezone = "UTC"
	}
	if a.DTStart == 0 {
		a.DTStart = time.Now().UnixMilli()
	}
	if a.MissedRunGraceMinutes < 0 || a.MissedRunGraceMinutes > 1440 {
		writeErr(w, 400, "INVALID_GRACE", "Grace must be between 0 and 1440 minutes.")
		return
	}
	rule, err := automationRule(a)
	if err != nil {
		writeErr(w, 400, "INVALID_SCHEDULE", err.Error())
		return
	}
	next := rule.After(time.Now(), true)
	a.NextRunAt = 0
	if !next.IsZero() {
		a.NextRunAt = next.UnixMilli()
	}
	if id == "" {
		id = uuid.NewString()
	}
	a.ID = id
	if a.BotID == "" || a.BotID == "automation:"+id {
		bot := mobileBot{ID: "automation:" + id, Hidden: true, Name: a.Name, Provider: a.Provider, AccountID: a.AccountID, ProjectID: a.ProjectID, CWD: a.CWD, UpdatedAt: time.Now().UnixMilli()}
		if old, e := m.bot(bot.ID); e == nil {
			if old.AccountID == bot.AccountID && old.Provider == bot.Provider && old.ProjectID == bot.ProjectID && old.CWD == bot.CWD {
				bot.NativeSessionID = old.NativeSessionID
			}
			if bot.UpdatedAt <= old.UpdatedAt {
				bot.UpdatedAt = old.UpdatedAt + 1
			}
		}
		a.BotID = bot.ID
		botRaw, _ := json.Marshal(bot)
		autoRaw, _ := json.Marshal(a)
		tx, e := m.db.Begin()
		if e == nil {
			_, e = tx.Exec(`INSERT INTO mobile_workloads(kind,id,payload) VALUES('bot',?,?) ON CONFLICT(kind,id) DO UPDATE SET payload=excluded.payload`, bot.ID, string(botRaw))
			if e == nil {
				_, e = tx.Exec(`INSERT INTO mobile_workloads(kind,id,payload) VALUES('automation',?,?) ON CONFLICT(kind,id) DO UPDATE SET payload=excluded.payload`, id, string(autoRaw))
			}
			if e == nil {
				e = tx.Commit()
			} else {
				_ = tx.Rollback()
			}
		}
		if e != nil {
			writeErr(w, 500, "DB_ERROR", e.Error())
			return
		}
		if s.Events != nil {
			s.Events.Publish("workload.updated", map[string]string{"kind": "automation", "id": id})
		}
		writeJSON(w, 200, a)
		return
	}
	if err = m.save(kind, id, a); err != nil {
		writeErr(w, 500, "DB_ERROR", err.Error())
		return
	}
	writeJSON(w, 200, a)
}

func (s *Server) handleMobileAutomationRun(w http.ResponseWriter, r *http.Request) {
	m := s.mobileWorkloads
	if m == nil {
		writeErr(w, 503, "WORKLOADS_UNAVAILABLE", "Update this PC to use Automations.")
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	var raw string
	if err := m.db.QueryRow(`SELECT payload FROM mobile_workloads WHERE kind='automation' AND id=?`, r.PathValue("id")).Scan(&raw); err != nil {
		writeErr(w, 404, "NOT_FOUND", "Automation not found")
		return
	}
	var a mobileAutomation
	if err := json.Unmarshal([]byte(raw), &a); err != nil {
		writeErr(w, 500, "INVALID_RECORD", err.Error())
		return
	}
	run, err := m.enqueue(a.BotID, a.Prompt, a.ID)
	if err != nil {
		writeErr(w, 400, "RUN_FAILED", err.Error())
		return
	}
	writeJSON(w, 201, run)
}
func (s *Server) handleMobileRunOutput(w http.ResponseWriter, r *http.Request) {
	m := s.mobileWorkloads
	if m == nil {
		writeErr(w, 503, "WORKLOADS_UNAVAILABLE", "Update this PC to read bot runs.")
		return
	}
	var raw string
	if err := m.db.QueryRow(`SELECT payload FROM mobile_workloads WHERE kind='run' AND id=?`, r.PathValue("id")).Scan(&raw); err != nil {
		writeErr(w, 404, "NOT_FOUND", "Run not found")
		return
	}
	var run mobileRun
	if err := json.Unmarshal([]byte(raw), &run); err != nil {
		writeErr(w, 500, "INVALID_RECORD", err.Error())
		return
	}
	output := ""
	if run.TerminalID != "" {
		bytes, err := s.Terminals.OutputSnapshot(run.TerminalID)
		if err != nil {
			writeErr(w, 410, "OUTPUT_UNAVAILABLE", "Output is no longer retained on this PC.")
			return
		}
		output = string(bytes)
	}
	writeJSON(w, 200, map[string]any{"run": run, "output": output})
}
