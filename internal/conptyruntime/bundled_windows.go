//go:build windows && bundled_conpty

package conptyruntime

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sync"

	"golang.org/x/sys/windows"
)

// Microsoft's redistributable preserves SIXEL sequences that inbox conhost drops.
// Keep the DLL and OpenConsole from the same release; see README.md for provenance.
//
//go:embed assets/*.nupkg manifest.json
var runtimeAssets embed.FS

var runtimeOnce sync.Once
var runtimeErr error
var runtimePath string

const Bundled = true

// DLLPath extracts the pinned Microsoft runtime once and returns its absolute path.
func DLLPath() (string, error) {
	runtimeOnce.Do(func() { runtimeErr = loadRuntime() })
	return runtimePath, runtimeErr
}

// Release lets OpenConsole close its output when its final client exits, so the
// reader can drain all remaining output and observe EOF before closing its pipe.
func Release(handle uintptr) error {
	path, err := DLLPath()
	if err != nil {
		return err
	}
	proc := windows.NewLazyDLL(path).NewProc("ConptyReleasePseudoConsole")
	if err := proc.Find(); err != nil {
		return err
	}
	result, _, _ := proc.Call(handle)
	if result != 0 {
		return fmt.Errorf("ConptyReleasePseudoConsole: HRESULT 0x%x", result)
	}
	return nil
}

func loadRuntime() error {
	arch := map[string]string{"amd64": "x64", "arm64": "arm64", "386": "x86"}[runtime.GOARCH]
	if arch == "" {
		return fmt.Errorf("unsupported ConPTY architecture %s", runtime.GOARCH)
	}
	cacheDir, err := os.UserCacheDir()
	if err != nil {
		return err
	}
	var manifest struct {
		Version       string                                             `json:"version"`
		Archive       string                                             `json:"archive"`
		SHA256        string                                             `json:"sha256"`
		Architectures map[string][]struct{ Source, Name, SHA256 string } `json:"architectures"`
	}
	metadata, err := runtimeAssets.ReadFile("manifest.json")
	if err != nil {
		return err
	}
	if err := json.Unmarshal(metadata, &manifest); err != nil {
		return err
	}
	runtimePackage, err := runtimeAssets.ReadFile(manifest.Archive)
	if err != nil {
		return err
	}
	if fmt.Sprintf("%x", sha256.Sum256(runtimePackage)) != manifest.SHA256 {
		return fmt.Errorf("ConPTY archive checksum mismatch")
	}
	dir := filepath.Join(cacheDir, "Tako", "conpty", manifest.Version, arch)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	archive, err := zip.NewReader(bytes.NewReader(runtimePackage), int64(len(runtimePackage)))
	if err != nil {
		return err
	}
	entries := manifest.Architectures[arch]
	if len(entries) != 2 {
		return fmt.Errorf("missing ConPTY architecture %s", arch)
	}
	for _, entry := range entries {
		source, name := entry.Source, entry.Name
		if filepath.Base(name) != name {
			return fmt.Errorf("invalid ConPTY filename %q", name)
		}
		file, err := archive.Open(source)
		if err != nil {
			return err
		}
		data, err := io.ReadAll(file)
		_ = file.Close()
		if err != nil {
			return err
		}
		if fmt.Sprintf("%x", sha256.Sum256(data)) != entry.SHA256 {
			return fmt.Errorf("ConPTY file checksum mismatch: %s", name)
		}
		path := filepath.Join(dir, name)
		if existing, err := os.ReadFile(path); err == nil && bytes.Equal(existing, data) {
			continue
		}
		// Atomic replacement permits separate Tako processes to initialize together.
		temp, err := os.CreateTemp(dir, name+"-*")
		if err != nil {
			return err
		}
		tempName := temp.Name()
		_, writeErr := temp.Write(data)
		closeErr := temp.Close()
		if writeErr != nil || closeErr != nil {
			_ = os.Remove(tempName)
			return fmt.Errorf("extract %s: write=%v close=%v", name, writeErr, closeErr)
		}
		if err := os.Rename(tempName, path); err != nil {
			_ = os.Remove(tempName)
			// Another process may already have extracted and loaded this file.
			existing, readErr := os.ReadFile(path)
			if readErr != nil || !bytes.Equal(existing, data) {
				return err
			}
		}
	}
	runtimePath = filepath.Join(dir, "conpty.dll")
	return nil
}
