package main

import (
	"github.com/wailsapp/wails/v3/pkg/application"
	"runtime"
	"strings"
	"testing"
	"time"
)

type bridgeWindow struct {
	application.Window
	result chan string
}

func (w *bridgeWindow) ExecJS(js string) { w.result <- js }
func (w *bridgeWindow) Name() string     { return "main" }

func TestNativeBridgeOnlyAcceptsTrustedLoopbackOrigins(t *testing.T) {
	for _, target := range []string{"https://hub.example", "http://127.0.0.1:51730", "http://127.0.0.1.evil:5173", "file:///C:/test.html", "http://localhost:9092"} {
		if nativeOrigin(target) != "" {
			t.Fatalf("accepted %q", target)
		}
	}
	for _, target := range []string{"http://127.0.0.1:5173/tests/fixture.html", "http://localhost:47821/"} {
		if nativeOrigin(target) == "" {
			t.Fatalf("rejected %q", target)
		}
	}
}

func TestWails3RawBridgeRejectsUnsafeLinksAndForeignFrames(t *testing.T) {
	a := &App{bridgeToken: newDesktopBridgeToken()}
	w := &bridgeWindow{result: make(chan string, 2)}
	request := `tako:desktop:{"id":"test-1","method":"OpenURL","args":["javascript:alert(1)"]}`
	if runtime.GOOS == "linux" {
		a.nativeMessage(w, "tako-linux:invalid:"+request, &application.OriginInfo{Origin: "http://localhost:47821/"})
		select {
		case <-w.result:
			t.Fatal("invalid token reached native bridge")
		default:
		}
		request = "tako-linux:" + a.bridgeToken + ":" + request
	}
	a.nativeMessage(w, request, &application.OriginInfo{Origin: "https://hub.example", TopOrigin: "http://localhost:47821/"})
	select {
	case <-w.result:
		t.Fatal("foreign frame reached native bridge")
	default:
	}
	a.nativeMessage(w, request, &application.OriginInfo{Origin: "http://localhost:47821/", TopOrigin: "http://localhost:47821/"})
	select {
	case result := <-w.result:
		if !strings.Contains(result, "unsupported link") || !strings.Contains(result, "test-1") {
			t.Fatalf("incorrect native reply: %s", result)
		}
	case <-time.After(time.Second):
		t.Fatal("native reply was not dispatched")
	}
}
