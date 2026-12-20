package accounts

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/providers"
	"github.com/google/uuid"
)

type Account struct {
	ID              string `json:"id"`
	Provider        string `json:"provider"`
	DisplayName     string `json:"display_name"`
	HomePath        string `json:"home_path,omitempty"`
	SourceType      string `json:"source_type"` // managed | imported
	IdentityLabel   string `json:"identity_label,omitempty"`
	Email           string `json:"email,omitempty"`
	PlanLabel       string `json:"plan_label,omitempty"`
	WorkspaceLabel  string `json:"workspace_label,omitempty"`
	Status          string `json:"status"` // ready | expired | unavailable | active | unknown
	StatusReason    string `json:"status_reason,omitempty"`
	IsGlobalDefault bool   `json:"is_global_default"`
	IsActive        bool   `json:"is_active"`
	LastCheckedAt   string `json:"last_checked_at,omitempty"`
	CreatedAt       string `json:"created_at"`
	UpdatedAt       string `json:"updated_at"`
}

type Service struct {
	db                     *sql.DB
	codexHomesDir          string
	sharedCodexSessionsDir string
	sharedCodexSqliteDir   string
	historySharingDisabled bool
	mu                     sync.RWMutex
	codexLoginMu           sync.Mutex
	codexConfigMu          sync.Mutex
	sharedHistoryMu        sync.Mutex
	historyIndexMu         sync.Mutex
	codexHookCmd           string
	agyLoginPending        bool
}

func NewService(db *sql.DB, codexHomesDir string) *Service {
	return &Service{db: db, codexHomesDir: codexHomesDir}
}

// SetCodexHookCommand configures the Codex hook command to install automatically
// whenever a new Codex account is created or imported. Passing an empty string
// disables automatic hook installation for new accounts.
func (s *Service) SetCodexHookCommand(cmd string) {
	s.mu.Lock()
	s.codexHookCmd = strings.TrimSpace(cmd)
	s.mu.Unlock()
}

func (s *Service) CodexHookCommand() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.codexHookCmd
}

func (s *Service) ensureCodexHooksForHome(homePath string) {
	s.mu.RLock()
	cmd := s.codexHookCmd
	s.mu.RUnlock()
	if cmd == "" || strings.TrimSpace(homePath) == "" {
		return
	}
	if err := installAndTrustCodexHooks(homePath, cmd); err != nil {
		// Hook installation still works if Codex cannot grant trust; it shows its review prompt.
		log.Printf("[codex-hooks] could not install/trust hooks in %s: %v", homePath, err)
	}
}

// EnsureDefaultCodexHome auto-registers ~/.codex if it exists and is not yet imported.
func (s *Service) EnsureDefaultCodexHome(ctx context.Context) error {
	return s.ensureDefaultCodexHome(ctx, true)
}

// RegisterDefaultCodexHome makes the account available before the API starts,
// without running login status on the critical startup path.
func (s *Service) RegisterDefaultCodexHome(ctx context.Context) error {
	return s.ensureDefaultCodexHome(ctx, false)
}

