package terminal

import (
	"testing"
	"time"
)

type fakePTY struct {
	cols, rows int
}

func TestStaleStreamDetachDoesNotRemoveReconnectedSubscriber(t *testing.T) {
	mgr := NewManager(nil, nil)
	mt := &ManagedTerminal{
		info: Info{ID: "t", Status: "running", Cols: 120, Rows: 36},
		pty:  &fakePTY{}, ring: newRingBuffer(4096), subs: map[string]*Subscriber{},
	}
	mgr.sessions["t"] = mt
	old, _, _, _, _, err := mgr.Attach("t", "phone", "mobile", 0, false)
	if err != nil {
		t.Fatal(err)
	}
	next, _, _, _, _, err := mgr.Attach("t", "phone", "mobile", 0, false)
	if err != nil {
		t.Fatal(err)
	}
	mgr.DetachSubscriber("t", old)
	if mt.subs["phone"] != next || mt.info.ControllerClientID != "phone" {
		t.Fatal("stale cleanup detached the replacement stream or cleared its control")
	}
	mgr.DetachSubscriber("t", next)
	if mt.subs["phone"] != nil || mt.info.ControllerClientID != "" {
		t.Fatal("current stream was not detached")
	}
}

func (f *fakePTY) Read(p []byte) (int, error)  { return 0, nil }
func (f *fakePTY) Write(p []byte) (int, error) { return len(p), nil }
func (f *fakePTY) Resize(cols, rows int) error { f.cols, f.rows = cols, rows; return nil }
func (f *fakePTY) Pid() int                    { return 1234 }
func (f *fakePTY) Wait() (int, error)          { return 0, nil }
func (f *fakePTY) Close() error                { return nil }

