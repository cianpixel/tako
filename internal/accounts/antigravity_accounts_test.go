package accounts

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/cianpixel/tako/internal/providers"
	"github.com/cianpixel/tako/internal/storage"
)

func accountCredential(unified bool, grant string) []byte {
	flag := "false"
	if unified {
		flag = "true"
	}
	return []byte(`{"token":{"access_token":"access-` + grant + `","refresh_token":"` + grant + `"},"auth_method":"consumer","unified":` + flag + `,"id_token_email":"` + grant + `@example.com","project_id":"preserve"}`)
}

func agyAccountFixture(t *testing.T) (*Service, *providers.AntigravityCredentialStore) {
	t.Helper()
	if runtime.GOOS != "windows" {
		t.Skip("DPAPI integration on Windows; no host keyring in unit tests")
	}
	root := t.TempDir()
	home := filepath.Join(root, "host")
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "true")
	t.Setenv("AGY_UNIFIED_LOGIN", "")
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return NewService(db.SQL, filepath.Join(root, "homes", "codex")), providers.NewAntigravityCredentialStore(home)
}

func publishFixture(t *testing.T, store *providers.AntigravityCredentialStore, raw []byte) {
	t.Helper()
	before, err := store.Read()
	if err != nil {
		t.Fatal(err)
	}
	if err = store.CompareAndSwap(raw, before); err != nil {
		t.Fatal(err)
	}
}

func TestAntigravityEncryptedMigrationAndCorruption(t *testing.T) {
	s, _ := agyAccountFixture(t)
	home := filepath.Join(s.antigravityHomesDir(), "legacy")
	raw := accountCredential(false, "old")
	if err := providers.AtomicAntigravityFile(filepath.Join(home, "jetski-standalone-oauth-token"), raw); err != nil {
		t.Fatal(err)
	}
	got, err := ReadSavedAntigravityCredential(home)
	if err != nil || !bytes.Equal(got, raw) {
		t.Fatal("migration lost credential")
	}
	sealed, err := os.ReadFile(filepath.Join(home, antigravityVaultName))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(sealed, []byte("access-old")) {
		t.Fatal("plaintext credential stored")
	}
	if _, err = os.Stat(filepath.Join(home, "jetski-standalone-oauth-token")); !os.IsNotExist(err) {
		t.Fatal("plaintext remained after migration")
	}
	sealed[len(sealed)-1] ^= 0xff
	if err = os.WriteFile(filepath.Join(home, antigravityVaultName), sealed, 0600); err != nil {
		t.Fatal(err)
	}
	if err = providers.AtomicAntigravityFile(filepath.Join(home, "jetski-standalone-oauth-token"), raw); err != nil {
		t.Fatal(err)
	}
	if _, err = ReadSavedAntigravityCredential(home); err == nil {
		t.Fatal("corrupt encrypted vault silently fell back to plaintext")
	}
}

