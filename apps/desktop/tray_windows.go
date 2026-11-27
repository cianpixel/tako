//go:build windows

package main

import (
	_ "embed"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

//go:embed build/windows/icon.ico
var trayIconICO []byte

const (
	wmApp            = 0x8000
	wmTrayCallback   = wmApp + 1
	wmClose          = 0x0010
	wmDestroy        = 0x0002
	wmCommand        = 0x0111
	wmNull           = 0x0000
	wmLButtonUp      = 0x0202
	wmLButtonDblClk  = 0x0203
	wmRButtonUp      = 0x0205
	wmContextMenu    = 0x007B
	nimAdd              = 0x00000000
	nimModify           = 0x00000001
	nimDelete           = 0x00000002
	nifMessage          = 0x00000001
	nifIcon             = 0x00000002
	nifTip              = 0x00000004
	nifInfo             = 0x00000010
	niifUser            = 0x00000004
	niifNoSound         = 0x00000010
	niifLargeIcon       = 0x00000020
	ninBalloonUserClick = 0x0405
	imageIcon        = 1
	lrLoadFromFile   = 0x00000010
	lrDefaultSize    = 0x00000040
	mfString         = 0x00000000
	mfSeparator      = 0x00000800
	tpmLeftAlign     = 0x0000
	tpmBottomAlign   = 0x0020
	tpmRightButton   = 0x0002
	tpmReturnCmd     = 0x0100
	cmdTrayOpen      = 1001
	cmdTrayQuit      = 1002
)

var (
	modUser32               = windows.NewLazySystemDLL("user32.dll")
	modShell32              = windows.NewLazySystemDLL("shell32.dll")
	modKernel32             = windows.NewLazySystemDLL("kernel32.dll")
	procRegisterClassExW    = modUser32.NewProc("RegisterClassExW")
	procCreateWindowExW     = modUser32.NewProc("CreateWindowExW")
	procDestroyWindow       = modUser32.NewProc("DestroyWindow")
	procDefWindowProcW      = modUser32.NewProc("DefWindowProcW")
	procGetMessageW         = modUser32.NewProc("GetMessageW")
	procTranslateMessage    = modUser32.NewProc("TranslateMessage")
	procDispatchMessageW    = modUser32.NewProc("DispatchMessageW")
	procPostMessageW        = modUser32.NewProc("PostMessageW")
	procPostQuitMessage     = modUser32.NewProc("PostQuitMessage")
	procLoadImageW          = modUser32.NewProc("LoadImageW")
	procDestroyIcon         = modUser32.NewProc("DestroyIcon")
	procCreatePopupMenu     = modUser32.NewProc("CreatePopupMenu")
	procAppendMenuW         = modUser32.NewProc("AppendMenuW")
	procDestroyMenu         = modUser32.NewProc("DestroyMenu")
	procTrackPopupMenuEx    = modUser32.NewProc("TrackPopupMenuEx")
	procGetCursorPos        = modUser32.NewProc("GetCursorPos")
	procSetForegroundWindow = modUser32.NewProc("SetForegroundWindow")
	procRegisterWindowMsgW  = modUser32.NewProc("RegisterWindowMessageW")
	procShellNotifyIconW    = modShell32.NewProc("Shell_NotifyIconW")
	procGetModuleHandleW    = modKernel32.NewProc("GetModuleHandleW")
)

type wndClassExW struct {
	cbSize        uint32
	style         uint32
	lpfnWndProc   uintptr
	cbClsExtra    int32
	cbWndExtra    int32
	hInstance     uintptr
	hIcon         uintptr
	hCursor       uintptr
	hbrBackground uintptr
	lpszMenuName  *uint16
	lpszClassName *uint16
	hIconSm       uintptr
}

type point struct {
	x int32
	y int32
}

type msg struct {
	hwnd    uintptr
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	pt      point
}

type notifyIconDataW struct {
	cbSize           uint32
	hWnd             uintptr
	uID              uint32
	uFlags           uint32
	uCallbackMessage uint32
	hIcon            uintptr
	szTip            [128]uint16
	dwState          uint32
	dwStateMask      uint32
	szInfo           [256]uint16
	uVersion         uint32
	szInfoTitle      [64]uint16
	dwInfoFlags      uint32
	guidItem         windows.GUID
	hBalloonIcon     uintptr
}

type windowsTray struct {
	mu             sync.Mutex
	hwnd           uintptr
	hIcon          uintptr
	nid            notifyIconDataW
	taskbarMsg     uint32
	lastNotifID    string
	onShow         func()
	onBalloonClick func(notificationID string)
	onQuit         func()
	closed         bool
}

var (
	activeTrayMu sync.RWMutex
	activeTray   *windowsTray
)

func startWindowsTray(onShow func(), onBalloonClick func(string), onQuit func()) *windowsTray {
	t := &windowsTray{
		onShow:         onShow,
		onBalloonClick: onBalloonClick,
		onQuit:         onQuit,
	}
	activeTrayMu.Lock()
	activeTray = t
	activeTrayMu.Unlock()

	go t.runLoop()
	return t
}

func (t *windowsTray) Close() {
	t.mu.Lock()
	if t.closed {
		t.mu.Unlock()
		return
	}
	t.closed = true
	hwnd := t.hwnd
	t.mu.Unlock()

	if hwnd != 0 {
		procPostMessageW.Call(hwnd, wmClose, 0, 0)
	}
}

func copyUTF16Fixed(dst []uint16, s string) {
	for i := range dst {
		dst[i] = 0
	}
	if len(dst) <= 1 || s == "" {
		return
	}
	clean := strings.ReplaceAll(s, "\x00", "")
	u16 := utf16.Encode([]rune(clean))
	n := len(u16)
	if n >= len(dst) {
		n = len(dst) - 1
		// Avoid splitting a UTF-16 surrogate pair at the truncation boundary
		if n > 0 && u16[n-1] >= 0xD800 && u16[n-1] <= 0xDBFF {
			n--
		}
	}
	copy(dst[:n], u16[:n])
	dst[n] = 0
}

// ShowNotification displays a native Windows 11 Notification Center toast via the tray icon.
// Works even when the desktop window is hidden in the System Tray; clicking restores Tako and jumps to the target.
func (t *windowsTray) ShowNotification(title, body string, silent bool, notificationID string) {
	t.mu.Lock()
	if t.closed || t.hwnd == 0 {
		t.mu.Unlock()
		return
	}
	// Win32 Shell_NotifyIconW treats an empty szInfo as a request to hide the balloon;
	// ensure body is always non-empty so Windows never silently drops the notification.
	if strings.TrimSpace(title) == "" {
		title = "Tako"
	}
	if strings.TrimSpace(body) == "" {
		body = title
	}
	t.lastNotifID = notificationID
	nid := t.nid
	nid.uFlags = nifInfo | nifIcon | nifMessage | nifTip
	copyUTF16Fixed(nid.szInfoTitle[:], title)
	copyUTF16Fixed(nid.szInfo[:], body)
	flags := uint32(niifUser)
	if silent {
		flags |= niifNoSound
	}
	nid.dwInfoFlags = flags
	nid.hBalloonIcon = t.hIcon
	t.mu.Unlock()

	procShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(&nid)))
}

