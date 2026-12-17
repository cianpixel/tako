//go:build windows

package api

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/storage"
	"github.com/cianpixel/tako/internal/terminal"
	"github.com/google/uuid"
)

// StartOfflineAgentNotifications supplies native alerts while no UI is connected.
// The UI remains responsible for focused-window suppression and custom audio.
func (s *Server) StartOfflineAgentNotifications(ctx context.Context) {
	id, _, events := s.Events.Subscribe(0)
	go func() {
		defer s.Events.Unsubscribe(id)
		last := map[string]string{}
		for {
			select {
			case <-ctx.Done():
				return
			case ev, ok := <-events:
				if !ok {
					return
				}
				info, ok := ev.Payload.(terminal.Info)
				if !ok {
					continue
				}
				if ev.Type == "terminal.exited" {
					delete(last, info.ID)
					continue
				}
				if ev.Type != "terminal.activity" && ev.Type != "terminal.turn_completed" {
					continue
				}
				previous := last[info.ID]
				last[info.ID] = info.ActivityState
				if ev.Type == "terminal.activity" && ((info.ActivityState != "permission" && info.ActivityState != "failed") || previous == info.ActivityState) {
					continue
				}
				if ev.Type == "terminal.turn_completed" && (info.ActivityState != "done" || info.ActivityTurnID == "") {
					continue
				}
				if s.Events.hasOtherSubscribers(id) {
					continue
				}
				go func(snapshot terminal.Info) {
					timer := time.NewTimer(time.Second)
					defer timer.Stop()
					select {
					case <-ctx.Done():
						return
					case <-timer.C:
					}
					if s.Events.hasOtherSubscribers(id) {
						return
					}
					current, err := s.Terminals.Get(snapshot.ID)
					if err != nil || current.Status != "running" || current.ActivityState != snapshot.ActivityState || current.ActivityRevision != snapshot.ActivityRevision || current.ActivityTurnID != snapshot.ActivityTurnID {
						return
					}
					provider := s.DB.TerminalActivityProvider(*current)
					if provider == "" || !s.offlineNotificationAllowed(*current) {
						return
					}
					if current.ActivityState == "done" {
						if !s.Terminals.ClaimCompletionToast(current.ID, current.ActivityTurnID) {
							return
						}
					} else if !s.Terminals.ClaimActivityToast(current.ID, current.ActivityState, current.ActivityRevision) {
						return
					}
					agent := "Codex"
					if provider == "antigravity" {
						agent = "Antigravity"
					}
					workspace := filepath.Base(strings.ReplaceAll(current.CWD, `\`, "/"))
					if workspace == "." || workspace == "" {
						workspace = "Workspace"
					}
					verb := "finished"
					if current.ActivityState == "permission" {
						verb = "needs input"
					}
					if current.ActivityState == "failed" {
						verb = "failed"
					}
					body := strings.TrimSpace(current.LastPreview)
					if body == "" || current.ActivityState == "permission" {
						body = agent + " " + verb + "."
					}
					if runes := []rune(body); len(runes) > 180 {
						body = string(runes[:179]) + "…"
					}
					notifID := "offline_" + uuid.NewString()
					target := nativeNotifTarget{ID: notifID, TerminalID: current.ID, CWD: current.CWD}
					if current.ProjectID != nil {
						target.ProjectID = *current.ProjectID
					}
					nativeNotifTargetsMu.Lock()
					if len(nativeNotifTargets) > 100 {
						nativeNotifTargets = map[string]nativeNotifTarget{}
					}
					nativeNotifTargets[notifID] = target
					nativeNotifTargetsMu.Unlock()
					_ = showWindowsToastNotification(notifID, fmt.Sprintf("%s - %s %s", workspace, agent, verb), body, s.offlineNotificationSilent())
				}(info)
			}
		}
	}()
}

func (s *Server) offlineNotificationAllowed(info terminal.Info) bool {
	settings := struct {
		Notifications struct {
			Enabled *bool `json:"enabled"`
			Desktop *bool `json:"desktopNotifications"`
			Done    *bool `json:"agentTaskComplete"`
			Input   *bool `json:"agentNeedsInput"`
			Failed  *bool `json:"agentFailed"`
		} `json:"notifications"`
	}{}
	if raw, ok, err := s.DB.GetSetting("app_settings"); err == nil && ok {
		if json.Unmarshal(raw, &settings) != nil {
			return false
		}
	} else if err != nil {
		return false
	}
	enabled := func(value *bool) bool { return value == nil || *value }
	if !enabled(settings.Notifications.Enabled) || !enabled(settings.Notifications.Desktop) {
		return false
	}
	switch info.ActivityState {
	case "done":
		if !enabled(settings.Notifications.Done) {
			return false
		}
	case "permission":
		if !enabled(settings.Notifications.Input) {
			return false
		}
	case "failed":
		if !enabled(settings.Notifications.Failed) {
			return false
		}
	default:
		return false
	}
	if raw, ok, err := s.DB.GetSetting("worktree_meta"); err == nil && ok {
		var entries map[string]struct {
			Muted bool `json:"muted"`
		}
		if json.Unmarshal(raw, &entries) == nil {
			for path, entry := range entries {
				if storage.NormalizePathKey(path) == storage.NormalizePathKey(info.CWD) && entry.Muted {
					return false
				}
			}
		}
	}
	return true
}

func (s *Server) offlineNotificationSilent() bool {
	var settings struct {
		Notifications struct {
			Sound string `json:"sound"`
		} `json:"notifications"`
	}
	if raw, ok, err := s.DB.GetSetting("app_settings"); err == nil && ok {
		_ = json.Unmarshal(raw, &settings)
	}
	return settings.Notifications.Sound != "" && settings.Notifications.Sound != "system"
}
