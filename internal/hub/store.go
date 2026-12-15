package hub

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	_ "modernc.org/sqlite"
)

type User struct {
	ID           string `json:"id"`
	Username     string `json:"username"`
	AuthProvider string `json:"auth_provider"`
	CreatedAt    int64  `json:"created_at"`
}

type HostRecord struct {
	ID              string   `json:"id"`
	UserID          string   `json:"-"`
	Name            string   `json:"name"`
	Hostname        string   `json:"hostname"`
	OS              string   `json:"os"`
	Arch            string   `json:"arch"`
	Version         string   `json:"version"`
	PublicKey       string   `json:"public_key"`
	Online          bool     `json:"online"`
	ActiveTerminals int      `json:"active_terminals"`
	LastSeenAt      int64    `json:"last_seen_at"`
	AccessVia       []string `json:"access_via,omitempty"`
}

type PairedDeviceRecord struct {
	ID         string `json:"id"`
	HostID     string `json:"host_id"`
	DeviceName string `json:"device_name"`
	LastSeenAt int64  `json:"last_seen_at"`
	CreatedAt  int64  `json:"created_at"`
}

type DeviceCodeRecord struct {
	UserCode         string `json:"user_code"`
	Hostname         string `json:"hostname"`
	OS               string `json:"os"`
	Arch             string `json:"arch"`
	Version          string `json:"version"`
	PublicKey        string `json:"public_key"`
	Status           string `json:"status"`
	ApprovedHostID   string `json:"host_id,omitempty"`
	IssuedHostToken  string `json:"host_token,omitempty"`
	ApprovedUsername string `json:"owner_username,omitempty"`
	ExpiresAt        int64  `json:"expires_at"`
}

type Store struct {
	db *sql.DB
}