func (t *windowsTray) runLoop() {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	hInst, _, _ := procGetModuleHandleW.Call(0)
	className, _ := syscall.UTF16PtrFromString("TakoDesktopTrayWindow")
	taskbarMsgName, _ := syscall.UTF16PtrFromString("TaskbarCreated")
	tbMsg, _, _ := procRegisterWindowMsgW.Call(uintptr(unsafe.Pointer(taskbarMsgName)))
	t.taskbarMsg = uint32(tbMsg)

	wc := wndClassExW{
		cbSize:        uint32(unsafe.Sizeof(wndClassExW{})),
		lpfnWndProc:   syscall.NewCallback(trayWndProc),
		hInstance:     hInst,
		lpszClassName: className,
	}
	procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

	hwnd, _, _ := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(className)),
		0,
		0, 0, 0, 0,
		0, 0, hInst, 0,
	)
	if hwnd == 0 {
		return
	}

	hIcon := loadTrayIcon()

	nid := notifyIconDataW{
		cbSize:           uint32(unsafe.Sizeof(notifyIconDataW{})),
		hWnd:             hwnd,
		uID:              1,
		uFlags:           nifMessage | nifIcon | nifTip,
		uCallbackMessage: wmTrayCallback,
		hIcon:            hIcon,
	}
	tip, _ := syscall.UTF16FromString("Tako — AI Coding Workspace")
	copy(nid.szTip[:], tip)

	t.mu.Lock()
	t.hwnd = hwnd
	t.hIcon = hIcon
	t.nid = nid
	alreadyClosed := t.closed
	t.mu.Unlock()

	if alreadyClosed {
		procDestroyWindow.Call(hwnd)
		if hIcon != 0 {
			procDestroyIcon.Call(hIcon)
		}
		return
	}

	procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&nid)))

	var m msg
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}

	t.mu.Lock()
	nidCopy := t.nid
	iconHandle := t.hIcon
	t.hwnd = 0
	t.hIcon = 0
	t.mu.Unlock()

	procShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&nidCopy)))
	if iconHandle != 0 {
		procDestroyIcon.Call(iconHandle)
	}
}