func (s *Service) ensureDefaultCodexHome(ctx context.Context, checkLogin bool) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	defaultCodex := filepath.Join(home, ".codex")
	if info, err := os.Stat(defaultCodex); err != nil || !info.IsDir() {
		return nil
	}
	_, err = s.findCodexHome(defaultCodex)
	if err == nil {
		return nil
	}
	if err != sql.ErrNoRows {
		return err
	}
	acc, err := s.importCodexHome(ctx, "Codex Default", defaultCodex, checkLogin)
	if err != nil {
		return err
	}
	// Make it global default if no global default exists yet
	var cnt int
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM accounts WHERE provider='codex' AND is_global_default=1`).Scan(&cnt)
	if cnt == 0 {
		_, _ = s.db.Exec(`UPDATE accounts SET is_global_default=1 WHERE id=?`, acc.ID)
	}
	return nil
}

// home_path keeps the user's display path. Compare canonical identities too:
// SQLite lower() cannot equate Windows short names, long names or symlink aliases.
func (s *Service) findCodexHome(homePath string) (string, error) {
	canon := config.CanonicalizePath(homePath)
	var id string
	err := s.db.QueryRow(`SELECT id FROM accounts WHERE provider='codex' AND home_path IN (?, ?)`, config.CleanDisplayPath(homePath), canon).Scan(&id)
	if err != sql.ErrNoRows {
		return id, err
	}
	rows, err := s.db.Query(`SELECT id, home_path FROM accounts WHERE provider='codex'`)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	for rows.Next() {
		var storedPath string
		if err := rows.Scan(&id, &storedPath); err != nil {
			return "", err
		}
		if config.CanonicalizePath(storedPath) == canon {
			return id, nil
		}
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	return "", sql.ErrNoRows
}

func (s *Service) List(provider string) ([]Account, error) {
	query := `SELECT id, provider, display_name, COALESCE(home_path,''), source_type, COALESCE(identity_label,''), status, COALESCE(status_reason,''), is_global_default, COALESCE(last_checked_at,''), created_at, updated_at FROM accounts`
	var args []any
	if provider != "" {
		query += ` WHERE provider = ?`
		args = append(args, provider)
	}
	query += ` ORDER BY is_global_default DESC, created_at ASC`

	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []Account{}
	for rows.Next() {
		var a Account
		var isDef int
		if err := rows.Scan(&a.ID, &a.Provider, &a.DisplayName, &a.HomePath, &a.SourceType, &a.IdentityLabel, &a.Status, &a.StatusReason, &isDef, &a.LastCheckedAt, &a.CreatedAt, &a.UpdatedAt); err != nil {
			return nil, err
		}
		a.IsGlobalDefault = isDef == 1
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	_ = rows.Close()
	for i := range out {
		s.enrichCodexIdentity(&out[i])
	}
	return out, nil
}

func (s *Service) Get(id string) (*Account, error) {
	var a Account
	var isDef int
	err := s.db.QueryRow(`SELECT id, provider, display_name, COALESCE(home_path,''), source_type, COALESCE(identity_label,''), status, COALESCE(status_reason,''), is_global_default, COALESCE(last_checked_at,''), created_at, updated_at FROM accounts WHERE id=?`, id).
		Scan(&a.ID, &a.Provider, &a.DisplayName, &a.HomePath, &a.SourceType, &a.IdentityLabel, &a.Status, &a.StatusReason, &isDef, &a.LastCheckedAt, &a.CreatedAt, &a.UpdatedAt)
	if err != nil {
		return nil, err
	}
	a.IsGlobalDefault = isDef == 1
	s.enrichCodexIdentity(&a)
	return &a, nil
}

var hexFolderNameRe = regexp.MustCompile(`^[0-9a-fA-F]{12,64}$`)

func isRawHexFolderName(s string) bool {
	return hexFolderNameRe.MatchString(strings.TrimSpace(s))
}

func (s *Service) antigravityHomesDir() string {
	return filepath.Join(filepath.Dir(s.codexHomesDir), "antigravity")
}

func (s *Service) enrichCodexIdentity(a *Account) {
	if a == nil || a.HomePath == "" {
		return
	}
	if a.Provider == "antigravity" {
		raw, tokenErr := ReadSavedAntigravityCredential(a.HomePath)
		meta := providers.ReadAntigravityIdentityFromBytes(raw)
		if tokenErr != nil {
			a.Status = "unavailable"
			a.StatusReason = "Saved credentials could not be opened: " + tokenErr.Error()
		}
		active, _, activeErr := providers.ReadActiveAntigravityToken()
		a.IsActive = activeErr == nil && sameAntigravityAccount(raw, active)
		a.Email = meta.Email
		a.WorkspaceLabel = meta.Name
		a.PlanLabel = providers.ReadAntigravityPlan(a.HomePath, meta.Email).Label
		if meta.IdentityLabel != "" && a.IdentityLabel != meta.IdentityLabel {
			a.IdentityLabel = meta.IdentityLabel
			_, _ = s.db.Exec(`UPDATE accounts SET identity_label=? WHERE id=?`, meta.IdentityLabel, a.ID)
		}
		if meta.Email != "" && (isRawHexFolderName(a.DisplayName) || a.DisplayName == "Antigravity") {
			a.DisplayName = meta.Email
			_, _ = s.db.Exec(`UPDATE accounts SET display_name=? WHERE id=?`, meta.Email, a.ID)
		}
		if a.DisplayName == "" {
			a.DisplayName = meta.Email
			if a.DisplayName == "" {
				a.DisplayName = "Antigravity"
			}
		}
		return
	}
	if a.Provider != "codex" {
		return
	}
	meta := providers.ReadCodexIdentity(a.HomePath)
	a.Email = meta.Email
	a.PlanLabel = meta.PlanLabel
	a.WorkspaceLabel = meta.WorkspaceLabel
	if meta.IdentityLabel != "" && a.IdentityLabel != meta.IdentityLabel {
		a.IdentityLabel = meta.IdentityLabel
		_, _ = s.db.Exec(`UPDATE accounts SET identity_label=? WHERE id=?`, meta.IdentityLabel, a.ID)
	}
	// If auth.json on disk already has valid OAuth/API credentials, auto-upgrade stale non-ready status
	// so Resume Session / account pickers never falsely report "Sign-in required".
	if meta.HasAuthCredentials && a.Status != "ready" {
		now := time.Now().UTC().Format(time.RFC3339)
		a.Status = "ready"
		a.StatusReason = "Signed in (credentials detected in auth.json)"
		a.LastCheckedAt = now
		_, _ = s.db.Exec(`UPDATE accounts SET status='ready', status_reason=?, last_checked_at=?, updated_at=? WHERE id=?`,
			a.StatusReason, now, now, a.ID)
	}
	// If display_name is just a raw hex hash folder name (e.g. "3c5950cf099504fe" from Tako codex-homes)
	// or "Codex Default", upgrade display_name to the real account email so it shows clearly everywhere!
	if meta.Email != "" && (isRawHexFolderName(a.DisplayName) || a.DisplayName == "Codex Default") {
		a.DisplayName = meta.Email
		_, _ = s.db.Exec(`UPDATE accounts SET display_name=? WHERE id=?`, meta.Email, a.ID)
	}
	if a.DisplayName == "" {
		a.DisplayName = meta.Email
		if a.DisplayName == "" {
			a.DisplayName = filepath.Base(a.HomePath)
		}
	}
}

func (s *Service) GetGlobalDefault(provider string) (*Account, error) {
	var id string
	err := s.db.QueryRow(`SELECT id FROM accounts WHERE provider=? ORDER BY is_global_default DESC, created_at ASC LIMIT 1`, provider).Scan(&id)
	if err != nil {
		return nil, err
	}
	return s.Get(id)
}

func (s *Service) CreateManagedCodexAccount(ctx context.Context, displayName string) (*Account, error) {
	displayName = strings.TrimSpace(displayName)
	id := "acc_" + uuid.NewString()[:8]
	homePath := filepath.Join(s.codexHomesDir, id)
	if err := os.MkdirAll(homePath, 0o700); err != nil {
		return nil, fmt.Errorf("create managed CODEX_HOME: %w", err)
	}
	if err := s.ensureSharedSessionsForHome(homePath); err != nil {
		log.Printf("[codex-history] sharing deferred: %v", err)
	}
	s.ensureCodexHooksForHome(homePath)
	now := time.Now().UTC().Format(time.RFC3339)
	status, reason := providers.CheckCodexLoginStatus(ctx, homePath)

	_, err := s.db.Exec(`INSERT INTO accounts(id, provider, display_name, home_path, source_type, status, status_reason, is_global_default, last_checked_at, created_at, updated_at)
		VALUES (?, 'codex', ?, ?, 'managed', ?, ?, 0, ?, ?, ?)`,
		id, displayName, config.CleanDisplayPath(homePath), status, reason, now, now, now)
	if err != nil {
		return nil, err
	}
	return s.Get(id)
}

func (s *Service) ImportCodexHome(ctx context.Context, displayName, homePath string) (*Account, error) {
	return s.importCodexHome(ctx, displayName, homePath, true)
}

// ImportCodexCredentials copies a login into an independent managed home.
func (s *Service) ImportCodexCredentials(ctx context.Context, displayName, sourceHome string) (*Account, error) {
	return s.importCodexCredentials(ctx, displayName, sourceHome, true)
}

func (s *Service) importCodexCredentials(ctx context.Context, displayName, sourceHome string, selectDefault bool) (*Account, error) {
	source := config.CleanDisplayPath(sourceHome)
	configSource := source
	if userHome, homeErr := os.UserHomeDir(); homeErr == nil {
		canonical := filepath.Join(userHome, ".codex")
		if err := validateCodexOAuthConfig(canonical); err != nil {
			return nil, err
		}
		if _, err := os.Stat(filepath.Join(canonical, "config.toml")); err == nil {
			configSource = canonical
		} else if !os.IsNotExist(err) {
			return nil, err
		}
	}
	if err := validateCodexOAuthConfig(configSource); err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(filepath.Join(source, "auth.json"))
	if err != nil {
		return nil, fmt.Errorf("read Codex credentials: %w", err)
	}
	id := "acc_" + uuid.NewString()[:8]
	home := filepath.Join(s.codexHomesDir, id)
	if err = os.MkdirAll(s.codexHomesDir, 0o700); err != nil {
		return nil, err
	}
	if err = os.Mkdir(home, 0o700); err != nil {
		return nil, err
	}
	committed := false
	defer func() {
		if !committed {
			_ = os.RemoveAll(home)
		}
	}()
	if err = writeFileAtomic(filepath.Join(home, "auth.json"), raw, 0o600); err != nil {
		return nil, err
	}
	if err = writeCodexFileStoreConfig(configSource, home); err != nil {
		return nil, fmt.Errorf("copy Codex configuration: %w", err)
	}
	meta := providers.ReadCodexIdentity(home)
	if !meta.HasAuthCredentials {
		return nil, fmt.Errorf("no valid Codex credentials found in source home")
	}
	if meta.Email == "" {
		return nil, fmt.Errorf("Codex credentials do not contain an account email")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if selectDefault {
		if _, err = tx.ExecContext(ctx, `UPDATE accounts SET is_global_default=0 WHERE provider='codex'`); err != nil {
			return nil, err
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO accounts(id, provider, display_name, home_path, source_type, identity_label, status, status_reason, is_global_default, last_checked_at, created_at, updated_at)
		VALUES (?, 'codex', ?, ?, 'managed', ?, 'ready', 'Imported Codex login', ?, ?, ?, ?)`,
		id, strings.TrimSpace(displayName), config.CleanDisplayPath(home), meta.IdentityLabel, selectDefault, now, now, now)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	committed = true
	if err := s.ensureSharedSessionsForHome(home); err != nil {
		log.Printf("[codex-history] sharing deferred: %v", err)
	}
	s.ensureCodexHooksForHome(home)
	if err := s.SyncCodexConfig(home); err != nil {
		log.Printf("[codex-config] cannot initialize synchronization: %v", err)
	}
	return s.Get(id)
}

