package providers

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/cianpixel/tako/internal/securestore"
)

var ErrAntigravityCredentialConflict = errors.New("Antigravity login changed during this operation; refresh before retrying")

type AntigravityCredential struct {
	Raw                                   []byte
	Unified                               bool
	AccessToken, RefreshToken, AuthMethod string
}

func SameAntigravityAccount(a, b []byte) bool {
	x, err := ParseAntigravityCredential(a)
	if err != nil {
		return false
	}
	y, err := ParseAntigravityCredential(b)
	if err != nil {
		return false
	}
	if x.AuthMethod != y.AuthMethod || x.Unified != y.Unified {
		return false
	}
	if x.RefreshToken != "" && y.RefreshToken != "" {
		return x.RefreshToken == y.RefreshToken
	}
	return x.AccessToken == y.AccessToken
}

func ParseAntigravityCredential(raw []byte) (AntigravityCredential, error) {
	var c AntigravityCredential
	if len(raw) == 0 || len(raw) > 64*1024 {
		return c, errors.New("invalid Antigravity credential size")
	}
	var m struct {
		Token *struct {
			AccessToken  string `json:"access_token"`
			RefreshToken string `json:"refresh_token"`
		} `json:"token"`
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		AuthMethod   string `json:"auth_method"`
		Unified      bool   `json:"unified"`
	}
	if json.Unmarshal(raw, &m) != nil {
		return c, errors.New("Antigravity credentials could not be decoded")
	}
	c = AntigravityCredential{Raw: append([]byte(nil), raw...), Unified: m.Unified, AuthMethod: m.AuthMethod, AccessToken: m.AccessToken, RefreshToken: m.RefreshToken}
	if m.Token != nil {
		c.AccessToken, c.RefreshToken = m.Token.AccessToken, m.Token.RefreshToken
	}
	if strings.TrimSpace(c.AccessToken) == "" {
		return AntigravityCredential{}, errors.New("Antigravity credential has no access token")
	}
	return c, nil
}

type AntigravityLogin struct {
	Raw          []byte
	Slot, Source string
}

func (l AntigravityLogin) Fingerprint() string {
	h := sha256.New()
	h.Write([]byte(l.Slot + ":" + l.Source + ":"))
	h.Write(l.Raw)
	return hex.EncodeToString(h.Sum(nil))
}

// Backend hooks also allow credential transactions to be tested without touching the user's keyring.
type AntigravityCredentialStore struct {
	Home           string
	FileOnly       bool
	UnifiedEnabled bool
	ReadKeyring    func(string) ([]byte, error)
	WriteKeyring   func(string, []byte) error
}

func NewAntigravityCredentialStore(home string) *AntigravityCredentialStore {
	force := strings.ToLower(os.Getenv("AGY_CLI_FORCE_FILE_TOKEN_STORAGE"))
	fileOnly := force == "1" || force == "true"
	for _, key := range []string{"SSH_TTY", "SSH_CLIENT", "SSH_CONNECTION", "WSL_DISTRO_NAME", "WSL_INTEROP"} {
		fileOnly = fileOnly || os.Getenv(key) != ""
	}
	if runtime.GOOS == "linux" && os.Getenv("DBUS_SESSION_BUS_ADDRESS") == "" {
		_, err := os.Stat(fmt.Sprintf("/run/user/%d/bus", os.Getuid()))
		fileOnly = fileOnly || err != nil
	}
	enabled := strings.ToLower(strings.TrimSpace(os.Getenv("AGY_UNIFIED_LOGIN")))
	return &AntigravityCredentialStore{Home: home, FileOnly: fileOnly, UnifiedEnabled: enabled == "" || enabled == "1" || enabled == "true" || enabled == "on", ReadKeyring: readAntigravityKeyringToken, WriteKeyring: writeAntigravityKeyringToken}
}

func (s *AntigravityCredentialStore) flagPath() string {
	if s.FileOnly {
		return filepath.Join(s.Home, ".gemini", "antigravity-cli", "antigravity-oauth-token-unified-session")
	}
	return filepath.Join(s.Home, ".gemini", "antigravity-unified-session")
}