func loadTrayIcon() uintptr {
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		if h, err := os.UserHomeDir(); err == nil {
			base = filepath.Join(h, "AppData", "Local")
		}
	}
	if base == "" || len(trayIconICO) == 0 {
		return 0
	}
	dir := filepath.Join(base, "tako")
	_ = os.MkdirAll(dir, 0o700)
	icoPath := filepath.Join(dir, "tako-tray.ico")
	if existing, err := os.ReadFile(icoPath); err != nil || len(existing) != len(trayIconICO) {
		_ = os.WriteFile(icoPath, trayIconICO, 0o600)
	}
	p, err := syscall.UTF16PtrFromString(icoPath)
	if err != nil {
		return 0
	}
	h, _, _ := procLoadImageW.Call(
		0,
		uintptr(unsafe.Pointer(p)),
		imageIcon,
		16,
		16,
		lrLoadFromFile|lrDefaultSize,
	)
	return h
}

func trayWndProc(hwnd uintptr, message uint32, wParam, lParam uintptr) uintptr {
	activeTrayMu.RLock()
	t := activeTray
	activeTrayMu.RUnlock()

	if t != nil && t.taskbarMsg != 0 && message == t.taskbarMsg {
		t.mu.Lock()
		nid := t.nid
		t.mu.Unlock()
		procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&nid)))
		return 0
	}

	switch message {
	case wmTrayCallback:
		switch uint32(lParam) {
		case wmLButtonUp, wmLButtonDblClk:
			if t != nil && t.onShow != nil {
				go t.onShow()
			}
		case ninBalloonUserClick:
			if t != nil {
				t.mu.Lock()
				nid := t.lastNotifID
				t.mu.Unlock()
				if t.onBalloonClick != nil {
					go t.onBalloonClick(nid)
				} else if t.onShow != nil {
					go t.onShow()
				}
			}
		case wmRButtonUp, wmContextMenu:
			if t != nil {
				showTrayPopupMenu(hwnd, t)
			}
		}
		return 0
	case wmClose:
		procDestroyWindow.Call(hwnd)
		return 0
	case wmDestroy:
		procPostQuitMessage.Call(0)
		return 0
	}
	ret, _, _ := procDefWindowProcW.Call(hwnd, uintptr(message), wParam, lParam)
	return ret
}

func showTrayPopupMenu(hwnd uintptr, t *windowsTray) {
	menu, _, _ := procCreatePopupMenu.Call()
	if menu == 0 {
		return
	}
	defer procDestroyMenu.Call(menu)

	openLabel, _ := syscall.UTF16PtrFromString("Open Tako")
	quitLabel, _ := syscall.UTF16PtrFromString("Quit Tako (Stop Daemon)")
	procAppendMenuW.Call(menu, mfString, cmdTrayOpen, uintptr(unsafe.Pointer(openLabel)))
	procAppendMenuW.Call(menu, mfSeparator, 0, 0)
	procAppendMenuW.Call(menu, mfString, cmdTrayQuit, uintptr(unsafe.Pointer(quitLabel)))

	var pt point
	procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	procSetForegroundWindow.Call(hwnd)

	cmd, _, _ := procTrackPopupMenuEx.Call(
		menu,
		tpmLeftAlign|tpmBottomAlign|tpmRightButton|tpmReturnCmd,
		uintptr(pt.x),
		uintptr(pt.y),
		hwnd,
		0,
	)
	procPostMessageW.Call(hwnd, wmNull, 0, 0)

	switch uint32(cmd) {
	case cmdTrayOpen:
		if t.onShow != nil {
			go t.onShow()
		}
	case cmdTrayQuit:
		if t.onQuit != nil {
			go t.onQuit()
		}
	}
}