func (s *Service) importCodexHome(ctx context.Context, displayName, homePath string, checkLogin bool) (*Account, error) {
	displayName = strings.TrimSpace(displayName)
	cleanPath := config.CleanDisplayPath(homePath)
	info, err := os.Stat(cleanPath)
	if err != nil || !info.IsDir() {
		return nil, fmt.Errorf("CODEX_HOME directory not found: %s", cleanPath)
	}

	// Check duplicates by canonical path
	if existingID, err := s.findCodexHome(cleanPath); err == nil {
		return nil, fmt.Errorf("CODEX_HOME already registered (account %s)", existingID)
	} else if err != sql.ErrNoRows {
		return nil, err
	}

	id := "acc_" + uuid.NewString()[:8]
	now := time.Now().UTC().Format(time.RFC3339)
	status, reason := "unknown", "Login status is being checked in the background"
	if checkLogin {
		status, reason = providers.CheckCodexLoginStatus(ctx, cleanPath)
	}
	meta := providers.ReadCodexIdentity(cleanPath)
	if isRawHexFolderName(displayName) && meta.Email != "" {
		displayName = meta.Email
	}

	_, err = s.db.Exec(`INSERT INTO accounts(id, provider, display_name, home_path, source_type, identity_label, status, status_reason, is_global_default, last_checked_at, created_at, updated_at)
		VALUES (?, 'codex', ?, ?, 'imported', ?, ?, ?, 0, ?, ?, ?)`,
		id, displayName, cleanPath, meta.IdentityLabel, status, reason, now, now, now)
	if err != nil {
		return nil, err
	}
	if err := s.ensureSharedSessionsForHome(cleanPath); err != nil {
		log.Printf("[codex-history] sharing deferred: %v", err)
	}
	s.ensureCodexHooksForHome(cleanPath)
	return s.Get(id)
}

