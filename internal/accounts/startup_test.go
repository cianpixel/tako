package accounts

import (
	"context"
	"github.com/cianpixel/tako/internal/storage"
	"os"
	"path/filepath"
	"testing"
)

func TestStartupRegistersDefaultHomeWithoutLoginProbe(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	if err := os.MkdirAll(filepath.Join(root, ".codex"), 0700); err != nil {
		t.Fatal(err)
	}
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewService(db.SQL, filepath.Join(root, "homes"))
	if err := svc.RegisterDefaultCodexHome(context.Background()); err != nil {
		t.Fatal(err)
	}
	items, err := svc.List("codex")
	if err != nil || len(items) != 1 {
		t.Fatalf("registration: %+v %v", items, err)
	}
	if items[0].Status != "unknown" || !items[0].IsGlobalDefault {
		t.Fatalf("status must await background check: %+v", items[0])
	}
	if err := svc.RegisterDefaultCodexHome(context.Background()); err != nil {
		t.Fatal(err)
	}
	items, _ = svc.List("codex")
	if len(items) != 1 {
		t.Fatal("duplicate default account")
	}
}