func TestMobileDriverAndHeldAtPhoneFitLifecycle(t *testing.T) {
	mgr := NewManager(nil, nil)
	fp := &fakePTY{cols: 120, rows: 36}
	mt := &ManagedTerminal{
		info: Info{
			ID:     "trm_test",
			Status: "running",
			Cols:   120,
			Rows:   36,
		},
		pty:  fp,
		ring: newRingBuffer(4096),
		subs: map[string]*Subscriber{},
	}
	mgr.sessions["trm_test"] = mt

	// 1. Desktop attaches -> becomes desktop controller and records desktop baseline on resize
	dSub, _, _, info, role, err := mgr.Attach("trm_test", "desktop_1", "desktop", 0, false)
	if err != nil || role != "controller" || info.ControllerDevice != "desktop" || info.HeldAtPhoneFit {
		t.Fatalf("desktop attach: err=%v role=%q dev=%q held=%v", err, role, info.ControllerDevice, info.HeldAtPhoneFit)
	}
	if err := mgr.Resize("trm_test", "desktop_1", 140, 42); err != nil {
		t.Fatalf("desktop resize: %v", err)
	}
	<-dSub.Ctrl // drain resized event

	// 2. Mobile attaches and detaches WITHOUT resizing -> must NOT enter HeldAtPhoneFit
	_, _, _, info, role, err = mgr.Attach("trm_test", "phone_0", "mobile", 0, false)
	if err != nil || role != "controller" || info.ControllerDevice != "mobile" {
		t.Fatalf("phone_0 attach: err=%v role=%q dev=%q", err, role, info.ControllerDevice)
	}
	<-dSub.Ctrl // drain control_changed
	mgr.Detach("trm_test", "phone_0")
	ev := <-dSub.Ctrl
	if ev.HeldAtPhoneFit {
		t.Fatalf("expected HeldAtPhoneFit=false when mobile never resized, got %+v", ev)
	}

	// 3. Mobile attaches, resizes PTY to phone dims, then detaches -> HeldAtPhoneFit=true
	_, _, _, info, role, err = mgr.Attach("trm_test", "phone_1", "mobile", 0, false)
	if err != nil || role != "controller" || info.ControllerDevice != "mobile" {
		t.Fatalf("phone_1 attach: err=%v role=%q dev=%q", err, role, info.ControllerDevice)
	}
	<-dSub.Ctrl // control_changed
	if err := mgr.Resize("trm_test", "phone_1", 52, 28); err != nil {
		t.Fatalf("phone_1 resize: %v", err)
	}
	<-dSub.Ctrl // resized

	// 4. Second mobile attaches while phone_1 is driving, then phone_2 detaches -> hands off to phone_1
	_, _, _, _, _, err = mgr.Attach("trm_test", "phone_2", "mobile", 0, false)
	if err != nil {
		t.Fatalf("phone_2 attach: %v", err)
	}
	<-dSub.Ctrl // control_changed (phone_2)
	mgr.Detach("trm_test", "phone_2")
	ev = <-dSub.Ctrl
	if ev.ControllerClientID != "phone_1" || ev.ControllerDevice != "mobile" || ev.HeldAtPhoneFit {
		t.Fatalf("expected handoff to phone_1, got %+v", ev)
	}

	// 5. Last phone detaches -> HeldAtPhoneFit=true
	mgr.Detach("trm_test", "phone_1")
	ev = <-dSub.Ctrl
	if ev.Type != "control_changed" || ev.ControllerDevice != "" || !ev.HeldAtPhoneFit || ev.Role != "viewer" {
		t.Fatalf("desktop event on last mobile detach: %+v", ev)
	}

	// 6. Another desktop attaching while HeldAtPhoneFit must NOT auto-claim control
	_, _, _, info2, role2, err := mgr.Attach("trm_test", "desktop_2", "desktop", 0, false)
	if err != nil || role2 != "viewer" || !info2.HeldAtPhoneFit {
		t.Fatalf("second desktop during held-fit: err=%v role=%q held=%v", err, role2, info2.HeldAtPhoneFit)
	}

	// 7. Desktop clicks Take back / Restore -> clears HeldAtPhoneFit, resizes back to desktop baseline
	restored, err := mgr.TakeControl("trm_test", "desktop_1", "desktop", 0, 0)
	if err != nil || restored.HeldAtPhoneFit || restored.ControllerDevice != "desktop" || fp.cols != 140 || fp.rows != 42 {
		t.Fatalf("desktop restore: err=%v info=%+v pty=%dx%d", err, restored, fp.cols, fp.rows)
	}
	<-dSub.Ctrl

	// 8. Passive mobile reconnect after Desktop Take back must NOT steal control!
	_, _, _, info3, role3, err := mgr.Attach("trm_test", "phone_1", "mobile", 0, true)
	if err != nil || role3 != "viewer" || info3.ControllerDevice != "desktop" {
		t.Fatalf("passive mobile reconnect stole control: err=%v role=%q dev=%q", err, role3, info3.ControllerDevice)
	}
}

func TestPhoneControlAllRestoreDoesNotCutActivePhone(t *testing.T) {
	mgr := NewManager(nil, nil)
	fpHeld := &fakePTY{cols: 52, rows: 28}
	fpActive := &fakePTY{cols: 52, rows: 28}
	mgr.sessions["held"] = &ManagedTerminal{
		info:            Info{ID: "held", Status: "running", Cols: 52, Rows: 28, HeldAtPhoneFit: true},
		pty:             fpHeld,
		ring:            newRingBuffer(1024),
		subs:            map[string]*Subscriber{},
		resizedByMobile: true,
		lastDesktopCols: 130,
		lastDesktopRows: 40,
	}
	mgr.sessions["active"] = &ManagedTerminal{
		info:            Info{ID: "active", Status: "running", Cols: 52, Rows: 28, ControllerClientID: "phone_1", ControllerDevice: "mobile"},
		pty:             fpActive,
		ring:            newRingBuffer(1024),
		subs:            map[string]*Subscriber{},
		resizedByMobile: true,
		lastDesktopCols: 130,
		lastDesktopRows: 40,
	}

	// restore_all must restore "held" and leave "active" untouched
	updated := mgr.PhoneControlAll("desktop_1", "restore_all")
	if len(updated) != 1 || updated[0].ID != "held" || fpHeld.cols != 130 || fpActive.cols != 52 {
		t.Fatalf("restore_all: updated=%+v held=%dx%d active=%dx%d", updated, fpHeld.cols, fpHeld.rows, fpActive.cols, fpActive.rows)
	}

	// take_back_all must reclaim "active"
	updated = mgr.PhoneControlAll("desktop_1", "take_back_all")
	if len(updated) != 1 || updated[0].ID != "active" || fpActive.cols != 130 {
		t.Fatalf("take_back_all: updated=%+v active=%dx%d", updated, fpActive.cols, fpActive.rows)
	}
	_ = time.Second
}