func OpenStore(dbPath string) (*Store, error) {
	if dbPath != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(dbPath), 0o755); err != nil {
			return nil, err
		}
	}
	dsn := dbPath + "?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)"
	if dbPath == ":memory:" {
		dsn = "file::memory:?cache=shared&_pragma=foreign_keys(1)"
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{db: db}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error {
	return s.db.Close()
}

func (s *Store) migrate() error {
	schema := `
CREATE TABLE IF NOT EXISTS hub_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS hub_users (
	id TEXT PRIMARY KEY,
	username TEXT NOT NULL UNIQUE COLLATE NOCASE,
	password_hash TEXT NOT NULL DEFAULT '',
	github_id TEXT NOT NULL DEFAULT '',
	github_login TEXT NOT NULL DEFAULT '',
	created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_sessions (
	token_hash TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES hub_users(id) ON DELETE CASCADE,
	expires_at INTEGER NOT NULL,
	created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_hosts (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES hub_users(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	hostname TEXT NOT NULL,
	os TEXT NOT NULL,
	arch TEXT NOT NULL,
	version TEXT NOT NULL DEFAULT '',
	public_key TEXT NOT NULL,
	token_hash TEXT NOT NULL UNIQUE,
	last_seen_at INTEGER NOT NULL,
	created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_paired_devices (
	id TEXT PRIMARY KEY,
	host_id TEXT NOT NULL REFERENCES hub_hosts(id) ON DELETE CASCADE,
	device_name TEXT NOT NULL,
	resume_token_hash TEXT NOT NULL UNIQUE,
	last_seen_at INTEGER NOT NULL,
	created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_device_codes (
	device_code_hash TEXT PRIMARY KEY,
	user_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
	hostname TEXT NOT NULL,
	os TEXT NOT NULL,
	arch TEXT NOT NULL,
	version TEXT NOT NULL,
	public_key TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'pending',
	approved_host_id TEXT NOT NULL DEFAULT '',
	issued_raw_host_token TEXT NOT NULL DEFAULT '',
	approved_username TEXT NOT NULL DEFAULT '',
	expires_at INTEGER NOT NULL,
	created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_invites (
	token_hash TEXT PRIMARY KEY,
	host_id TEXT NOT NULL REFERENCES hub_hosts(id) ON DELETE CASCADE,
	expires_at INTEGER NOT NULL,
	created_at INTEGER NOT NULL
);
`
	_, err := s.db.Exec(schema)
	return err
}

// BootstrapDefaultAdmin ensures at least one owner account exists when signup is locked.
// If no users exist, creates `adminUser` (default "admin") with `adminPass` (or generates a 20-char random password).
func (s *Store) BootstrapDefaultAdmin(adminUser, adminPass string) (username string, generatedPassword string, created bool, err error) {
	var count int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM hub_users`).Scan(&count); err != nil {
		return "", "", false, err
	}
	if count > 0 {
		return "", "", false, nil
	}

	username = strings.TrimSpace(adminUser)
	if username == "" {
		username = "admin"
	}
	pass := strings.TrimSpace(adminPass)
	isGenerated := false
	if pass == "" {
		pass, err = RandomReadablePassword(20)
		if err != nil {
			return "", "", false, err
		}
		isGenerated = true
	}

	hash, err := HashPasswordPBKDF2(pass)
	if err != nil {
		return "", "", false, err
	}
	now := time.Now().UnixMilli()
	id := "usr_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:16]
	if _, err := s.db.Exec(
		`INSERT INTO hub_users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)`,
		id, username, hash, now,
	); err != nil {
		return "", "", false, err
	}
	if isGenerated {
		return username, pass, true, nil
	}
	return username, "", true, nil
}

func (s *Store) AuthenticatePassword(username, password string) (*User, error) {
	var u User
	var passHash, ghLogin string
	err := s.db.QueryRow(
		`SELECT id, username, password_hash, github_login, created_at FROM hub_users WHERE username = ?`,
		strings.TrimSpace(username),
	).Scan(&u.ID, &u.Username, &passHash, &ghLogin, &u.CreatedAt)
	if err != nil || passHash == "" || !VerifyPasswordPBKDF2(password, passHash) {
		return nil, errors.New("invalid username or password")
	}
	u.AuthProvider = "password"
	if ghLogin != "" {
		u.AuthProvider = "password+github"
	}
	return &u, nil
}

func (s *Store) UpdateCredentials(userID, currentPassword, newUsername, newPassword string) (*User, error) {
	var existingUser, passHash, ghLogin string
	var createdAt int64
	err := s.db.QueryRow(
		`SELECT username, password_hash, github_login, created_at FROM hub_users WHERE id = ?`,
		userID,
	).Scan(&existingUser, &passHash, &ghLogin, &createdAt)
	if err != nil {
		return nil, errors.New("user not found")
	}
	if passHash != "" && !VerifyPasswordPBKDF2(currentPassword, passHash) {
		return nil, errors.New("current password is incorrect")
	}

	finalUser := strings.TrimSpace(newUsername)
	if finalUser == "" {
		finalUser = existingUser
	}
	finalHash := passHash
	if newPassword != "" {
		if len([]rune(strings.TrimSpace(newPassword))) < 8 {
			return nil, errors.New("new password must be at least 8 characters")
		}
		h, hErr := HashPasswordPBKDF2(strings.TrimSpace(newPassword))
		if hErr != nil {
			return nil, hErr
		}
		finalHash = h
	}

	if _, err := s.db.Exec(
		`UPDATE hub_users SET username = ?, password_hash = ? WHERE id = ?`,
		finalUser, finalHash, userID,
	); err != nil {
		return nil, fmt.Errorf("failed to update credentials: %w", err)
	}
	provider := "password"
	if ghLogin != "" {
		if finalHash == "" {
			provider = "github"
		} else {
			provider = "password+github"
		}
	}
	return &User{ID: userID, Username: finalUser, AuthProvider: provider, CreatedAt: createdAt}, nil
}

func (s *Store) UpsertGitHubUser(githubID, githubLogin string) (*User, error) {
	var u User
	err := s.db.QueryRow(
		`SELECT id, username, created_at FROM hub_users WHERE github_id = ?`,
		githubID,
	).Scan(&u.ID, &u.Username, &u.CreatedAt)
	if err == nil {
		u.AuthProvider = "github"
		return &u, nil
	}

	// Link to existing username if matches (e.g., owner matching login), otherwise create if first or allowed
	err = s.db.QueryRow(
		`SELECT id, username, created_at FROM hub_users WHERE username = ?`,
		githubLogin,
	).Scan(&u.ID, &u.Username, &u.CreatedAt)
	if err == nil {
		_, _ = s.db.Exec(`UPDATE hub_users SET github_id = ?, github_login = ? WHERE id = ?`, githubID, githubLogin, u.ID)
		u.AuthProvider = "github"
		return &u, nil
	}

	now := time.Now().UnixMilli()
	id := "usr_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:16]
	if _, err := s.db.Exec(
		`INSERT INTO hub_users (id, username, password_hash, github_id, github_login, created_at) VALUES (?, ?, '', ?, ?, ?)`,
		id, githubLogin, githubID, githubLogin, now,
	); err != nil {
		return nil, err
	}
	return &User{ID: id, Username: githubLogin, AuthProvider: "github", CreatedAt: now}, nil
}

func (s *Store) CreateUserSession(userID string, ttl time.Duration) (string, error) {
	raw, err := RandomToken("ths_", 32)
	if err != nil {
		return "", err
	}
	now := time.Now()
	_, _ = s.db.Exec(`DELETE FROM hub_sessions WHERE expires_at < ?`, now.UnixMilli())
	_, err = s.db.Exec(
		`INSERT INTO hub_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
		HashTokenSHA256(raw), userID, now.Add(ttl).UnixMilli(), now.UnixMilli(),
	)
	if err != nil {
		return "", err
	}
	return raw, nil
}

