//go:build windows

package api

import (
	"encoding/json"
	"encoding/xml"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unicode/utf16"
	"unsafe"

	"github.com/cianpixel/tako/internal/config"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	takoToastAppID   = "Tako.Desktop"
	takoNotifyScheme = "tako-notify"
)

var (
	ensureAppIDOnce sync.Once

	notifUser32             = windows.NewLazySystemDLL("user32.dll")
	procEnumWindows         = notifUser32.NewProc("EnumWindows")
	procGetWindowTextW      = notifUser32.NewProc("GetWindowTextW")
	procGetWindowTextLenW   = notifUser32.NewProc("GetWindowTextLengthW")
	procIsIconic            = notifUser32.NewProc("IsIconic")
	procShowWindow          = notifUser32.NewProc("ShowWindow")
	procSetWindowPos        = notifUser32.NewProc("SetWindowPos")
	procSetForegroundWindow = notifUser32.NewProc("SetForegroundWindow")
	procBringWindowToTop    = notifUser32.NewProc("BringWindowToTop")

	modCombase              = windows.NewLazySystemDLL("combase.dll")
	procRoInitialize        = modCombase.NewProc("RoInitialize")
	procRoUninitialize      = modCombase.NewProc("RoUninitialize")
	procRoGetActivationFact = modCombase.NewProc("RoGetActivationFactory")
	procRoActivateInstance  = modCombase.NewProc("RoActivateInstance")
	procWindowsCreateString = modCombase.NewProc("WindowsCreateString")
	procWindowsDeleteString = modCombase.NewProc("WindowsDeleteString")
)

const (
	swShow        = 5
	swRestore     = 9
	swpNoMove     = 0x0002
	swpNoSize     = 0x0001
	swpShowWindow = 0x0040

	roInitMultithreaded = 1
)

// WinRT COM Interface GUIDs (stable across Windows 10 & Windows 11).
var (
	iidIXmlDocumentIO = windows.GUID{
		Data1: 0x6CD0E74E, Data2: 0xEE65, Data3: 0x4489,
		Data4: [8]byte{0x9E, 0xBF, 0xCA, 0x43, 0xE8, 0x7B, 0xA6, 0x37},
	}
	iidIToastNotificationFactory = windows.GUID{
		Data1: 0x04124B20, Data2: 0x82C6, Data3: 0x4229,
		Data4: [8]byte{0xB1, 0x09, 0xFD, 0x9E, 0xD4, 0x66, 0x2B, 0x53},
	}
	iidIToastNotificationManagerStatics = windows.GUID{
		Data1: 0x50AC103F, Data2: 0xD235, Data3: 0x4598,
		Data4: [8]byte{0xBB, 0xEF, 0x98, 0xFE, 0x4D, 0x1A, 0x3A, 0xD4},
	}
)

type comObject struct {
	vtable *[16]uintptr
}

func comRelease(obj *comObject) {
	if obj == nil {
		return
	}
	syscall.SyscallN(obj.vtable[2], uintptr(unsafe.Pointer(obj)))
}

func comQueryInterface(obj *comObject, iid *windows.GUID) (*comObject, error) {
	if obj == nil {
		return nil, syscall.EINVAL
	}
	var out *comObject
	hr, _, _ := syscall.SyscallN(obj.vtable[0], uintptr(unsafe.Pointer(obj)), uintptr(unsafe.Pointer(iid)), uintptr(unsafe.Pointer(&out)))
	if int32(hr) < 0 {
		return nil, syscall.Errno(hr)
	}
	return out, nil
}

func makeHString(s string) (uintptr, error) {
	u16 := utf16.Encode([]rune(s))
	var hs uintptr
	var p uintptr
	if len(u16) > 0 {
		p = uintptr(unsafe.Pointer(&u16[0]))
	}
	hr, _, _ := procWindowsCreateString.Call(p, uintptr(len(u16)), uintptr(unsafe.Pointer(&hs)))
	if int32(hr) < 0 {
		return 0, syscall.Errno(hr)
	}
	return hs, nil
}

func deleteHString(hs uintptr) {
	if hs != 0 {
		procWindowsDeleteString.Call(hs)
	}
}