func TestDesktopMirrorFollowsHostGrid(t *testing.T) {
	mgr := NewManager(nil, nil)
	pty := &fakePTY{}
	mt := &ManagedTerminal{info: Info{ID: "t", Status: "running"}, pty: pty, ring: newRingBuffer(4096), subs: map[string]*Subscriber{}}
	mgr.sessions["t"] = mt
	mgr.Attach("t", "host", "desktop", 0, false)
	mgr.Resize("t", "host", 134, 41)
	mgr.Attach("t", "phone", "mobile", 0, false)
	mgr.Resize("t", "phone", 44, 29)
	for i := 0; i < 2; i++ {
		if err := mgr.SetDesktopMirror("t", "phone", true); err != nil || pty.cols != 134 || pty.rows != 41 {
			t.Fatalf("restore desktop grid: %dx%d, %v", pty.cols, pty.rows, err)
		}
		if err := mgr.Resize("t", "phone", 50, 30); err != ErrNotController {
			t.Fatalf("mirror phone resize: %v", err)
		}
		if err := mgr.SetDesktopMirror("t", "phone", false); err != nil {
			t.Fatal(err)
		}
		if err := mgr.Resize("t", "phone", 44, 29); err != nil {
			t.Fatal(err)
		}
	}
	mgr.SetDesktopMirror("t", "phone", true)
	if err := mgr.Resize("t", "host", 160, 48); err != nil || pty.cols != 160 || pty.rows != 48 {
		t.Fatalf("live desktop resize: %dx%d, %v", pty.cols, pty.rows, err)
	}
	mgr.Detach("t", "phone")
	if mt.info.ControllerClientID != "host" || mt.info.HeldAtPhoneFit || mt.info.DesktopMirror {
		t.Fatalf("mirror detach: %+v", mt.info)
	}
}

func TestDesktopReclaimSurvivesDesktopStreamReconnect(t *testing.T) {
	for _, mode := range []string{"restore_all", "take_back_all"} {
		t.Run(mode, func(t *testing.T) {
			mgr := NewManager(nil, nil)
			mt := &ManagedTerminal{
				info: Info{ID: "t", Status: "running", Cols: 52, Rows: 28, HeldAtPhoneFit: true},
				pty:  &fakePTY{}, ring: newRingBuffer(4096), subs: map[string]*Subscriber{},
				lastDesktopCols: 130, lastDesktopRows: 40,
			}
			mgr.sessions["t"] = mt
			if len(mgr.PhoneControlAll("desktop", mode)) != 1 {
				t.Fatal("desktop did not restore terminal")
			}
			// Losing the desktop stream must not remove the explicit reclaim intent.
			mgr.Detach("t", "desktop")
			_, _, _, info, role, err := mgr.Attach("t", "phone", "mobile", 0, true)
			if err != nil || role != "viewer" || info.ControllerDevice == "mobile" {
				t.Fatalf("passive phone reconnect reclaimed terminal: role=%s info=%+v err=%v", role, info, err)
			}
			_, _, _, _, role, err = mgr.Attach("t", "desktop", "desktop", 0, false)
			if err != nil || role != "controller" {
				t.Fatalf("desktop could not reconnect: role=%s err=%v", role, err)
			}
			// An explicit phone action still takes control, and subsequent reconnects keep it.
			if _, err = mgr.TakeControl("t", "phone", "mobile", 52, 28); err != nil {
				t.Fatal(err)
			}
			_, _, _, _, role, err = mgr.Attach("t", "phone", "mobile", 0, true)
			if err != nil || role != "controller" {
				t.Fatalf("explicit phone control lost: role=%s err=%v", role, err)
			}
		})
	}
}
