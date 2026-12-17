package accounts

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/providers"
	"github.com/cianpixel/tako/internal/securestore"
	"github.com/google/uuid"
)

func sameAntigravityAccount(a, b []byte) bool { return providers.SameAntigravityAccount(a, b) }

func (s *Service) saveAntigravitySnapshot(ctx context.Context, raw []byte, selected bool) (*Account, error) {
	if _, err := providers.ParseAntigravityCredential(raw); err != nil {
		return nil, err
	}
	meta := providers.ReadAntigravityIdentityFromBytes(raw)
	existing, err := s.List("antigravity")
	if err != nil {
		return nil, err
	}
	var matched *Account
	for i := range existing {
		saved, err := ReadSavedAntigravityCredential(existing[i].HomePath)
		if err != nil {
			return nil, fmt.Errorf("cannot preserve saved Antigravity account %s: %w", existing[i].DisplayName, err)
		}
		if sameAntigravityAccount(saved, raw) || (meta.Email != "" && strings.EqualFold(existing[i].Email, meta.Email)) {
			matched = &existing[i]
			break
		}
	}
	id := "acc_" + uuid.NewString()[:8]
	home := filepath.Join(s.antigravityHomesDir(), id)
	if matched != nil {
		id, home = matched.ID, matched.HomePath
	}
	if err = SaveAntigravityCredential(home, raw); err != nil {
		return nil, fmt.Errorf("protect Antigravity account snapshot: %w", err)
	}
	label := meta.IdentityLabel
	if matched != nil && meta.Name == "" && matched.IdentityLabel != "" {
		label = matched.IdentityLabel
	}
	name := meta.Email
	if name == "" {
		hash := sha256.Sum256(raw)
		name = fmt.Sprintf("Antigravity %x", hash[:4])
	}
	now := time.Now().UTC().Format(time.RFC3339)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if matched == nil {
		_, err = tx.ExecContext(ctx, `INSERT INTO accounts(id,provider,display_name,home_path,source_type,identity_label,status,status_reason,is_global_default,last_checked_at,created_at,updated_at) VALUES(?,'antigravity',?,?,'managed',?,'ready','Saved Antigravity login',0,?,?,?)`, id, name, config.CleanDisplayPath(home), label, now, now, now)
	} else {
		_, err = tx.ExecContext(ctx, `UPDATE accounts SET identity_label=?,status='ready',status_reason='Saved Antigravity login',last_checked_at=?,updated_at=? WHERE id=?`, label, now, now, id)
	}
	if err != nil {
		return nil, err
	}
	if selected {
		if _, err = tx.ExecContext(ctx, `UPDATE accounts SET is_global_default=0 WHERE provider='antigravity'`); err != nil {
			return nil, err
		}
		if _, err = tx.ExecContext(ctx, `UPDATE accounts SET is_global_default=1 WHERE id=?`, id); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return s.Get(id)
}

func (s *Service) SyncActiveAntigravityAccount(ctx context.Context) (*Account, error) {
	providers.AntigravityKeyringMu.Lock()
	defer providers.AntigravityKeyringMu.Unlock()
	return s.syncActiveAntigravityLocked(ctx)
}

func (s *Service) syncActiveAntigravityLocked(ctx context.Context) (*Account, error) {
	raw, _, err := providers.ReadActiveAntigravityToken()
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return s.saveAntigravitySnapshot(ctx, raw, true)
}

func (s *Service) selectAntigravityAccount(ctx context.Context, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `UPDATE accounts SET is_global_default=0 WHERE provider='antigravity'`); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE accounts SET is_global_default=1,updated_at=? WHERE id=?`, time.Now().UTC().Format(time.RFC3339), id); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Service) SwitchAntigravityAccount(ctx context.Context, id string) (*Account, error) {
	providers.WaitAntigravityLaunchCooldown(ctx)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	providers.AntigravityKeyringMu.Lock()
	defer providers.AntigravityKeyringMu.Unlock()
	target, err := s.Get(id)
	if err != nil {
		return nil, err
	}
	if target.Provider != "antigravity" {
		return nil, errors.New("account is not an Antigravity account")
	}
	raw, err := ReadSavedAntigravityCredential(target.HomePath)
	if err != nil {
		return nil, err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	store := providers.NewAntigravityCredentialStore(home)
	before, err := store.Read()
	if err != nil {
		return nil, err
	}
	if len(before.Raw) > 0 {
		if _, err = s.saveAntigravitySnapshot(ctx, before.Raw, false); err != nil {
			return nil, err
		}
	}
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	if err = store.CompareAndSwap(raw, before); err != nil {
		return nil, err
	}
	verified, err := store.Read()
	if err != nil {
		return nil, err
	}
	if !sameAntigravityAccount(raw, verified.Raw) {
		return nil, errors.New("Antigravity account switch could not be verified")
	}
	if err = s.selectAntigravityAccount(ctx, id); err != nil {
		return nil, err
	}
	return s.Get(id)
}

type AntigravityLoginAttempt struct {
	Home   string
	Env    []string
	before providers.AntigravityLogin
	host   *providers.AntigravityCredentialStore
}

func (s *Service) BeginAntigravityLogin(ctx context.Context) (*AntigravityLoginAttempt, error) {
	providers.AntigravityKeyringMu.Lock()
	defer providers.AntigravityKeyringMu.Unlock()
	s.mu.Lock()
	if s.agyLoginPending {
		s.mu.Unlock()
		return nil, errors.New("an Antigravity sign-in is already running")
	}
	s.agyLoginPending = true
	s.mu.Unlock()
	success := false
	defer func() {
		if !success {
			s.mu.Lock()
			s.agyLoginPending = false
			s.mu.Unlock()
		}
	}()
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	host := providers.NewAntigravityCredentialStore(home)
	before, err := host.Read()
	if err != nil {
		return nil, err
	}
	if len(before.Raw) > 0 {
		if _, err = s.saveAntigravitySnapshot(ctx, before.Raw, false); err != nil {
			return nil, err
		}
	}
	if _, err = securestore.Seal([]byte("tako-antigravity-sign-in-check")); err != nil {
		return nil, err
	}
	if err = securestore.PrivateDir(s.antigravityHomesDir()); err != nil {
		return nil, err
	}
	loginHome, err := os.MkdirTemp(s.antigravityHomesDir(), ".login-")
	if err != nil {
		return nil, err
	}
	if err = securestore.PrivateDir(loginHome); err != nil {
		os.RemoveAll(loginHome)
		return nil, err
	}
	env := []string{}
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		if strings.EqualFold(key, "HOME") || strings.EqualFold(key, "USERPROFILE") || strings.EqualFold(key, "AGY_CLI_FORCE_FILE_TOKEN_STORAGE") || strings.EqualFold(key, "AGY_CLI_TOKEN_SEEDED") || strings.EqualFold(key, "AGY_CLI_DISABLE_AUTO_UPDATE") {
			continue
		}
		env = append(env, entry)
	}
	env = append(env, "HOME="+loginHome, "USERPROFILE="+loginHome, "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true", "AGY_CLI_DISABLE_AUTO_UPDATE=true")
	success = true
	return &AntigravityLoginAttempt{Home: loginHome, Env: env, before: before, host: host}, nil
}

func (s *Service) CompleteAntigravityLogin(ctx context.Context, attempt *AntigravityLoginAttempt) (*Account, error) {
	providers.WaitAntigravityLaunchCooldown(ctx)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	providers.AntigravityKeyringMu.Lock()
	defer providers.AntigravityKeyringMu.Unlock()
	store := providers.NewAntigravityCredentialStore(attempt.Home)
	store.FileOnly = true
	login, err := store.Read()
	if err != nil {
		return nil, err
	}
	if len(login.Raw) == 0 {
		return nil, nil
	}
	acc, err := s.saveAntigravitySnapshot(ctx, login.Raw, false)
	if err != nil {
		return nil, err
	}
	expected := attempt.before
	current, err := attempt.host.Read()
	if err != nil {
		return acc, err
	}
	if current.Fingerprint() != expected.Fingerprint() && sameAntigravityAccount(current.Raw, expected.Raw) {
		if _, err = s.saveAntigravitySnapshot(ctx, current.Raw, false); err != nil {
			return acc, err
		}
		expected = current
	}
	if err = attempt.host.CompareAndSwap(login.Raw, expected); err != nil {
		return acc, err
	}
	if err = s.selectAntigravityAccount(ctx, acc.ID); err != nil {
		return acc, err
	}
	return s.Get(acc.ID)
}

func (s *Service) EndAntigravityLogin(attempt *AntigravityLoginAttempt) {
	// The path is created by BeginAntigravityLogin and never supplied by the client.
	if attempt != nil && filepath.Dir(filepath.Clean(attempt.Home)) == filepath.Clean(s.antigravityHomesDir()) && strings.HasPrefix(filepath.Base(attempt.Home), ".login-") {
		_ = os.RemoveAll(attempt.Home)
	}
	s.mu.Lock()
	s.agyLoginPending = false
	s.mu.Unlock()
}

// Refreshes known grants without saving an unsaved login or changing the chosen account.
func (s *Service) refreshAntigravityLogin(ctx context.Context, raw []byte) error {
	list, err := s.List("antigravity")
	if err != nil {
		return err
	}
	for _, a := range list {
		saved, err := ReadSavedAntigravityCredential(a.HomePath)
		if err != nil {
			return err
		}
		if sameAntigravityAccount(raw, saved) {
			return SaveAntigravityCredential(a.HomePath, raw)
		}
	}
	return ctx.Err()
}

func (s *Service) WatchAntigravityLogins(ctx context.Context, changed func()) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	last := ""
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		providers.AntigravityKeyringMu.Lock()
		raw, _, err := providers.ReadActiveAntigravityToken()
		fingerprint := "unavailable"
		if err == nil {
			sum := sha256.Sum256(raw)
			fingerprint = fmt.Sprintf("%x", sum[:])
		}
		if fingerprint != last {
			if err == nil {
				_ = s.refreshAntigravityLogin(ctx, raw)
			}
			last = fingerprint
			changed()
		}
		providers.AntigravityKeyringMu.Unlock()
	}
}

// Old releases wrote a plaintext crash-recovery token. Preserve it as an encrypted account,
// without restoring it over a login the user may have changed since that crash.
func (s *Service) MigrateAntigravityAccounts(ctx context.Context) error {
	providers.AntigravityKeyringMu.Lock()
	defer providers.AntigravityKeyringMu.Unlock()
	list, err := s.List("antigravity")
	if err != nil {
		return err
	}
	for _, a := range list {
		if _, err = ReadSavedAntigravityCredential(a.HomePath); err != nil {
			return err
		}
	}
	recovery := filepath.Join(s.antigravityHomesDir(), ".keyring-restore.tmp")
	info, err := os.Lstat(recovery)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() > 64*1024 {
		return errors.New("invalid legacy Antigravity recovery snapshot")
	}
	raw, err := os.ReadFile(recovery)
	if err != nil {
		return err
	}
	if _, err = s.saveAntigravitySnapshot(ctx, raw, false); err != nil {
		return err
	}
	return os.Remove(recovery)
}
