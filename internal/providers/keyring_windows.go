//go:build windows

package providers

import (
	"fmt"
	"os"
	"syscall"
	"unsafe"
)

const (
	agyKeyringTargetName = "gemini:antigravity"
	agyKeyringUserName   = "antigravity"

	credTypeGeneric        = 1
	credPersistLocalMachine = 2
	errCredNotFound        = syscall.Errno(1168) // ERROR_NOT_FOUND
)

var (
	advapi32DLL   = syscall.NewLazyDLL("advapi32.dll")
	procCredReadW  = advapi32DLL.NewProc("CredReadW")
	procCredWriteW = advapi32DLL.NewProc("CredWriteW")
	procCredDeleteW = advapi32DLL.NewProc("CredDeleteW")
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

// ReadAntigravityKeyringToken reads the active Antigravity OAuth token blob from
// Windows Credential Manager ("gemini:antigravity"). Returns os.ErrNotExist if absent.
func ReadAntigravityKeyringToken() ([]byte, error) {
	target, err := syscall.UTF16PtrFromString(agyKeyringTargetName)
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
		return nil, fmt.Errorf("CredReadW(%s): %w", agyKeyringTargetName, callErr)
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

// WriteAntigravityKeyringToken writes an Antigravity OAuth token blob to Windows
// Credential Manager ("gemini:antigravity"), compacting it first so it always fits
// safely under Windows' 2,560-byte CRED_MAX_CREDENTIAL_BLOB_SIZE limit.
func WriteAntigravityKeyringToken(raw []byte) error {
	payload := CompactAntigravityKeyringToken(raw)
	if len(payload) == 0 {
		return fmt.Errorf("empty antigravity token payload")
	}
	target, err := syscall.UTF16PtrFromString(agyKeyringTargetName)
	if err != nil {
		return err
	}
	user, err := syscall.UTF16PtrFromString(agyKeyringUserName)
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
		return fmt.Errorf("CredWriteW(%s): %w", agyKeyringTargetName, callErr)
	}
	return nil
}

// DeleteAntigravityKeyringToken removes "gemini:antigravity" from Windows Credential Manager.
// Returns nil if the credential does not exist.
func DeleteAntigravityKeyringToken() error {
	target, err := syscall.UTF16PtrFromString(agyKeyringTargetName)
	if err != nil {
		return err
	}
	r1, _, callErr := procCredDeleteW.Call(
		uintptr(unsafe.Pointer(target)),
		uintptr(credTypeGeneric),
		0,
	)
	if r1 == 0 && callErr != errCredNotFound {
		return fmt.Errorf("CredDeleteW(%s): %w", agyKeyringTargetName, callErr)
	}
	return nil
}