func (s *Store) ValidateUserSession(rawToken string) (*User, bool) {
	if strings.TrimSpace(rawToken) == "" {
		return nil, false
	}
	var u User
	var ghLogin, passHash string
	var exp int64
	err := s.db.QueryRow(`
		SELECT u.id, u.username, u.github_login, u.password_hash, u.created_at, s.expires_at
		FROM hub_sessions s
		JOIN hub_users u ON u.id = s.user_id
		WHERE s.token_hash = ?
	`, HashTokenSHA256(rawToken)).Scan(&u.ID, &u.Username, &ghLogin, &passHash, &u.CreatedAt, &exp)
	if err != nil || time.Now().UnixMilli() > exp {
		return nil, false
	}
	u.AuthProvider = "password"
	if ghLogin != "" {
		u.AuthProvider = "github"
		if passHash != "" {
			u.AuthProvider = "password+github"
		}
	}
	return &u, true
}

func (s *Store) DeleteUserSession(rawToken string) {
	if strings.TrimSpace(rawToken) == "" {
		return
	}
	_, _ = s.db.Exec(`DELETE FROM hub_sessions WHERE token_hash = ?`, HashTokenSHA256(rawToken))
}

func (s *Store) CreateDeviceCode(hostname, osName, arch, version, pubKey string) (deviceCode string, userCode string, expiresAt int64, err error) {
	now := time.Now()
	_, _ = s.db.Exec(`DELETE FROM hub_device_codes WHERE expires_at < ?`, now.UnixMilli())

	rawDeviceCode, err := RandomToken("thdc_", 24)
	if err != nil {
		return "", "", 0, err
	}
	uCode, err := RandomUserCode()
	if err != nil {
		return "", "", 0, err
	}
	exp := now.Add(10 * time.Minute).UnixMilli()
	_, err = s.db.Exec(`
		INSERT INTO hub_device_codes (device_code_hash, user_code, hostname, os, arch, version, public_key, status, expires_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
	`, HashTokenSHA256(rawDeviceCode), uCode, hostname, osName, arch, version, pubKey, exp, now.UnixMilli())
	if err != nil {
		return "", "", 0, err
	}
	return rawDeviceCode, uCode, exp, nil
}

func (s *Store) GetPendingDeviceByUserCode(userCode string) (*DeviceCodeRecord, error) {
	var rec DeviceCodeRecord
	err := s.db.QueryRow(`
		SELECT user_code, hostname, os, arch, version, public_key, status, expires_at
		FROM hub_device_codes
		WHERE user_code = ?
	`, strings.ToUpper(strings.TrimSpace(userCode))).Scan(
		&rec.UserCode, &rec.Hostname, &rec.OS, &rec.Arch, &rec.Version, &rec.PublicKey, &rec.Status, &rec.ExpiresAt,
	)
	if err != nil {
		return nil, errors.New("device link code not found")
	}
	if time.Now().UnixMilli() > rec.ExpiresAt {
		return nil, errors.New("device link code expired")
	}
	return &rec, nil
}

