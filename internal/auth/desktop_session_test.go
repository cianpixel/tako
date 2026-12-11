package auth

import (
	"testing"
	"time"
)

func TestDesktopSessionIsStableForDaemonLifetimeWithoutTimeLimit(t *testing.T) {
	manager, err := NewManager("127.0.0.1:47821", nil)
	if err != nil {
		t.Fatal(err)
	}
	session, err := manager.DesktopSession()
	if err != nil {
		t.Fatal(err)
	}
	entry := manager.sessions[session]
	if !entry.expiresAt.IsZero() || !sessionValid(entry, time.Now().Add(365*24*time.Hour)) {
		t.Fatal("desktop session expires with time")
	}
	manager.mu.Lock()
	manager.pruneLocked()
	_, exists := manager.sessions[session]
	manager.mu.Unlock()
	if !exists {
		t.Fatal("desktop session was pruned")
	}
	other, err := manager.DesktopSession()
	if err != nil || other != session {
		t.Fatal("desktop session changed while daemon was running")
	}
	newManager, err := NewManager("127.0.0.1:47821", nil)
	if err != nil {
		t.Fatal(err)
	}
	if newManager.IsDesktopSession(session) {
		t.Fatal("old credential remained valid after daemon restart")
	}
}

func TestBrowserBootstrapStillExpiresAndCanOnlyBeUsedOnce(t *testing.T) {
	manager, err := NewManager("127.0.0.1:47821", nil)
	if err != nil {
		t.Fatal(err)
	}
	code, err := manager.CreateBootstrapCode()
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := manager.ExchangeBootstrapCode(code); !ok {
		t.Fatal("valid bootstrap code was rejected")
	}
	if _, ok := manager.ExchangeBootstrapCode(code); ok {
		t.Fatal("bootstrap code was reused")
	}
	expired, err := manager.CreateBootstrapCode()
	if err != nil {
		t.Fatal(err)
	}
	manager.mu.Lock()
	manager.bootstrapCodes[expired] = expiringSecret{expiresAt: time.Now().Add(-time.Second)}
	manager.mu.Unlock()
	if _, ok := manager.ExchangeBootstrapCode(expired); ok {
		t.Fatal("expired bootstrap code was accepted")
	}
}
