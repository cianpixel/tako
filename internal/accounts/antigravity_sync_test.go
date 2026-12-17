package accounts

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/cianpixel/tako/internal/providers"
	"github.com/cianpixel/tako/internal/storage"
)

func TestLiveAntigravitySync(t *testing.T) {
	if os.Getenv("TAKO_AGY_LIVE_TEST") != "1" {
		t.Skip("opt-in host credential check")
	}
	want := providers.ReadAntigravityIdentity().Email
	if want == "" {
		t.Fatal("host credential identity was not found")
	}
	root := t.TempDir()
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := NewService(db.SQL, filepath.Join(root, "homes", "codex"))
	for i := 0; i < 2; i++ {
		acc, err := s.SyncActiveAntigravityAccount(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if acc == nil || acc.Email != want || !acc.IsGlobalDefault {
			t.Fatal("sync did not save the active identity")
		}
	}
	list, err := s.List("antigravity")
	if err != nil || len(list) != 1 {
		t.Fatal("repeated sync did not reuse the same account")
	}
}

func TestLiveAntigravityLoginIsolation(t *testing.T) {
	if os.Getenv("TAKO_AGY_LIVE_TEST") != "1" {
		t.Skip("opt-in host CLI check")
	}
	before, _, err := providers.ReadActiveAntigravityToken()
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := NewService(db.SQL, filepath.Join(root, "homes", "codex"))
	attempt, err := s.BeginAntigravityLogin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer s.EndAntigravityLogin(attempt)
	cmd := exec.Command("agy", "login", "--status")
	cmd.Env = attempt.Env
	out, err := cmd.CombinedOutput()
	if err == nil || bytes.Contains(out, []byte("Signed in as ")) {
		t.Fatal("isolated login reused the host's saved identity")
	}
	after, _, err := providers.ReadActiveAntigravityToken()
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("isolated status check changed native credentials")
	}
}
