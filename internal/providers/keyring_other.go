//go:build !windows

package providers

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

func keyringCommand(input []byte, program string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, program, args...)
	if input != nil {
		cmd.Stdin = bytes.NewReader(input)
	}
	out, err := cmd.Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok && ee.ExitCode() == 1 && len(out) == 0 {
			return nil, os.ErrNotExist
		}
		return nil, fmt.Errorf("system credential store unavailable: %w", err)
	}
	return out, nil
}

func readAntigravityKeyringToken(name string) ([]byte, error) {
	var raw []byte
	var err error
	if runtime.GOOS == "darwin" {
		raw, err = keyringCommand(nil, "security", "find-generic-password", "-s", "gemini", "-a", name, "-w")
	} else {
		raw, err = keyringCommand(nil, "secret-tool", "lookup", "service", "gemini", "username", name)
	}
	if err != nil {
		return nil, err
	}
	value := strings.TrimSpace(string(raw))
	if strings.HasPrefix(value, "go-keyring-base64:") {
		return base64.StdEncoding.DecodeString(strings.TrimPrefix(value, "go-keyring-base64:"))
	}
	if strings.HasPrefix(value, "go-keyring-encoded:") {
		return hex.DecodeString(strings.TrimPrefix(value, "go-keyring-encoded:"))
	}
	return []byte(value), nil
}

func writeAntigravityKeyringToken(name string, raw []byte) error {
	if _, err := ParseAntigravityCredential(raw); err != nil {
		return err
	}
	var err error
	if runtime.GOOS == "darwin" {
		_, err = keyringCommand(nil, "security", "add-generic-password", "-U", "-s", "gemini", "-a", name, "-w", "go-keyring-base64:"+base64.StdEncoding.EncodeToString(raw))
	} else {
		_, err = keyringCommand(raw, "secret-tool", "store", "--label=Antigravity", "service", "gemini", "username", name)
	}
	return err
}

func ReadAntigravityKeyringToken() ([]byte, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	slot, err := NewAntigravityCredentialStore(home).activeSlot()
	if err != nil {
		return nil, err
	}
	return readAntigravityKeyringToken(slot)
}

func WriteAntigravityKeyringToken(raw []byte) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	s := NewAntigravityCredentialStore(home)
	current, err := s.Read()
	if err != nil {
		return err
	}
	return s.CompareAndSwap(raw, current)
}
