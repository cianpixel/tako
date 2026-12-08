package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

var startupBegan = time.Now()

// TraceStartup is opt-in, records no tokens, paths or user content.
func TraceStartup(component, stage string) {
	if os.Getenv("TAKO_STARTUP_TRACE") != "1" {
		return
	}
	paths, err := DefaultPaths()
	if err != nil {
		return
	}
	record, _ := json.Marshal(map[string]any{"time": time.Now().UTC(), "pid": os.Getpid(), "component": component, "stage": stage, "elapsed_ms": time.Since(startupBegan).Milliseconds()})
	file, err := os.OpenFile(filepath.Join(paths.DataDir, "startup-trace.jsonl"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		return
	}
	defer file.Close()
	_, _ = file.Write(append(record, '\n'))
}