func (s *Service) Update(id string, displayName *string, isGlobalDefault *bool) (*Account, error) {
	acc, err := s.Get(id)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if displayName != nil {
		_, err = s.db.Exec(`UPDATE accounts SET display_name=?, updated_at=? WHERE id=?`, strings.TrimSpace(*displayName), now, id)
		if err != nil {
			return nil, err
		}
	}
	if isGlobalDefault != nil && *isGlobalDefault {
		tx, err := s.db.Begin()
		if err != nil {
			return nil, err
		}
		defer func() { _ = tx.Rollback() }()
		if _, err := tx.Exec(`UPDATE accounts SET is_global_default=0 WHERE provider=?`, acc.Provider); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(`UPDATE accounts SET is_global_default=1, updated_at=? WHERE id=?`, now, id); err != nil {
			return nil, err
		}
		if err := tx.Commit(); err != nil {
			return nil, err
		}
	}
	return s.Get(id)
}

func (s *Service) CheckStatus(ctx context.Context, id string) (*Account, error) {
	acc, err := s.Get(id)
	if err != nil {
		return nil, err
	}
	if acc.Provider != "codex" {
		return acc, nil
	}
	// Proactively refresh expired OAuth access tokens before checking login status.
	_, _, _ = providers.RefreshCodexOAuthToken(ctx, nil, acc.HomePath, "", false)
	status, reason := providers.CheckCodexLoginStatus(ctx, acc.HomePath)
	meta := providers.ReadCodexIdentity(acc.HomePath)
	now := time.Now().UTC().Format(time.RFC3339)
	_, err = s.db.Exec(`UPDATE accounts SET identity_label=?, status=?, status_reason=?, last_checked_at=?, updated_at=? WHERE id=?`,
		meta.IdentityLabel, status, reason, now, now, id)
	if err != nil {
		return nil, err
	}
	return s.Get(id)
}