func TestAntigravityAccountSwitchRoundTrip(t *testing.T) {
	s, host := agyAccountFixture(t)
	ctx := context.Background()
	old, newer := accountCredential(false, "old"), accountCredential(true, "new")
	publishFixture(t, host, old)
	a, err := s.SyncActiveAntigravityAccount(ctx)
	if err != nil {
		t.Fatal(err)
	}
	publishFixture(t, host, newer)
	b, err := s.SyncActiveAntigravityAccount(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, acc := range []*Account{a, b, a} {
		got, err := s.SwitchAntigravityAccount(ctx, acc.ID)
		if err != nil {
			t.Fatal(err)
		}
		if !got.IsActive || !got.IsGlobalDefault {
			t.Fatal("selection was not verified")
		}
		raw, err := ReadSavedAntigravityCredential(acc.HomePath)
		if err != nil {
			t.Fatal(err)
		}
		active, _ := host.Read()
		if !bytes.Equal(raw, active.Raw) {
			t.Fatal("native credential differs from saved snapshot")
		}
	}
}

func TestAntigravityCancelledLoginPreservesHost(t *testing.T) {
	s, host := agyAccountFixture(t)
	old := accountCredential(false, "old")
	publishFixture(t, host, old)
	attempt, err := s.BeginAntigravityLogin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	active, _ := host.Read()
	if !bytes.Equal(active.Raw, old) {
		t.Fatal("begin sign-in cleared host login")
	}
	if _, err = s.BeginAntigravityLogin(context.Background()); err == nil {
		t.Fatal("two sign-ins ran concurrently")
	}
	s.EndAntigravityLogin(attempt)
	if _, err = os.Stat(attempt.Home); !os.IsNotExist(err) {
		t.Fatal("cancelled login left credentials behind")
	}
	active, _ = host.Read()
	if !bytes.Equal(active.Raw, old) {
		t.Fatal("cancellation changed host login")
	}
}

func TestAntigravityLoginSavesNewAccountWithoutOverwritingExternalLogin(t *testing.T) {
	s, host := agyAccountFixture(t)
	ctx := context.Background()
	publishFixture(t, host, accountCredential(false, "old"))
	attempt, err := s.BeginAntigravityLogin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer s.EndAntigravityLogin(attempt)
	isolated := providers.NewAntigravityCredentialStore(attempt.Home)
	isolated.FileOnly = true
	publishFixture(t, isolated, accountCredential(true, "new"))
	external := accountCredential(false, "external")
	publishFixture(t, host, external)
	acc, err := s.CompleteAntigravityLogin(ctx, attempt)
	if acc == nil || !errors.Is(err, providers.ErrAntigravityCredentialConflict) {
		t.Fatalf("new account not preserved on conflict: %v", err)
	}
	active, _ := host.Read()
	if !bytes.Equal(active.Raw, external) {
		t.Fatal("sign-in overwrote external login")
	}
	if acc.IsGlobalDefault || acc.IsActive {
		t.Fatal("unpublished login marked selected/active")
	}
}

func TestAntigravityBackupFailureRefusesLogin(t *testing.T) {
	s, host := agyAccountFixture(t)
	raw := accountCredential(false, "old")
	publishFixture(t, host, raw)
	acc, err := s.SyncActiveAntigravityAccount(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(acc.HomePath, antigravityVaultName), []byte("corrupt"), 0600); err != nil {
		t.Fatal(err)
	}
	if attempt, err := s.BeginAntigravityLogin(context.Background()); err == nil || attempt != nil {
		t.Fatal("login proceeded after backup failure")
	}
	active, _ := host.Read()
	if !bytes.Equal(active.Raw, raw) {
		t.Fatal("backup failure destroyed native login")
	}
}

func TestAntigravityLoginPublishesOnlyAfterCredentialIsSaved(t *testing.T) {
	s, host := agyAccountFixture(t)
	ctx := context.Background()
	publishFixture(t, host, accountCredential(false, "old"))
	attempt, err := s.BeginAntigravityLogin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer s.EndAntigravityLogin(attempt)
	isolated := providers.NewAntigravityCredentialStore(attempt.Home)
	isolated.FileOnly = true
	raw := accountCredential(true, "new")
	publishFixture(t, isolated, raw)
	acc, err := s.CompleteAntigravityLogin(ctx, attempt)
	if err != nil {
		t.Fatal(err)
	}
	if acc == nil || !acc.IsActive || !acc.IsGlobalDefault {
		t.Fatal("completed login not verified")
	}
	saved, err := ReadSavedAntigravityCredential(acc.HomePath)
	if err != nil || !bytes.Equal(saved, raw) {
		t.Fatal("published unsaved credential")
	}
	active, _ := host.Read()
	if !bytes.Equal(active.Raw, raw) {
		t.Fatal("login was saved without publishing its session flag")
	}
}

func TestAntigravityRemoveRequiresSwitchAndPreservesNativeLogin(t *testing.T) {
	s, host := agyAccountFixture(t)
	ctx := context.Background()
	raw := accountCredential(false, "old")
	publishFixture(t, host, raw)
	acc, err := s.SyncActiveAntigravityAccount(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Delete(acc.ID); err == nil {
		t.Fatal("removed active account")
	}
	active, _ := host.Read()
	if !bytes.Equal(active.Raw, raw) {
		t.Fatal("removing saved account signed out agy")
	}
	other := accountCredential(false, "other")
	publishFixture(t, host, other)
	if err = s.Delete(acc.ID); err != nil {
		t.Fatal(err)
	}
	if err = s.refreshAntigravityLogin(ctx, raw); err != nil {
		t.Fatal(err)
	}
	list, err := s.List("antigravity")
	if err != nil || len(list) != 0 {
		t.Fatal("background reconciliation reimported removed account")
	}
	if _, err = os.Stat(acc.HomePath); !os.IsNotExist(err) {
		t.Fatal("removed account left saved credentials behind")
	}
}
