//go:build windows

package projects

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func createWorktreeJunction(src, dst string) error {
	if !filepath.IsAbs(src) || !filepath.IsAbs(dst) || strings.HasPrefix(src, `\\`) {
		return os.ErrInvalid
	}
	if err := os.Mkdir(dst, 0755); err != nil {
		return err
	}
	complete := false
	defer func() {
		if !complete {
			_ = os.Remove(dst)
		}
	}()
	name, err := windows.UTF16PtrFromString(dst)
	if err != nil {
		return err
	}
	handle, err := windows.CreateFile(name, windows.GENERIC_WRITE, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT|windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(handle)
	substitute, err := windows.UTF16FromString(`\??\` + src)
	if err != nil {
		return err
	}
	printName, err := windows.UTF16FromString(src)
	if err != nil {
		return err
	}
	data := make([]byte, 16+2*(len(substitute)+len(printName)))
	if len(data) > 16384 {
		return os.ErrInvalid
	}
	binary.LittleEndian.PutUint32(data, 0xA0000003)
	binary.LittleEndian.PutUint16(data[4:], uint16(len(data)-8))
	binary.LittleEndian.PutUint16(data[10:], uint16((len(substitute)-1)*2))
	binary.LittleEndian.PutUint16(data[12:], uint16(len(substitute)*2))
	binary.LittleEndian.PutUint16(data[14:], uint16((len(printName)-1)*2))
	for i, value := range append(substitute, printName...) {
		binary.LittleEndian.PutUint16(data[16+i*2:], value)
	}
	var returned uint32
	if err := windows.DeviceIoControl(handle, 0x900A4, &data[0], uint32(len(data)), nil, 0, &returned, nil); err != nil {
		return err
	}
	complete = true
	return nil
}
