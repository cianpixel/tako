package main

import (
	_ "embed"
	"time"

	"github.com/godbus/dbus/v5"
	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed build/appicon.png
var trayIconICO []byte

type windowsTray struct {
	tray    *application.SystemTray
	onClick func(string)
}

func startDesktopTray(a *App) *windowsTray {
	conn, err := dbus.ConnectSessionBus()
	if err != nil {
		return nil
	}
	defer conn.Close()
	var owner bool
	if conn.BusObject().Call("org.freedesktop.DBus.NameHasOwner", 0, "org.kde.StatusNotifierWatcher").Store(&owner) != nil || !owner {
		return nil
	}
	menu := a.app.NewMenu()
	menu.Add("Open Tako").OnClick(func(*application.Context) { a.showWindow() })
	menu.Add("Quit Tako (Stop Daemon)").OnClick(func(*application.Context) { go a.quitAll() })
	tray := a.app.SystemTray.New().SetIcon(trayIconICO).SetMenu(menu).OnClick(a.showWindow)
	tray.SetTooltip("Tako")
	return &windowsTray{tray: tray, onClick: a.handleNotificationClick}
}

func (t *windowsTray) Close() { t.tray.Destroy() }
func (t *windowsTray) ShowNotification(title, body string, silent bool, id string) {
	showFallbackNotification(title, body, silent, id, t.onClick)
}

func showFallbackNotification(title, body string, silent bool, id string, onClick func(string)) {
	go func() {
		conn, err := dbus.ConnectSessionBus()
		if err != nil {
			return
		}
		defer conn.Close()
		if err := conn.AddMatchSignal(dbus.WithMatchSender("org.freedesktop.Notifications"), dbus.WithMatchInterface("org.freedesktop.Notifications"), dbus.WithMatchObjectPath("/org/freedesktop/Notifications")); err != nil {
			return
		}
		signals := make(chan *dbus.Signal, 4)
		conn.Signal(signals)
		hints := map[string]dbus.Variant{"suppress-sound": dbus.MakeVariant(silent)}
		var notification uint32
		err = conn.Object("org.freedesktop.Notifications", "/org/freedesktop/Notifications").Call("org.freedesktop.Notifications.Notify", 0, "Tako", uint32(0), "", title, body, []string{"default", "Open Tako"}, hints, int32(-1)).Store(&notification)
		if err != nil {
			return
		}
		timer := time.NewTimer(5 * time.Minute)
		defer timer.Stop()
		for {
			select {
			case signal, ok := <-signals:
				if !ok {
					return
				}
				if len(signal.Body) == 0 || signal.Body[0] != notification {
					continue
				}
				if signal.Name == "org.freedesktop.Notifications.ActionInvoked" && len(signal.Body) > 1 && signal.Body[1] == "default" {
					if onClick != nil {
						onClick(id)
					}
					return
				}
				if signal.Name == "org.freedesktop.Notifications.NotificationClosed" {
					return
				}
			case <-timer.C:
				return
			}
		}
	}()
}
