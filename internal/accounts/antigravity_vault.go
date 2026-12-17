package accounts

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"github.com/cianpixel/tako/internal/providers"
	"github.com/cianpixel/tako/internal/securestore"
)

var antigravityVaultMu sync.Mutex

const antigravityVaultName = "credentials.protected"

func saveAntigravityCredential(home string, raw []byte) error {
	if _, err := providers.ParseAntigravityCredential(raw); err != nil {
		return err
	}
	oldSealed, oldErr := os.ReadFile(filepath.Join(home, antigravityVaultName))
	var oldRaw []byte
	if oldErr == nil {
		oldRaw, oldErr = securestore.Open(oldSealed)
		if oldErr != nil {
			return errors.New("existing Antigravity snapshot could not be decrypted; it was preserved")
		}
	} else if !os.IsNotExist(oldErr) {
		return oldErr
	}
	sealed, err := securestore.Seal(raw)
	if err != nil {
		return err
	}
	if err = securestore.PrivateDir(home); err != nil {
		return err
	}
	path := filepath.Join(home, antigravityVaultName)
	if err = providers.AtomicAntigravityFile(path, sealed); err != nil {
		return err
	}
	check, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	opened, err := securestore.Open(check)
	if err != nil || !bytes.Equal(opened, raw) {
		return errors.New("saved Antigravity credential could not be verified")
	}
	if len(oldRaw) > 0 && !providers.SameAntigravityAccount(oldRaw, raw) {
		if err = os.Remove(filepath.Join(home, "quota.json")); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	// Remove the former plaintext snapshot only after encrypted readback succeeds.
	if err = os.Remove(filepath.Join(home, "jetski-standalone-oauth-token")); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func ReadSavedAntigravityCredential(home string) ([]byte, error) {
	antigravityVaultMu.Lock()
	defer antigravityVaultMu.Unlock()
	var raw []byte
	err := securestore.WithLock(filepath.Join(home, ".credentials.lock"), func() error {
		var err error
		raw, err = readSavedAntigravityCredential(home)
		return err
	})
	return raw, err
}

func readSavedAntigravityCredential(home string) ([]byte, error) {
	path := filepath.Join(home, antigravityVaultName)
	info, err := os.Lstat(path)
	if err == nil {
		if !info.Mode().IsRegular() || info.Size() > 128*1024 {
			return nil, errors.New("unsafe Antigravity credential snapshot")
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		opened, err := securestore.Open(raw)
		if err != nil {
			return nil, fmt.Errorf("saved Antigravity credential could not be decrypted: %w", err)
		}
		if _, err = providers.ParseAntigravityCredential(opened); err != nil {
			return nil, err
		}
		return opened, nil
	}
	if !os.IsNotExist(err) {
		return nil, err
	}
	legacy := filepath.Join(home, "jetski-standalone-oauth-token")
	info, err = os.Lstat(legacy)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > 64*1024 {
		return nil, errors.New("unsafe legacy Antigravity snapshot")
	}
	raw, err := os.ReadFile(legacy)
	if err != nil {
		return nil, err
	}
	if err = saveAntigravityCredential(home, raw); err != nil {
		return nil, err
	}
	return raw, nil
}

func SaveAntigravityCredential(home string, raw []byte) error {
	antigravityVaultMu.Lock()
	defer antigravityVaultMu.Unlock()
	if err := securestore.PrivateDir(home); err != nil {
		return err
	}
	return securestore.WithLock(filepath.Join(home, ".credentials.lock"), func() error { return saveAntigravityCredential(home, raw) })
}