func (s *AntigravityCredentialStore) activeSlot() (string, error) {
	if !s.UnifiedEnabled {
		return "antigravity", nil
	}
	_, err := os.Stat(s.flagPath())
	if err == nil {
		return "antigravity-unified", nil
	}
	if os.IsNotExist(err) {
		return "antigravity", nil
	}
	return "", fmt.Errorf("cannot determine active Antigravity login: %w", err)
}

func (s *AntigravityCredentialStore) tokenPath(slot string) string {
	name := "antigravity-oauth-token"
	if slot == "antigravity-unified" {
		name += "-unified"
	}
	return filepath.Join(s.Home, ".gemini", "antigravity-cli", name)
}

func (s *AntigravityCredentialStore) Read() (AntigravityLogin, error) {
	slot, err := s.activeSlot()
	if err != nil {
		return AntigravityLogin{}, err
	}
	l := AntigravityLogin{Slot: slot, Source: "file"}
	if !s.FileOnly {
		raw, err := s.ReadKeyring(slot)
		if err == nil {
			if _, err = ParseAntigravityCredential(raw); err != nil {
				return l, err
			}
			l.Raw, l.Source = raw, "keyring"
			return l, nil
		}
		if !os.IsNotExist(err) {
			return l, err
		}
	}
	raw, err := os.ReadFile(s.tokenPath(slot))
	if os.IsNotExist(err) && slot == "antigravity" {
		// Imported installations of older agy versions used this path.
		raw, err = os.ReadFile(filepath.Join(s.Home, ".gemini", "jetski-standalone-oauth-token"))
		if err == nil {
			l.Source = "legacy-file"
		}
	}
	if os.IsNotExist(err) {
		return l, nil
	}
	if err != nil {
		return l, err
	}
	if _, err = ParseAntigravityCredential(raw); err != nil {
		return l, err
	}
	l.Raw = raw
	return l, nil
}

func (s *AntigravityCredentialStore) CompareAndSwap(raw []byte, expected AntigravityLogin) error {
	lockDir := filepath.Join(s.Home, ".gemini")
	if err := os.MkdirAll(lockDir, 0700); err != nil {
		return err
	}
	return securestore.WithLock(filepath.Join(lockDir, ".tako-credential-switch.lock"), func() error { return s.compareAndSwap(raw, expected) })
}

func (s *AntigravityCredentialStore) compareAndSwap(raw []byte, expected AntigravityLogin) error {
	c, err := ParseAntigravityCredential(raw)
	if err != nil {
		return err
	}
	if c.Unified && !s.UnifiedEnabled {
		return errors.New("AGY_UNIFIED_LOGIN disables this account's unified sign-in")
	}
	current, err := s.Read()
	if err != nil {
		return err
	}
	if current.Fingerprint() != expected.Fingerprint() {
		return ErrAntigravityCredentialConflict
	}
	target := "antigravity"
	if c.Unified {
		target += "-unified"
	}
	useKeyring := !s.FileOnly && current.Source == "keyring"
	if !s.FileOnly && !useKeyring {
		_, err = s.ReadKeyring(target)
		if err == nil {
			useKeyring = true
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	// Recheck immediately before publication; another CLI may have refreshed its token.
	latest, err := s.Read()
	if err != nil {
		return err
	}
	if latest.Fingerprint() != expected.Fingerprint() {
		return ErrAntigravityCredentialConflict
	}
	if useKeyring {
		err = s.WriteKeyring(target, raw)
	} else {
		err = AtomicAntigravityFile(s.tokenPath(target), raw)
	}
	if err != nil {
		return err
	}
	if current.Slot != target {
		latest, err = s.Read()
		if err != nil {
			return err
		}
		if latest.Fingerprint() != expected.Fingerprint() {
			return ErrAntigravityCredentialConflict
		}
	}
	if current.Slot != target {
		if c.Unified {
			err = AtomicAntigravityFile(s.flagPath(), nil)
		} else {
			err = os.Remove(s.flagPath())
			if os.IsNotExist(err) {
				err = nil
			}
		}
	}
	if err != nil {
		return fmt.Errorf("publish Antigravity login: %w", err)
	}
	readback, err := s.Read()
	if err != nil {
		return err
	}
	if readback.Slot != target || !bytes.Equal(readback.Raw, raw) {
		return ErrAntigravityCredentialConflict
	}
	return nil
}

func AtomicAntigravityFile(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".tako-credential-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = f.Chmod(0600); err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}
