package terminal

import "testing"

type fakePTY struct {
	cols, rows int
}

func (f *fakePTY) Read(p []byte) (int, error)   { return 0, nil }
func (f *fakePTY) Write(p []byte) (int, error)  { return len(p), nil }
func (f *fakePTY) Resize(cols, rows int) error  { f.cols, f.rows = cols, rows; return nil }
func (f *fakePTY) Pid() int                     { return 1234 }
func (f *fakePTY) Wait() (int, error)           { return 0, nil }
func (f *fakePTY) Close() error                 { return nil }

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

	// 1. Desktop attaches -> becomes desktop controller
	dSub, _, _, info, role, err := mgr.Attach("trm_test", "desktop_1", "desktop", 0, false)
	if err != nil || role != "controller" || info.ControllerDevice != "desktop" || info.HeldAtPhoneFit {
		t.Fatalf("desktop attach: err=%v role=%q dev=%q held=%v", err, role, info.ControllerDevice, info.HeldAtPhoneFit)
	}

	// 2. Mobile attaches -> takes control and notifies desktop
	_, _, _, info, role, err = mgr.Attach("trm_test", "phone_1", "mobile", 0, false)
	if err != nil || role != "controller" || info.ControllerDevice != "mobile" || info.HeldAtPhoneFit {
		t.Fatalf("mobile attach: err=%v role=%q dev=%q held=%v", err, role, info.ControllerDevice, info.HeldAtPhoneFit)
	}
	ev := <-dSub.Ctrl
	if ev.Type != "control_changed" || ev.ControllerDevice != "mobile" || ev.HeldAtPhoneFit {
		t.Fatalf("desktop event on mobile attach: %+v", ev)
	}

	// 3. Mobile detaches -> terminal enters HeldAtPhoneFit=true (desktop stays viewer until Restore)
	mgr.Detach("trm_test", "phone_1")
	ev = <-dSub.Ctrl
	if ev.Type != "control_changed" || ev.ControllerDevice != "" || !ev.HeldAtPhoneFit || ev.Role != "viewer" {
		t.Fatalf("desktop event on mobile detach: %+v", ev)
	}

	// 4. Another desktop attaching while HeldAtPhoneFit must NOT auto-claim control
	_, _, _, info2, role2, err := mgr.Attach("trm_test", "desktop_2", "desktop", 0, false)
	if err != nil || role2 != "viewer" || !info2.HeldAtPhoneFit {
		t.Fatalf("second desktop during held-fit: err=%v role=%q held=%v", err, role2, info2.HeldAtPhoneFit)
	}

	// 5. Desktop clicks Restore (TakeControl with desktop fit) -> clears HeldAtPhoneFit and resizes PTY
	restored, err := mgr.TakeControl("trm_test", "desktop_1", "desktop", 140, 42)
	if err != nil || restored.HeldAtPhoneFit || restored.ControllerDevice != "desktop" || fp.cols != 140 || fp.rows != 42 {
		t.Fatalf("desktop restore: err=%v info=%+v pty=%dx%d", err, restored, fp.cols, fp.rows)
	}
}
