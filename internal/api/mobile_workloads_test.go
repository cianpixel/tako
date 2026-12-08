package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/cianpixel/tako/internal/storage"
)

func workloadFixture(t *testing.T) (*Server, *mobileWorkloads) {
	t.Helper()
	db, err := storage.Open(filepath.Join(t.TempDir(), "pc.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	s := &Server{DB: db}
	m, err := newMobileWorkloads(s)
	if err != nil {
		t.Fatal(err)
	}
	m.close()
	m.ctx = context.Background()
	s.mobileWorkloads = m
	return s, m
}

func TestMobileStandaloneAutomationPersistsAndCancelsQueuedRun(t *testing.T) {
	s, m := workloadFixture(t)
	payload := `{"name":"Daily review","provider":"codex","account_id":"account","project_id":"project","prompt":"Review changes","enabled":true,"timezone":"Asia/Ho_Chi_Minh","rrule":"FREQ=DAILY;BYHOUR=9;BYMINUTE=0;BYSECOND=0","missed_run_grace_minutes":15,"workspace_mode":"new_per_run"}`
	req := httptest.NewRequest("POST", "/api/v1/mobile/automation", bytes.NewBufferString(payload))
	req.SetPathValue("kind", "automation")
	rec := httptest.NewRecorder()
	s.handleMobileWorkloads(rec, req)
	if rec.Code != 200 {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	var a mobileAutomation
	if err := json.Unmarshal(rec.Body.Bytes(), &a); err != nil {
		t.Fatal(err)
	}
	if a.BotID != "automation:"+a.ID || a.NextRunAt == 0 {
		t.Fatalf("missing owned agent or schedule: %+v", a)
	}
	req = httptest.NewRequest("GET", "/api/v1/mobile/bot", nil)
	req.SetPathValue("kind", "bot")
	rec = httptest.NewRecorder()
	s.handleMobileWorkloads(rec, req)
	var bots struct {
		Items []mobileBot `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &bots)
	if len(bots.Items) != 0 {
		t.Fatal("automation-only agent leaked into Bots")
	}
	req = httptest.NewRequest("POST", "/api/v1/mobile/automation/"+a.ID+"/run", nil)
	req.SetPathValue("id", a.ID)
	rec = httptest.NewRecorder()
	s.handleMobileAutomationRun(rec, req)
	if rec.Code != 201 {
		t.Fatalf("run now: %d %s", rec.Code, rec.Body.String())
	}
	var run mobileRun
	_ = json.Unmarshal(rec.Body.Bytes(), &run)
	req = httptest.NewRequest("DELETE", "/api/v1/mobile/run/"+run.ID, nil)
	req.SetPathValue("kind", "run")
	req.SetPathValue("id", run.ID)
	rec = httptest.NewRecorder()
	s.handleMobileWorkloads(rec, req)
	if rec.Code != 200 {
		t.Fatalf("cancel: %d", rec.Code)
	}
	m.launch = func(mobileBot, string) (string, error) {
		t.Error("cancelled run was dispatched")
		return "", fmt.Errorf("unexpected")
	}
	m.inspect = func(string) (string, string, error) { return "", "", nil }
	m.tick(time.Now())
	m.workers.Wait()
	var schedules []mobileAutomation
	if err := m.read("automation", &schedules); err != nil || len(schedules) != 1 {
		t.Fatalf("persistent schedule: %v %+v", err, schedules)
	}
}

func TestMobileStartingRunCancellationDoesNotBecomeRunning(t *testing.T) {
	s, m := workloadFixture(t)
	_ = m.save("bot", "bot", mobileBot{ID: "bot", Name: "Bot", Provider: "codex"})
	entered, release := make(chan struct{}), make(chan struct{})
	m.launch = func(mobileBot, string) (string, error) { close(entered); <-release; return "fake-terminal", nil }
	m.inspect = func(string) (string, string, error) { return "working", "", nil }
	run, err := m.enqueue("bot", "Review", "")
	if err != nil {
		t.Fatal(err)
	}
	m.tick(time.Now())
	<-entered
	req := httptest.NewRequest("DELETE", "/api/v1/mobile/run/"+run.ID, nil)
	req.SetPathValue("kind", "run")
	req.SetPathValue("id", run.ID)
	rec := httptest.NewRecorder()
	s.handleMobileWorkloads(rec, req)
	if rec.Code != 200 {
		t.Fatalf("cancel during launch: %d", rec.Code)
	}
	close(release)
	m.workers.Wait()
	var runs []mobileRun
	_ = m.read("run", &runs)
	if runs[0].Status != "cancelled" {
		t.Fatalf("late launch resurrected cancelled run: %+v", runs[0])
	}
}
func TestMobileBotQueueSerializesRunsAndKeepsNativeIdentity(t *testing.T) {
	_, m := workloadFixture(t)
	bot := mobileBot{ID: "bot", Name: "Review", Provider: "codex", AccountID: "account", CWD: t.TempDir(), UpdatedAt: 10}
	if err := m.save("bot", bot.ID, bot); err != nil {
		t.Fatal(err)
	}
	launched := 0
	state := "working"
	m.launch = func(b mobileBot, prompt string) (string, error) {
		launched++
		if launched == 2 && b.NativeSessionID != "native-thread" {
			t.Fatal("second message lost the native thread")
		}
		return "terminal", nil
	}
	m.inspect = func(string) (string, string, error) { return state, "native-thread", nil }
	first, err := m.enqueue(bot.ID, "first", "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = m.enqueue(bot.ID, "second", "")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	m.tick(now)
	m.workers.Wait()
	m.tick(now.Add(time.Second))
	m.workers.Wait()
	if launched != 1 {
		t.Fatalf("overlapping bot messages: %d launches", launched)
	}
	state = "done"
	m.tick(now.Add(2 * time.Second))
	m.workers.Wait()
	if launched != 2 {
		t.Fatalf("queued message was not dispatched: %d", launched)
	}
	var runs []mobileRun
	_ = m.read("run", &runs)
	for _, run := range runs {
		if run.ID == first.ID && run.Status != "completed" {
			t.Fatalf("first run: %+v", run)
		}
	}
}
func TestMobileAutomationRecurrenceAndMissedRunGrace(t *testing.T) {
	_, m := workloadFixture(t)
	_ = m.save("bot", "bot", mobileBot{ID: "bot", Name: "Daily", Provider: "codex", CWD: t.TempDir()})
	now := time.Date(2026, 12, 7, 2, 0, 0, 0, time.UTC)
	a := mobileAutomation{ID: "daily", Name: "Daily", BotID: "bot", Prompt: "Review", Enabled: true, Timezone: "Asia/Ho_Chi_Minh", RRule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0;BYSECOND=0", DTStart: now.UnixMilli(), NextRunAt: now.UnixMilli(), MissedRunGraceMinutes: 5}
	m.launch = func(mobileBot, string) (string, error) { return "terminal", nil }
	m.inspect = func(string) (string, string, error) { return "working", "", nil }
	_ = m.save("automation", a.ID, a)
	m.tick(now)
	m.workers.Wait()
	m.tick(now)
	m.workers.Wait()
	var runs []mobileRun
	_ = m.read("run", &runs)
	if len(runs) != 1 {
		t.Fatalf("same recurrence dispatched %d times", len(runs))
	}
	var items []mobileAutomation
	_ = m.read("automation", &items)
	if items[0].NextRunAt != now.Add(24*time.Hour).UnixMilli() {
		t.Fatalf("timezone recurrence drift: %+v", items[0])
	}
	a.ID = "missed"
	a.NextRunAt = now.Add(-time.Hour).UnixMilli()
	_ = m.save("automation", a.ID, a)
	m.tick(now)
	m.workers.Wait()
	_ = m.read("run", &runs)
	if len(runs) != 1 {
		t.Fatal("expired recurrence unexpectedly executed")
	}
}
func TestMobileWorkloadRestartDoesNotRepeatUnknownMutation(t *testing.T) {
	s, m := workloadFixture(t)
	_ = m.save("run", "running", mobileRun{ID: "running", Status: "running", BotID: "bot"})
	again, err := newMobileWorkloads(s)
	if err != nil {
		t.Fatal(err)
	}
	again.close()
	var runs []mobileRun
	_ = again.read("run", &runs)
	if runs[0].Status != "outcome-unknown" {
		t.Fatalf("restart assumed result: %+v", runs[0])
	}
}
func TestMobileWorkloadInvalidSchedulesAndDeletionPreconditions(t *testing.T) {
	s, m := workloadFixture(t)
	_ = m.save("bot", "bot", mobileBot{ID: "bot", Name: "Bot"})
	_ = m.save("automation", "daily", mobileAutomation{ID: "daily", BotID: "bot"})
	req := httptest.NewRequest("DELETE", "/api/v1/mobile/bot/bot", nil)
	req.SetPathValue("kind", "bot")
	req.SetPathValue("id", "bot")
	rec := httptest.NewRecorder()
	s.handleMobileWorkloads(rec, req)
	if rec.Code != 409 {
		t.Fatalf("deleted scheduled bot: %d", rec.Code)
	}
	if _, err := automationRule(mobileAutomation{Timezone: "Invalid/Zone", RRule: "FREQ=DAILY"}); err == nil {
		t.Fatal("accepted invalid timezone")
	}
	if _, err := automationRule(mobileAutomation{Timezone: "UTC", RRule: "FREQ=SECONDLY"}); err == nil {
		t.Fatal("accepted unbounded second-level schedules")
	}
}
