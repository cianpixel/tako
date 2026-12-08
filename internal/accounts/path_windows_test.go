package accounts

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/storage"
	"golang.org/x/sys/windows"
)

func TestDefaultCodexHomeRecognizesImportedShortAlias(t *testing.T) {
	root := filepath.Join(t.TempDir(), "Long account home directory")
	if err := os.MkdirAll(filepath.Join(root, ".codex"), 0700); err != nil {
		t.Fatal(err)
	}
	longRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	input, _ := windows.UTF16PtrFromString(root)
	buf := make([]uint16, 32768)
	n, err := windows.GetShortPathName(input, &buf[0], uint32(len(buf)))
	if err != nil || n == 0 || n >= uint32(len(buf)) {
		t.Fatalf("short path: %d %v", n, err)
	}
	shortRoot := windows.UTF16ToString(buf[:n])
	if strings.EqualFold(shortRoot, longRoot) {
		t.Skip("8.3 aliases are disabled on this volume")
	}
	t.Setenv("HOME", longRoot)
	t.Setenv("USERPROFILE", longRoot)
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewService(db.SQL, filepath.Join(root, "homes"))
	acc, err := svc.importCodexHome(context.Background(), "Imported short alias", filepath.Join(shortRoot, ".codex"), false)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.RegisterDefaultCodexHome(context.Background()); err != nil {
		t.Fatal("default registration duplicated imported short alias:", err)
	}
	if _, err := svc.importCodexHome(context.Background(), "Long alias", filepath.Join(longRoot, ".codex"), false); err == nil || !strings.Contains(err.Error(), "already registered") {
		t.Fatalf("duplicate alias import: %v", err)
	}
	items, err := svc.List("codex")
	if err != nil || len(items) != 1 || items[0].ID != acc.ID {
		t.Fatalf("account identity changed: %+v %v", items, err)
	}
}
