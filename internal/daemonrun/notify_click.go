package daemonrun

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

// RunNotifyClick handles protocol activation (`tako-notify://click?id=...`) when the user
// clicks a Windows 11 native toast notification. It posts the clicked notification ID to
// the local Tako daemon, which restores/focuses the Tako window and jumps to the target tab.
func RunNotifyClick(args []string) error {
	var notifID string
	if len(args) > 0 {
		raw := strings.TrimSpace(args[0])
		if u, err := url.Parse(raw); err == nil {
			notifID = strings.TrimRight(strings.TrimSpace(u.Query().Get("id")), "/")
		}
		if notifID == "" && !strings.Contains(raw, "://") {
			notifID = strings.TrimRight(raw, "/")
		}
	}

	paths, err := config.DefaultPaths()
	if err != nil {
		return nil
	}
	data, err := os.ReadFile(paths.DaemonInfoPath)
	if err != nil {
		return nil
	}
	var info struct {
		Addr       string `json:"addr"`
		LocalToken string `json:"local_token"`
	}
	if err := json.Unmarshal(data, &info); err != nil || info.Addr == "" || info.LocalToken == "" {
		return nil
	}

	payload, _ := json.Marshal(map[string]string{"id": notifID})
	req, err := http.NewRequest(http.MethodPost, "http://"+info.Addr+"/api/v1/notifications/clicked", bytes.NewReader(payload))
	if err != nil {
		return nil
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+info.LocalToken)

	cli := &http.Client{Timeout: 2 * time.Second}
	resp, err := cli.Do(req)
	if err != nil {
		return nil
	}
	_ = resp.Body.Close()
	return nil
}
