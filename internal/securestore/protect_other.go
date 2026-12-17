//go:build !windows

package securestore

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

var keyMu sync.Mutex

func vaultKey(create bool) ([]byte, error) {
	keyMu.Lock()
	defer keyMu.Unlock()
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(home, ".tako")
	if err = PrivateDir(dir); err != nil {
		return nil, err
	}
	var key []byte
	err = WithLock(filepath.Join(dir, ".antigravity-vault-key.lock"), func() error { var keyErr error; key, keyErr = readVaultKey(create); return keyErr })
	return key, err
}

func readVaultKey(create bool) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var cmd *exec.Cmd
	if runtime.GOOS == "darwin" {
		cmd = exec.CommandContext(ctx, "security", "find-generic-password", "-s", "tako", "-a", "antigravity-vault", "-w")
	} else {
		cmd = exec.CommandContext(ctx, "secret-tool", "lookup", "service", "tako", "account", "antigravity-vault")
	}
	out, err := cmd.Output()
	if err == nil {
		key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(out)))
		if err == nil && len(key) == 32 {
			return key, nil
		}
		return nil, errors.New("invalid system vault key")
	}
	ee, missing := err.(*exec.ExitError)
	if !create || !missing || (ee.ExitCode() != 1 && ee.ExitCode() != 44) {
		return nil, errors.New("unlock the system credential store to access saved Antigravity accounts")
	}
	key := make([]byte, 32)
	if _, err = rand.Read(key); err != nil {
		return nil, err
	}
	encoded := base64.StdEncoding.EncodeToString(key)
	if runtime.GOOS == "darwin" {
		cmd = exec.CommandContext(ctx, "security", "add-generic-password", "-s", "tako", "-a", "antigravity-vault", "-w", encoded)
	} else {
		cmd = exec.CommandContext(ctx, "secret-tool", "store", "--label=Tako Antigravity accounts", "service", "tako", "account", "antigravity-vault")
		cmd.Stdin = bytes.NewBufferString(encoded)
	}
	if err = cmd.Run(); err != nil {
		return nil, errors.New("could not protect Antigravity accounts in the system credential store")
	}
	return key, nil
}

func vaultCipher(create bool) (cipher.AEAD, error) {
	key, err := vaultKey(create)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
func Seal(raw []byte) ([]byte, error) {
	c, err := vaultCipher(true)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, c.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return nil, err
	}
	return c.Seal(nonce, nonce, raw, []byte("tako-antigravity-v1")), nil
}
func Open(raw []byte) ([]byte, error) {
	c, err := vaultCipher(false)
	if err != nil {
		return nil, err
	}
	if len(raw) < c.NonceSize() {
		return nil, errors.New("invalid protected account")
	}
	return c.Open(nil, raw[:c.NonceSize()], raw[c.NonceSize():], []byte("tako-antigravity-v1"))
}
func PrivateDir(path string) error {
	if err := os.MkdirAll(path, 0700); err != nil {
		return err
	}
	return os.Chmod(path, 0700)
}
