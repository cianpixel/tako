package accounts

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/cianpixel/tako/internal/providers"
	"github.com/pelletier/go-toml/v2"
)

type CodexLoginAttempt struct {
	Home        string
	AccountID   string
	DisplayName string
	before      []byte
	hadBefore   bool
}

func (s *Service) BeginCodexLogin(accountID, displayName string) (*CodexLoginAttempt, error) {
	attempt := &CodexLoginAttempt{AccountID: accountID, DisplayName: displayName}
	var sourceHome string
	if accountID != "" {
		account, err := s.Get(accountID)
		if err != nil {
			return nil, err
		}
		if account.Provider != "codex" {
			return nil, fmt.Errorf("account is not a Codex account")
		}
		sourceHome = account.HomePath
		attempt.before, err = os.ReadFile(filepath.Join(sourceHome, "auth.json"))
		if err == nil {
			attempt.hadBefore = true
		} else if !os.IsNotExist(err) {
			return nil, err
		}
	} else if userHome, err := os.UserHomeDir(); err == nil {
		sourceHome = filepath.Join(userHome, ".codex")
	}
	if accountID == "" {
		if err := validateCodexOAuthConfig(sourceHome); err != nil {
			return nil, err
		}
	}
	if err := os.MkdirAll(s.codexHomesDir, 0700); err != nil {
		return nil, err
	}
	home, err := os.MkdirTemp(s.codexHomesDir, ".login-")
	if err != nil {
		return nil, err
	}
	attempt.Home = home
	if err = writeCodexFileStoreConfig(sourceHome, home); err != nil {
		s.EndCodexLogin(attempt)
		return nil, err
	}
	return attempt, nil
}

func validateCodexOAuthConfig(home string) error {
	if home == "" {
		return nil
	}
	data, err := os.ReadFile(filepath.Join(home, "config.toml"))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	config := map[string]any{}
	if err = toml.Unmarshal(data, &config); err != nil {
		return err
	}
	provider, _ := config["model_provider"].(string)
	if provider != "" && provider != "openai" {
		return fmt.Errorf("cannot add a Codex OAuth account while the system configuration selects provider %q", provider)
	}
	return nil
}

func writeCodexFileStoreConfig(sourceHome, destinationHome string) error {
	settings := map[string]any{}
	if sourceHome != "" {
		config, readErr := os.ReadFile(filepath.Join(sourceHome, "config.toml"))
		if readErr == nil {
			if err := toml.Unmarshal(config, &settings); err != nil {
				return err
			}
		} else if !os.IsNotExist(readErr) {
			return readErr
		}
	}
	settings["cli_auth_credentials_store"] = "file"
	encoded, err := toml.Marshal(settings)
	if err == nil {
		err = os.WriteFile(filepath.Join(destinationHome, "config.toml"), encoded, 0600)
	}
	return err
}

func (s *Service) CompleteCodexLogin(ctx context.Context, attempt *CodexLoginAttempt) (*Account, error) {
	s.codexLoginMu.Lock()
	defer s.codexLoginMu.Unlock()
	identity := providers.ReadCodexIdentity(attempt.Home)
	if !identity.HasAuthCredentials {
		return nil, nil
	}
	if identity.Email == "" {
		return nil, fmt.Errorf("Codex sign-in completed without an account email")
	}
	if attempt.AccountID == "" {
		return s.ImportCodexCredentials(ctx, attempt.DisplayName, attempt.Home)
	}
	account, err := s.Get(attempt.AccountID)
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(filepath.Join(attempt.Home, "auth.json"))
	if err != nil {
		return nil, err
	}
	path := filepath.Join(account.HomePath, "auth.json")
	current, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	if (err == nil) != attempt.hadBefore || !bytes.Equal(current, attempt.before) {
		return nil, fmt.Errorf("Codex credentials changed during sign-in; the existing login was preserved")
	}
	if err = writeFileAtomic(path, raw, 0600); err != nil {
		return nil, err
	}
	return s.Get(account.ID)
}

func (s *Service) EndCodexLogin(attempt *CodexLoginAttempt) {
	if attempt != nil && filepath.Dir(filepath.Clean(attempt.Home)) == filepath.Clean(s.codexHomesDir) && strings.HasPrefix(filepath.Base(attempt.Home), ".login-") {
		_ = os.RemoveAll(attempt.Home)
	}
}