// Delete removes saved credentials from managed homes, retaining Codex history.
func (s *Service) Delete(id string) error {
	s.codexLoginMu.Lock()
	defer s.codexLoginMu.Unlock()
	acc, err := s.Get(id)
	if err != nil {
		return err
	}
	staged := ""
	var codexStaged *stagedCodexRemoval
	if acc.Provider == "codex" && acc.SourceType == "managed" {
		root, rootErr := filepath.Abs(s.codexHomesDir)
		home, homeErr := filepath.Abs(acc.HomePath)
		info, statErr := os.Lstat(home)
		if rootErr != nil || homeErr != nil || !strings.EqualFold(filepath.Dir(home), root) || filepath.Base(home) != acc.ID || (statErr == nil && (!info.IsDir() || info.Mode()&os.ModeSymlink != 0 || isReparsePoint(home))) {
			return fmt.Errorf("refusing to remove credentials outside managed Codex homes")
		}
		if statErr != nil && !os.IsNotExist(statErr) {
			return statErr
		}
		codexStaged, err = stageCodexRemoval(home)
		if err != nil {
			return err
		}
	}
	if acc.Provider == "antigravity" {
		providers.AntigravityKeyringMu.Lock()
		defer providers.AntigravityKeyringMu.Unlock()
		saved, readErr := ReadSavedAntigravityCredential(acc.HomePath)
		if readErr != nil {
			return fmt.Errorf("read saved Antigravity account: %w", readErr)
		}
		active, _, readErr := providers.ReadActiveAntigravityToken()
		if readErr != nil && !os.IsNotExist(readErr) {
			return fmt.Errorf("read active Antigravity login: %w", readErr)
		}
		if len(active) > 0 && sameAntigravityAccount(saved, active) {
			return fmt.Errorf("switch Antigravity to another account before removing the active account")
		}
		root, rootErr := filepath.Abs(s.antigravityHomesDir())
		home, homeErr := filepath.Abs(acc.HomePath)
		if rootErr != nil || homeErr != nil || !strings.EqualFold(filepath.Dir(home), root) {
			return fmt.Errorf("refusing to remove Antigravity credentials outside managed homes")
		}
		staged = filepath.Join(root, ".removed-"+uuid.NewString())
		if err = os.Rename(home, staged); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	res, err := s.db.Exec(`DELETE FROM accounts WHERE id=?`, id)
	if err != nil {
		if restoreErr := codexStaged.restore(); restoreErr != nil {
			return fmt.Errorf("remove account: %v; restore managed files: %w", err, restoreErr)
		}
		if staged != "" {
			_ = os.Rename(staged, acc.HomePath)
		}
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		if restoreErr := codexStaged.restore(); restoreErr != nil {
			return fmt.Errorf("account not found; restore managed files: %w", restoreErr)
		}
		if staged != "" {
			_ = os.Rename(staged, acc.HomePath)
		}
		return sql.ErrNoRows
	}
	if staged != "" {
		return os.RemoveAll(staged)
	}
	return codexStaged.remove()
}

func writeFileAtomic(destPath string, data []byte, perm os.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(destPath), ".tako-tmp-*")
	if err != nil {
		return err
	}
	tmpPath := f.Name()
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	_ = os.Chmod(tmpPath, perm)
	if err := os.Rename(tmpPath, destPath); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}
