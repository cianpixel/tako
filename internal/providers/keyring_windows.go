//go:build windows

package providers

import (
	"encoding/json"
	"fmt"
	"os"
	"syscall"
	"unsafe"
)

const (
	agyKeyringUserName    = "antigravity"
	agyUnifiedKeyringName = "antigravity-unified"

	credTypeGeneric         = 1
	credPersistLocalMachine = 2
	errCredNotFound         = syscall.Errno(1168) // ERROR_NOT_FOUND
)

var (
	advapi32DLL    = syscall.NewLazyDLL("advapi32.dll")
	procCredReadW  = advapi32DLL.NewProc("CredReadW")
	procCredWriteW = advapi32DLL.NewProc("CredWriteW")
	procCredFree   = advapi32DLL.NewProc("CredFree")
)

// winCredential matches the Windows CREDENTIALW structure layout on 64-bit Windows.
type winCredential struct {
	Flags              uint32
	Type               uint32
	TargetName         *uint16
	Comment            *uint16
	LastWritten        syscall.Filetime
	CredentialBlobSize uint32
	CredentialBlob     *byte
	Persist            uint32
	AttributeCount     uint32
	Attributes         uintptr
	TargetAlias        *uint16
	UserName           *uint16
}

// ReadAntigravityKeyringToken reads only the slot selected by agy's session flag.
func ReadAntigravityKeyringToken() ([]byte, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	slot, err := NewAntigravityCredentialStore(home).activeSlot()
	if err != nil {
		return nil, err
	}
	return readAntigravityKeyringToken(slot)
}

func readAntigravityKeyringToken(name string) ([]byte, error) {
	target, err := syscall.UTF16PtrFromString("gemini:" + name)
	if err != nil {
		return nil, err
	}
	var cred *winCredential
	r1, _, callErr := procCredReadW.Call(
		uintptr(unsafe.Pointer(target)),
		uintptr(credTypeGeneric),
		0,
		uintptr(unsafe.Pointer(&cred)),
	)
	if r1 == 0 {
		if callErr == errCredNotFound {
			return nil, os.ErrNotExist
		}
		return nil, fmt.Errorf("CredReadW(gemini:%s): %w", name, callErr)
	}
	defer procCredFree.Call(uintptr(unsafe.Pointer(cred)))

	if cred == nil || cred.CredentialBlobSize == 0 || cred.CredentialBlob == nil {
		return nil, os.ErrNotExist
	}
	raw := unsafe.Slice(cred.CredentialBlob, cred.CredentialBlobSize)
	out := make([]byte, len(raw))
	copy(out, raw)
	return out, nil
}

// WriteAntigravityKeyringToken publishes a verified account switch.
func WriteAntigravityKeyringToken(raw []byte) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	store := NewAntigravityCredentialStore(home)
	current, err := store.Read()
	if err != nil {
		return err
	}
	return store.CompareAndSwap(raw, current)
}

func writeAntigravityKeyringToken(name string, payload []byte) error {
	if _, err := ParseAntigravityCredential(payload); err != nil {
		return err
	}
	if len(payload) > 2560 {
		return fmt.Errorf("Antigravity credential exceeds the Windows keyring size limit")
	}
	target, err := syscall.UTF16PtrFromString("gemini:" + name)
	if err != nil {
		return err
	}
	user, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return err
	}
	cred := winCredential{
		Type:               credTypeGeneric,
		TargetName:         target,
		CredentialBlobSize: uint32(len(payload)),
		CredentialBlob:     &payload[0],
		Persist:            credPersistLocalMachine,
		UserName:           user,
	}
	r1, _, callErr := procCredWriteW.Call(
		uintptr(unsafe.Pointer(&cred)),
		0,
	)
	if r1 == 0 {
		return fmt.Errorf("CredWriteW(gemini:%s): %w", name, callErr)
	}
	return nil
}

func antigravityKeyringName(raw []byte) string {
	var token struct {
		Unified bool `json:"unified"`
	}
	if json.Unmarshal(raw, &token) == nil && token.Unified {
		return agyUnifiedKeyringName
	}
	return agyKeyringUserName
}
