package main

import (
	"github.com/wailsapp/wails/v3/pkg/application"
	"testing"
)

type browserBridgeWindow struct{ *bridgeWindow }

func (*browserBridgeWindow) Name() string { return "browser:untrusted" }

func TestBrowserWindowCannotUseNativeBridgeAfterNavigatingToTrustedOrigin(t *testing.T) {
	a := &App{}
	window := &browserBridgeWindow{&bridgeWindow{result: make(chan string, 1)}}
	a.nativeMessage(window, `tako:desktop:{"id":"blocked","method":"DesktopSession","args":[]}`, &application.OriginInfo{Origin: "http://localhost:47821/", TopOrigin: "http://localhost:47821/"})
	select {
	case value := <-window.result:
		t.Fatalf("browser reached native bridge: %s", value)
	default:
	}
}

func TestBrowserURLCannotOpenPrivilegedOrExecutableTargets(t *testing.T) {
	for _, value := range []string{"javascript:alert(1)", "file:///C:/Windows/win.ini", "https://user:password@example.com", "http://127.0.0.1:47821/", "http://localhost:5173/", "data:text/html,test"} {
		if _, err := validateBrowserURL(value); err == nil {
			t.Errorf("accepted privileged or executable target %q", value)
		}
	}
	if value, err := validateBrowserURL("https://example.com/path?q=one"); err != nil || value != "https://example.com/path?q=one" {
		t.Fatalf("valid URL rejected: %q %v", value, err)
	}
	if validTransferID("../unsafe") || !validTransferID("fa516d04-9183-40ca-9658-b027c9715b0b") {
		t.Fatal("invalid transfer identifier validation")
	}
}
