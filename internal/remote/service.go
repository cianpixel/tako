package remote

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

type PairedDevice struct {
	ID          string   `json:"id"`
	DeviceName  string   `json:"device_name"`
	Permissions []string `json:"permissions"`
	LastSeenAt  string   `json:"last_seen_at,omitempty"`
	RevokedAt   string   `json:"revoked_at,omitempty"`
	CreatedAt   string   `json:"created_at"`
}

type pendingPair struct {
	code      string
	expiresAt time.Time
}

type Service struct {
	db      *sql.DB
	mu      sync.Mutex
	pending map[string]pendingPair
}

func NewService(db *sql.DB) *Service {
	return &Service{
		db:      db,
		pending: make(map[string]pendingPair),
	}
}

// StartPairing generates a 6-digit one-time pairing code valid for 2 minutes.
func (s *Service) StartPairing() (code string, expiresAt string, err error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return "", "", err
	}
	code = fmt.Sprintf("%06d", n.Int64())
	exp := time.Now().Add(2 * time.Minute)

	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for k, v := range s.pending {
		if now.After(v.expiresAt) {
			delete(s.pending, k)
		}
	}
	s.pending[code] = pendingPair{code: code, expiresAt: exp}
	return code, exp.UTC().Format(time.RFC3339), nil
}

// CompletePairing validates the 6-digit code, registers the device, and returns the one-time raw device token.
func (s *Service) CompletePairing(code, deviceName string) (*PairedDevice, string, error) {
	code = strings.TrimSpace(code)
	deviceName = strings.TrimSpace(deviceName)
	if deviceName == "" {
		deviceName = "Mobile Device"
	}

	s.mu.Lock()
	entry, ok := s.pending[code]
	if ok {
		delete(s.pending, code)
	}
	s.mu.Unlock()

	if !ok || time.Now().After(entry.expiresAt) {
		return nil, "", fmt.Errorf("mã pairing không hợp lệ hoặc đã hết hạn")
	}

	rawBytes := make([]byte, 32)
	if _, err := rand.Read(rawBytes); err != nil {
		return nil, "", err
	}
	rawToken := "tako_dev_" + hex.EncodeToString(rawBytes)
	tokenHash := hashToken(rawToken)

	id := "dev_" + uuid.NewString()[:8]
	perms := []string{"terminal:rw", "history:r", "accounts:r", "projects:r"}
	permsJSON, _ := json.Marshal(perms)
	now := time.Now().UTC().Format(time.RFC3339)

	_, err := s.db.Exec(`INSERT INTO paired_devices(id, device_name, token_hash, permissions, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
		id, deviceName, tokenHash, string(permsJSON), now, now)
	if err != nil {
		return nil, "", err
	}
	return &PairedDevice{
		ID:          id,
		DeviceName:  deviceName,
		Permissions: perms,
		LastSeenAt:  now,
		CreatedAt:   now,
	}, rawToken, nil
}

// ValidateDeviceToken checks if a raw device Bearer token is active (not revoked) and updates last_seen_at.
func (s *Service) ValidateDeviceToken(rawToken string) (string, bool) {
	if !strings.HasPrefix(rawToken, "tako_dev_") {
		return "", false
	}
	h := hashToken(rawToken)
	var id string
	err := s.db.QueryRow(`SELECT id FROM paired_devices WHERE token_hash=? AND revoked_at IS NULL`, h).Scan(&id)
	if err != nil {
		return "", false
	}
	_, _ = s.db.Exec(`UPDATE paired_devices SET last_seen_at=? WHERE id=?`, time.Now().UTC().Format(time.RFC3339), id)
	return id, true
}

func (s *Service) IsDeviceActive(deviceID string) bool {
	if deviceID == "" {
		return true // local session
	}
	var id string
	err := s.db.QueryRow(`SELECT id FROM paired_devices WHERE id=? AND revoked_at IS NULL`, deviceID).Scan(&id)
	return err == nil
}

func (s *Service) List() ([]PairedDevice, error) {
	rows, err := s.db.Query(`SELECT id, device_name, permissions, COALESCE(last_seen_at,''), COALESCE(revoked_at,''), created_at FROM paired_devices ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []PairedDevice{}
	for rows.Next() {
		var d PairedDevice
		var permsStr string
		if err := rows.Scan(&d.ID, &d.DeviceName, &permsStr, &d.LastSeenAt, &d.RevokedAt, &d.CreatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(permsStr), &d.Permissions)
		out = append(out, d)
	}
	return out, nil
}

func (s *Service) Revoke(id string) error {
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.Exec(`UPDATE paired_devices SET revoked_at=? WHERE id=? AND revoked_at IS NULL`, now, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func hashToken(tok string) string {
	sum := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(sum[:])
}
