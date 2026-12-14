package main

import (
	_ "embed"

	"github.com/godbus/dbus/v5"
	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed build/appicon.png
var trayIconICO []byte

type windowsTray struct{ tray *application.SystemTray }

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
	return &windowsTray{tray: tray}
}

func (t *windowsTray) Close() { t.tray.Destroy() }
func (*windowsTray) ShowNotification(title, body string, silent bool, _ string) {
	showFallbackNotification(title, body, silent)
}

func showFallbackNotification(title, body string, silent bool) {
	go func() {
		conn, err := dbus.ConnectSessionBus()
		if err != nil {
			return
		}
		defer conn.Close()
		hints := map[string]dbus.Variant{"suppress-sound": dbus.MakeVariant(silent)}
		conn.Object("org.freedesktop.Notifications", "/org/freedesktop/Notifications").Call("org.freedesktop.Notifications.Notify", 0, "Tako", uint32(0), "", title, body, []string{}, hints, int32(-1))
	}()
}
