package storage

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/cianpixel/tako/internal/config"
)

func TestWorkspacePathIdentityKeepsLinuxCaseAndWSLAliases(t *testing.T) {
	if NormalizePathKey(`C:\Work\Repo\`) != NormalizePathKey(`c:/work/repo`) {
		t.Fatal("Windows aliases split")
	}
	upper := NormalizePathKey(`\\wsl$\Ubuntu\home\Dev\Repo`)
	if upper != NormalizePathKey(`\\wsl.localhost\Ubuntu\home\Dev\Repo\`) {
		t.Fatal("WSL host aliases split")
	}
	if upper == NormalizePathKey(`\\wsl.localhost\Ubuntu\home\Dev\repo`) {
		t.Fatal("case-sensitive WSL workspaces merged")
	}
	if NormalizePathKey("/home/Dev/Repo") == NormalizePathKey("/home/Dev/repo") {
		t.Fatal("case-sensitive Linux workspaces merged")
	}
	path, ok := config.NormalizeWSLPath(`\\wsl$\Ubuntu\home\Dev\Repo`)
	if !ok || path != `\\wsl.localhost\Ubuntu\home\Dev\Repo` {
		t.Fatalf("WSL canonicalization lost case: %q", path)
	}
}

func TestWorktreeAccountLookupUsesUIPathIdentity(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "settings.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	entries := map[string]any{`c:\work\repo`: map[string]string{"accountId": "windows-account"}, `\\wsl.localhost\Ubuntu\home\Dev\Repo`: map[string]string{"accountId": "wsl-upper"}, `\\wsl.localhost\Ubuntu\home\Dev\repo`: map[string]string{"accountId": "wsl-lower"}}
	raw, _ := json.Marshal(entries)
	if err := db.SetSetting("worktree_meta", raw); err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]string{`C:/Work/Repo/`: "windows-account", `\\wsl$\Ubuntu\home\Dev\Repo`: "wsl-upper", `\\wsl.localhost\Ubuntu\home\Dev\repo`: "wsl-lower"} {
		if got := db.GetWorktreeCodexAccountID(path); got != want {
			t.Fatalf("%s: got %s, expected %s", path, got, want)
		}
	}
}
