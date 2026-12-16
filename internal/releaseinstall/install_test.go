package releaseinstall

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestBundledInstallerMatchesPublicInstaller(t *testing.T) {
	public, err := os.ReadFile(filepath.Join("..", "..", "install.sh"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(public, installer) {
		t.Fatal("bundled installer differs from install.sh")
	}
}

func TestTakoKindRejectsOtherInstallations(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux installation paths")
	}
	home := t.TempDir()
	path := filepath.Join(home, ".local", "bin", "tako")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("binary"), 0700); err != nil {
		t.Fatal(err)
	}
	if kind, err := TakoKind(path, home); err != nil || kind != "server" {
		t.Fatalf("kind = %q, error = %v", kind, err)
	}
	if _, err := TakoKind(path, filepath.Join(home, "other")); err == nil {
		t.Fatal("accepted an unrelated installation")
	}
}
