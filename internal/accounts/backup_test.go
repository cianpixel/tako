package accounts

import (
	"context"
	"encoding/json"
	"github.com/cianpixel/tako/internal/storage"
	"path/filepath"
	"reflect"
	"testing"
)

func TestBackupCodexRoundTrip(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := NewService(db.SQL, filepath.Join(root, "homes"))
	backup := Backup{Format: BackupFormat, Accounts: []BackupEntry{{Provider: "codex", DisplayName: "Restored", Credential: codexTestAuth("test-access")}}}
	result, err := s.ImportBackup(context.Background(), backup)
	if err != nil || result.Imported != 1 || len(result.Errors) != 0 {
		t.Fatalf("import: %+v %v", result, err)
	}
	items, _ := s.List("codex")
	if len(items) != 1 || items[0].IsGlobalDefault {
		t.Fatal("import changed defaults")
	}
	out, err := s.ExportBackup()
	if err != nil {
		t.Fatal(err)
	}
	var expected, actual any
	raw, _ := json.Marshal(backup)
	_ = json.Unmarshal(raw, &expected)
	raw, _ = json.Marshal(out)
	_ = json.Unmarshal(raw, &actual)
	if !reflect.DeepEqual(expected, actual) {
		t.Fatal("backup round trip lost fields")
	}
	result, err = s.ImportBackup(context.Background(), *out)
	if err != nil || result.Skipped != 1 || result.Imported != 0 {
		t.Fatalf("duplicate import: %+v %v", result, err)
	}
	backup.Accounts = append(backup.Accounts, BackupEntry{Provider: "unknown", Credential: json.RawMessage(`{}`)})
	if _, err = s.ImportBackup(context.Background(), backup); err == nil {
		t.Fatal("unsupported provider accepted")
	}
	items, _ = s.List("")
	if len(items) != 1 {
		t.Fatal("invalid backup changed accounts")
	}
}

func TestBackupAntigravityRoundTrip(t *testing.T) {
	s, _ := agyAccountFixture(t)
	backup := Backup{Format: BackupFormat, Accounts: []BackupEntry{{Provider: "antigravity", DisplayName: "Restored AGY", Credential: accountCredential(false, "backup")}}}
	result, err := s.ImportBackup(context.Background(), backup)
	if err != nil || result.Imported != 1 || len(result.Errors) != 0 {
		t.Fatalf("import: %+v %v", result, err)
	}
	out, err := s.ExportBackup()
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Accounts) != 1 || out.Accounts[0].DisplayName != "Restored AGY" {
		t.Fatal("lost account")
	}
	var expected, actual any
	_ = json.Unmarshal(backup.Accounts[0].Credential, &expected)
	_ = json.Unmarshal(out.Accounts[0].Credential, &actual)
	if !reflect.DeepEqual(expected, actual) {
		t.Fatal("lost credential fields")
	}
	result, err = s.ImportBackup(context.Background(), *out)
	if err != nil || result.Skipped != 1 {
		t.Fatalf("duplicate: %+v %v", result, err)
	}
}