func (s *Store) ApproveDeviceCode(user *User, userCode, customDisplayName string) (*HostRecord, error) {
	rec, err := s.GetPendingDeviceByUserCode(userCode)
	if err != nil {
		return nil, err
	}
	if rec.Status != "pending" {
		return nil, errors.New("device code already processed")
	}

	hostID := DeriveHostID(user.ID, rec.PublicKey)
	rawHostToken, err := RandomToken("thk_", 32)
	if err != nil {
		return nil, err
	}
	displayName := strings.TrimSpace(customDisplayName)
	if displayName == "" {
		displayName = rec.Hostname
	}
	if displayName == "" {
		displayName = "My Computer"
	}
	now := time.Now().UnixMilli()
	tokenHash := HashTokenSHA256(rawHostToken)

	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.Exec(`
		INSERT INTO hub_hosts (id, user_id, name, hostname, os, arch, version, public_key, token_hash, last_seen_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			hostname = excluded.hostname,
			os = excluded.os,
			arch = excluded.arch,
			version = excluded.version,
			public_key = excluded.public_key,
			token_hash = excluded.token_hash,
			last_seen_at = excluded.last_seen_at
	`, hostID, user.ID, displayName, rec.Hostname, rec.OS, rec.Arch, rec.Version, rec.PublicKey, tokenHash, now, now)
	if err != nil {
		return nil, err
	}

	result, err := tx.Exec(`
		UPDATE hub_device_codes
		SET status = 'approved', approved_host_id = ?, issued_raw_host_token = ?, approved_username = ?
		WHERE user_code = ? AND status = 'pending' AND expires_at >= ?
	`, hostID, rawHostToken, user.Username, rec.UserCode, now)
	if err != nil {
		return nil, err
	}
	if changed, err := result.RowsAffected(); err != nil || changed != 1 {
		return nil, errors.New("device code already processed or expired")
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &HostRecord{
		ID:         hostID,
		UserID:     user.ID,
		Name:       displayName,
		Hostname:   rec.Hostname,
		OS:         rec.OS,
		Arch:       rec.Arch,
		Version:    rec.Version,
		PublicKey:  rec.PublicKey,
		LastSeenAt: now,
	}, nil
}

func (s *Store) PollDeviceCode(rawDeviceCode string) (*DeviceCodeRecord, error) {
	hash := HashTokenSHA256(rawDeviceCode)
	var rec DeviceCodeRecord
	err := s.db.QueryRow(`
		SELECT user_code, hostname, os, arch, version, public_key, status, approved_host_id, issued_raw_host_token, approved_username, expires_at
		FROM hub_device_codes
		WHERE device_code_hash = ?
	`, hash).Scan(
		&rec.UserCode, &rec.Hostname, &rec.OS, &rec.Arch, &rec.Version, &rec.PublicKey,
		&rec.Status, &rec.ApprovedHostID, &rec.IssuedHostToken, &rec.ApprovedUsername, &rec.ExpiresAt,
	)
	if err != nil {
		return nil, errors.New("unknown device code")
	}
	if time.Now().UnixMilli() > rec.ExpiresAt {
		rec.Status = "expired"
		rec.IssuedHostToken = ""
		return &rec, nil
	}
	if rec.Status == "approved" && rec.IssuedHostToken != "" {
		// One-time retrieval: scrub raw host token from staging row once delivered
		result, err := s.db.Exec(`UPDATE hub_device_codes SET issued_raw_host_token = '' WHERE device_code_hash = ? AND issued_raw_host_token = ?`, hash, rec.IssuedHostToken)
		if err != nil {
			return nil, err
		}
		if changed, err := result.RowsAffected(); err != nil {
			return nil, err
		} else if changed != 1 {
			rec.IssuedHostToken = ""
		}
	}
	return &rec, nil
}

func (s *Store) AuthenticateHostToken(rawHostToken string) (*HostRecord, bool) {
	if !strings.HasPrefix(strings.TrimSpace(rawHostToken), "thk_") {
		return nil, false
	}
	var h HostRecord
	err := s.db.QueryRow(`
		SELECT id, user_id, name, hostname, os, arch, version, public_key, last_seen_at
		FROM hub_hosts
		WHERE token_hash = ?
	`, HashTokenSHA256(rawHostToken)).Scan(
		&h.ID, &h.UserID, &h.Name, &h.Hostname, &h.OS, &h.Arch, &h.Version, &h.PublicKey, &h.LastSeenAt,
	)
	if err != nil {
		return nil, false
	}
	return &h, true
}

func (s *Store) TouchHostSeen(hostID, version string) {
	now := time.Now().UnixMilli()
	if version != "" {
		_, _ = s.db.Exec(`UPDATE hub_hosts SET last_seen_at = ?, version = ? WHERE id = ?`, now, version, hostID)
	} else {
		_, _ = s.db.Exec(`UPDATE hub_hosts SET last_seen_at = ? WHERE id = ?`, now, hostID)
	}
}

func (s *Store) CreateHostInvite(hostID string, ttl time.Duration) (rawInvite string, expiresAt int64, err error) {
	now := time.Now()
	_, _ = s.db.Exec(`DELETE FROM hub_invites WHERE expires_at < ?`, now.UnixMilli())
	rawInvite, err = RandomToken("thi_", 24)
	if err != nil {
		return "", 0, err
	}
	exp := now.Add(ttl).UnixMilli()
	_, err = s.db.Exec(
		`INSERT INTO hub_invites (token_hash, host_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
		HashTokenSHA256(rawInvite), hostID, exp, now.UnixMilli(),
	)
	if err != nil {
		return "", 0, err
	}
	return rawInvite, exp, nil
}

func (s *Store) RedeemHostInvite(rawInvite, deviceName string) (deviceID string, rawResumeToken string, host *HostRecord, err error) {
	hash := HashTokenSHA256(rawInvite)
	now := time.Now().UnixMilli()

	tx, err := s.db.Begin()
	if err != nil {
		return "", "", nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var hostID string
	var exp int64
	err = tx.QueryRow(`SELECT host_id, expires_at FROM hub_invites WHERE token_hash = ?`, hash).Scan(&hostID, &exp)
	if err != nil {
		return "", "", nil, errors.New("invalid or already used QR invite")
	}
	_, _ = tx.Exec(`DELETE FROM hub_invites WHERE token_hash = ?`, hash)
	if now > exp {
		return "", "", nil, errors.New("QR invite has expired")
	}

	var h HostRecord
	err = tx.QueryRow(`
		SELECT id, user_id, name, hostname, os, arch, version, public_key, last_seen_at
		FROM hub_hosts WHERE id = ?
	`, hostID).Scan(&h.ID, &h.UserID, &h.Name, &h.Hostname, &h.OS, &h.Arch, &h.Version, &h.PublicKey, &h.LastSeenAt)
	if err != nil {
		return "", "", nil, errors.New("host no longer exists")
	}

	rawResumeToken, err = RandomToken("thr_", 32)
	if err != nil {
		return "", "", nil, err
	}
	deviceID = "dev_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:16]
	cleanName := strings.TrimSpace(deviceName)
	if cleanName == "" {
		cleanName = "Mobile Device"
	}

	_, err = tx.Exec(`
		INSERT INTO hub_paired_devices (id, host_id, device_name, resume_token_hash, last_seen_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
	`, deviceID, h.ID, cleanName, HashTokenSHA256(rawResumeToken), now, now)
	if err != nil {
		return "", "", nil, err
	}

	if err := tx.Commit(); err != nil {
		return "", "", nil, err
	}
	return deviceID, rawResumeToken, &h, nil
}

func (s *Store) ValidateClientAccessToHost(hostID string, userID string, rawResumeToken string) (clientLabel string, ok bool) {
	if userID != "" {
		var ownerID string
		if err := s.db.QueryRow(`SELECT user_id FROM hub_hosts WHERE id = ?`, hostID).Scan(&ownerID); err == nil && ownerID == userID {
			return "Account Owner", true
		}
	}
	if strings.HasPrefix(strings.TrimSpace(rawResumeToken), "thr_") {
		var devID, devName string
		err := s.db.QueryRow(`
			SELECT id, device_name FROM hub_paired_devices
			WHERE host_id = ? AND resume_token_hash = ?
		`, hostID, HashTokenSHA256(rawResumeToken)).Scan(&devID, &devName)
		if err == nil {
			_, _ = s.db.Exec(`UPDATE hub_paired_devices SET last_seen_at = ? WHERE id = ?`, time.Now().UnixMilli(), devID)
			return devName, true
		}
	}
	return "", false
}

// QueryAuthorizedHosts merges hosts owned by `userID` AND hosts authorized via QR `resumeTokens`,
// deduplicating cleanly by `host.ID` with zero conflicts!
func (s *Store) QueryAuthorizedHosts(userID string, resumeTokens []string) (hosts []HostRecord, revokedTokens []string, err error) {
	byID := make(map[string]*HostRecord)
	var orderedIDs []string

	addOrMerge := func(h HostRecord, via string) {
		if existing, ok := byID[h.ID]; ok {
			for _, v := range existing.AccessVia {
				if v == via {
					return
				}
			}
			existing.AccessVia = append(existing.AccessVia, via)
			return
		}
		h.AccessVia = []string{via}
		copyRec := h
		byID[h.ID] = &copyRec
		orderedIDs = append(orderedIDs, h.ID)
	}

	if userID != "" {
		rows, qErr := s.db.Query(`
			SELECT id, user_id, name, hostname, os, arch, version, public_key, last_seen_at
			FROM hub_hosts
			WHERE user_id = ?
			ORDER BY last_seen_at DESC
		`, userID)
		if qErr != nil {
			return nil, nil, qErr
		}
		for rows.Next() {
			var h HostRecord
			if sErr := rows.Scan(&h.ID, &h.UserID, &h.Name, &h.Hostname, &h.OS, &h.Arch, &h.Version, &h.PublicKey, &h.LastSeenAt); sErr == nil {
				addOrMerge(h, "account")
			}
		}
		_ = rows.Close()
	}

	for _, rawTok := range resumeTokens {
		tok := strings.TrimSpace(rawTok)
		if tok == "" {
			continue
		}
		var h HostRecord
		sErr := s.db.QueryRow(`
			SELECT h.id, h.user_id, h.name, h.hostname, h.os, h.arch, h.version, h.public_key, h.last_seen_at
			FROM hub_paired_devices d
			JOIN hub_hosts h ON h.id = d.host_id
			WHERE d.resume_token_hash = ?
		`, HashTokenSHA256(tok)).Scan(
			&h.ID, &h.UserID, &h.Name, &h.Hostname, &h.OS, &h.Arch, &h.Version, &h.PublicKey, &h.LastSeenAt,
		)
		if sErr != nil {
			revokedTokens = append(revokedTokens, tok)
			continue
		}
		addOrMerge(h, "qr")
	}

	hosts = make([]HostRecord, 0, len(orderedIDs))
	for _, id := range orderedIDs {
		hosts = append(hosts, *byID[id])
	}
	return hosts, revokedTokens, nil
}

func (s *Store) RenameHost(userID, hostID, newName string) error {
	clean := strings.TrimSpace(newName)
	if clean == "" {
		return errors.New("host name cannot be empty")
	}
	res, err := s.db.Exec(`UPDATE hub_hosts SET name = ? WHERE id = ? AND user_id = ?`, clean, hostID, userID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return errors.New("host not found")
	}
	return nil
}

func (s *Store) DeleteHost(userID, hostID string) error {
	res, err := s.db.Exec(`DELETE FROM hub_hosts WHERE id = ? AND user_id = ?`, hostID, userID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return errors.New("host not found")
	}
	return nil
}

func (s *Store) ListHostPairedDevices(hostID string) ([]PairedDeviceRecord, error) {
	rows, err := s.db.Query(`
		SELECT id, host_id, device_name, last_seen_at, created_at
		FROM hub_paired_devices
		WHERE host_id = ?
		ORDER BY last_seen_at DESC
	`, hostID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []PairedDeviceRecord{}
	for rows.Next() {
		var d PairedDeviceRecord
		if err := rows.Scan(&d.ID, &d.HostID, &d.DeviceName, &d.LastSeenAt, &d.CreatedAt); err == nil {
			out = append(out, d)
		}
	}
	return out, nil
}

func (s *Store) RevokeHostPairedDevice(hostID, deviceID string) error {
	res, err := s.db.Exec(`DELETE FROM hub_paired_devices WHERE id = ? AND host_id = ?`, deviceID, hostID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return errors.New("paired device not found")
	}
	return nil
}