func escapeXMLText(s string) string {
	var b strings.Builder
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

func ensureTakoToastAppIDAndProtocol() {
	ensureAppIDOnce.Do(func() {
		// 1. Register Tako.Desktop AppUserModelId so Windows 11 Toast shows "Tako" + Tako icon.
		if k, _, err := registry.CreateKey(registry.CURRENT_USER, `Software\Classes\AppUserModelId\`+takoToastAppID, registry.SET_VALUE); err == nil {
			_ = k.SetStringValue("DisplayName", "Tako")
			if paths, pErr := config.DefaultPaths(); pErr == nil && paths.DataDir != "" {
				icoPath := filepath.Join(paths.DataDir, "tako-tray.ico")
				if _, statErr := os.Stat(icoPath); statErr == nil {
					_ = k.SetStringValue("IconUri", icoPath)
				}
			}
			_ = k.Close()
		}

		// 2. Register per-user tako-notify:// URL protocol invoking the executable directly
		// (zero VBS, zero wscript.exe, zero console flash when running via tako-desktop.exe).
		exePath, err := os.Executable()
		if err != nil || exePath == "" {
			return
		}
		if rk, _, err := registry.CreateKey(registry.CURRENT_USER, `Software\Classes\`+takoNotifyScheme, registry.SET_VALUE); err == nil {
			_ = rk.SetStringValue("", "URL:Tako Notification Protocol")
			_ = rk.SetStringValue("URL Protocol", "")
			_ = rk.Close()
		}
		if ck, _, err := registry.CreateKey(registry.CURRENT_USER, `Software\Classes\`+takoNotifyScheme+`\shell\open\command`, registry.SET_VALUE); err == nil {
			_ = ck.SetStringValue("", `"`+exePath+`" notify-click "%1"`)
			_ = ck.Close()
		}
	})
}

func focusTakoWindow() {
	var target uintptr
	cb := syscall.NewCallback(func(hwnd, lparam uintptr) uintptr {
		length, _, _ := procGetWindowTextLenW.Call(hwnd)
		if length == 0 || length > 256 {
			return 1
		}
		buf := make([]uint16, length+1)
		procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), length+1)
		title := syscall.UTF16ToString(buf)
		if strings.HasPrefix(title, "Tako —") || title == "Tako" || strings.Contains(title, "Tako — Terminal-first") {
			target = hwnd
			return 0
		}
		return 1
	})
	procEnumWindows.Call(cb, 0)
	if target == 0 {
		return
	}
	iconic, _, _ := procIsIconic.Call(target)
	if iconic != 0 {
		procShowWindow.Call(target, swRestore)
	} else {
		procShowWindow.Call(target, swShow)
	}
	hwndTopMost := ^uintptr(0)   // -1 (HWND_TOPMOST)
	hwndNoTopMost := ^uintptr(1) // -2 (HWND_NOTOPMOST)
	flags := uintptr(swpNoMove | swpNoSize | swpShowWindow)
	procSetWindowPos.Call(target, hwndTopMost, 0, 0, 0, 0, flags)
	procSetWindowPos.Call(target, hwndNoTopMost, 0, 0, 0, 0, flags)
	procBringWindowToTop.Call(target)
	procSetForegroundWindow.Call(target)
}

type nativeNotifTarget struct {
	ID         string `json:"id"`
	TerminalID string `json:"terminal_id,omitempty"`
	ProjectID  string `json:"project_id,omitempty"`
	CWD        string `json:"cwd,omitempty"`
}

var (
	nativeNotifTargetsMu sync.Mutex
	nativeNotifTargets   = map[string]nativeNotifTarget{}
)

func (s *Server) handleNativeNotification(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CompletedTurnID  string `json:"completed_turn_id"`
		ActivityState    string `json:"activity_state"`
		ActivityRevision uint64 `json:"activity_revision"`
		ID               string `json:"id"`
		Title            string `json:"title"`
		Body             string `json:"body"`
		Silent           bool   `json:"silent"`
		TerminalID       string `json:"terminal_id"`
		ProjectID        string `json:"project_id"`
		CWD              string `json:"cwd"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "invalid request body")
		return
	}
	if body.CompletedTurnID != "" && !s.Terminals.ClaimCompletionToast(body.TerminalID, body.CompletedTurnID) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "skipped"})
		return
	}
	if body.ActivityState != "" && !s.Terminals.ClaimActivityToast(body.TerminalID, body.ActivityState, body.ActivityRevision) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "skipped"})
		return
	}
	title := strings.TrimSpace(strings.ReplaceAll(body.Title, "\x00", ""))
	if title == "" {
		title = "Tako"
	}
	msg := strings.TrimSpace(strings.ReplaceAll(body.Body, "\x00", ""))
	if msg == "" {
		msg = title
	}
	notifID := strings.TrimSpace(body.ID)
	if notifID != "" {
		nativeNotifTargetsMu.Lock()
		if len(nativeNotifTargets) > 100 {
			nativeNotifTargets = map[string]nativeNotifTarget{}
		}
		nativeNotifTargets[notifID] = nativeNotifTarget{
			ID:         notifID,
			TerminalID: strings.TrimSpace(body.TerminalID),
			ProjectID:  strings.TrimSpace(body.ProjectID),
			CWD:        strings.TrimSpace(body.CWD),
		}
		nativeNotifTargetsMu.Unlock()
	}
	go showWindowsToastNotification(notifID, title, msg, body.Silent)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleNativeNotificationClicked(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	focusTakoWindow()
	id := strings.TrimRight(strings.TrimSpace(body.ID), "/")
	if id != "" && s.Events != nil {
		nativeNotifTargetsMu.Lock()
		target, ok := nativeNotifTargets[id]
		nativeNotifTargetsMu.Unlock()
		if !ok {
			target = nativeNotifTarget{ID: id}
		}
		s.Events.Publish("notification.clicked", target)
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// showWindowsToastNotification delivers a native Windows 10/11 Toast Notification
// directly via WinRT COM (combase.dll) with zero external processes (no PowerShell, no VBS).
func showWindowsToastNotification(notifID, title, body string, silent bool) error {
	ensureTakoToastAppIDAndProtocol()

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	hr, _, _ := procRoInitialize.Call(roInitMultithreaded)
	if int32(hr) >= 0 {
		defer procRoUninitialize.Call()
	}

	silentAudio := ""
	if silent {
		silentAudio = `<audio silent="true"/>`
	}
	launchURI := takoNotifyScheme + "://click?id=" + url.QueryEscape(notifID)
	toastXML := `<toast activationType="protocol" launch="` + escapeXMLText(launchURI) + `">` +
		`<visual><binding template="ToastGeneric">` +
		`<text>` + escapeXMLText(title) + `</text>` +
		`<text>` + escapeXMLText(body) + `</text>` +
		`</binding></visual>` + silentAudio + `</toast>`

	// 1. Activate Windows.Data.Xml.Dom.XmlDocument and load toast XML
	hsXmlClass, err := makeHString("Windows.Data.Xml.Dom.XmlDocument")
	if err != nil {
		return err
	}
	defer deleteHString(hsXmlClass)

	var xmlDoc *comObject
	hr, _, _ = procRoActivateInstance.Call(hsXmlClass, uintptr(unsafe.Pointer(&xmlDoc)))
	if int32(hr) < 0 || xmlDoc == nil {
		return syscall.Errno(hr)
	}
	defer comRelease(xmlDoc)

	xmlDocIO, err := comQueryInterface(xmlDoc, &iidIXmlDocumentIO)
	if err != nil {
		return err
	}
	defer comRelease(xmlDocIO)

	hsXmlPayload, err := makeHString(toastXML)
	if err != nil {
		return err
	}
	defer deleteHString(hsXmlPayload)

	// IXmlDocumentIO::LoadXml is vtable slot 6
	hr, _, _ = syscall.SyscallN(xmlDocIO.vtable[6], uintptr(unsafe.Pointer(xmlDocIO)), hsXmlPayload)
	if int32(hr) < 0 {
		return syscall.Errno(hr)
	}

	// 2. Create ToastNotification via IToastNotificationFactory::CreateToastNotification (slot 6)
	hsToastClass, err := makeHString("Windows.UI.Notifications.ToastNotification")
	if err != nil {
		return err
	}
	defer deleteHString(hsToastClass)

	var toastFactory *comObject
	hr, _, _ = procRoGetActivationFact.Call(
		hsToastClass,
		uintptr(unsafe.Pointer(&iidIToastNotificationFactory)),
		uintptr(unsafe.Pointer(&toastFactory)),
	)
	if int32(hr) < 0 || toastFactory == nil {
		return syscall.Errno(hr)
	}
	defer comRelease(toastFactory)

	var toast *comObject
	hr, _, _ = syscall.SyscallN(
		toastFactory.vtable[6],
		uintptr(unsafe.Pointer(toastFactory)),
		uintptr(unsafe.Pointer(xmlDoc)),
		uintptr(unsafe.Pointer(&toast)),
	)
	if int32(hr) < 0 || toast == nil {
		return syscall.Errno(hr)
	}
	defer comRelease(toast)

	// 3. Get IToastNotifier via IToastNotificationManagerStatics::CreateToastNotifierWithId (slot 7)
	hsMgrClass, err := makeHString("Windows.UI.Notifications.ToastNotificationManager")
	if err != nil {
		return err
	}
	defer deleteHString(hsMgrClass)

	var mgrStatics *comObject
	hr, _, _ = procRoGetActivationFact.Call(
		hsMgrClass,
		uintptr(unsafe.Pointer(&iidIToastNotificationManagerStatics)),
		uintptr(unsafe.Pointer(&mgrStatics)),
	)
	if int32(hr) < 0 || mgrStatics == nil {
		return syscall.Errno(hr)
	}
	defer comRelease(mgrStatics)

	hsAppID, err := makeHString(takoToastAppID)
	if err != nil {
		return err
	}
	defer deleteHString(hsAppID)

	var notifier *comObject
	hr, _, _ = syscall.SyscallN(
		mgrStatics.vtable[7],
		uintptr(unsafe.Pointer(mgrStatics)),
		hsAppID,
		uintptr(unsafe.Pointer(&notifier)),
	)
	if int32(hr) < 0 || notifier == nil {
		return syscall.Errno(hr)
	}
	defer comRelease(notifier)

	// 4. Show toast via IToastNotifier::Show (slot 6)
	hr, _, _ = syscall.SyscallN(notifier.vtable[6], uintptr(unsafe.Pointer(notifier)), uintptr(unsafe.Pointer(toast)))
	if int32(hr) < 0 {
		return syscall.Errno(hr)
	}
	return nil
}
