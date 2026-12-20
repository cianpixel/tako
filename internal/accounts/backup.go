package accounts

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"

	"github.com/cianpixel/tako/internal/providers"
)

const BackupFormat = "tako-accounts-v1"

type BackupEntry struct {
	Provider    string          `json:"provider"`
	DisplayName string          `json:"display_name"`
	Credential  json.RawMessage `json:"credential"`
}
type Backup struct {
	Format   string        `json:"format"`
	Accounts []BackupEntry `json:"accounts"`
}
type ImportResult struct {
	Imported int      `json:"imported"`
	Skipped  int      `json:"skipped"`
	Errors   []string `json:"errors"`
}

func (s *Service) ExportBackup() (*Backup, error) {
	items, err := s.List("")
	if err != nil {
		return nil, err
	}
	out := &Backup{Format: BackupFormat, Accounts: []BackupEntry{}}
	for _, a := range items {
		var raw []byte
		switch a.Provider {
		case "codex":
			raw, err = os.ReadFile(filepath.Join(a.HomePath, "auth.json"))
		case "antigravity":
			raw, err = ReadSavedAntigravityCredential(a.HomePath)
		default:
			continue
		}
		if err != nil || !json.Valid(raw) {
			return nil, fmt.Errorf("cannot export credentials for account %s", a.ID)
		}
		out.Accounts = append(out.Accounts, BackupEntry{a.Provider, a.DisplayName, raw})
	}
	return out, nil
}

// ImportBackup adds independent accounts and never replaces an existing login.
// Individual storage failures are reported so a retry can skip completed entries.
func (s *Service) ImportBackup(ctx context.Context, backup Backup) (*ImportResult, error) {
	if backup.Format != BackupFormat || backup.Accounts == nil || len(backup.Accounts) > 1000 {
		return nil, fmt.Errorf("invalid account backup format")
	}
	for i, e := range backup.Accounts {
		var obj map[string]json.RawMessage
		if json.Unmarshal(e.Credential, &obj) != nil || obj == nil {
			return nil, fmt.Errorf("account %d: invalid credential object", i+1)
		}
		switch e.Provider {
		case "codex":
			var c struct {
				Key    string `json:"OPENAI_API_KEY"`
				Tokens struct {
					Access string `json:"access_token"`
				} `json:"tokens"`
			}
			if json.Unmarshal(e.Credential, &c) != nil || (c.Key == "" && c.Tokens.Access == "") {
				return nil, fmt.Errorf("account %d: invalid Codex credentials", i+1)
			}
		case "antigravity":
			if _, err := providers.ParseAntigravityCredential(e.Credential); err != nil {
				return nil, fmt.Errorf("account %d: invalid Antigravity credentials", i+1)
			}
		default:
			return nil, fmt.Errorf("account %d: unsupported provider", i+1)
		}
	}
	result := &ImportResult{Errors: []string{}}
	for i, e := range backup.Accounts {
		if err := ctx.Err(); err != nil {
			result.Errors = append(result.Errors, "Import interrupted")
			break
		}
		items, err := s.List(e.Provider)
		if err != nil {
			return nil, err
		}
		duplicate := false
		for _, a := range items {
			var raw []byte
			if e.Provider == "codex" {
				raw, _ = os.ReadFile(filepath.Join(a.HomePath, "auth.json"))
			} else {
				raw, _ = ReadSavedAntigravityCredential(a.HomePath)
			}
			var saved, incoming any
			_ = json.Unmarshal(raw, &saved)
			_ = json.Unmarshal(e.Credential, &incoming)
			meta := providers.ReadAntigravityIdentityFromBytes(e.Credential)
			if reflect.DeepEqual(saved, incoming) || (e.Provider == "antigravity" && (sameAntigravityAccount(raw, e.Credential) || (meta.Email != "" && strings.EqualFold(meta.Email, a.Email)))) {
				duplicate = true
				break
			}
		}
		if duplicate {
			result.Skipped++
			continue
		}
		var acc *Account
		if e.Provider == "antigravity" {
			providers.AntigravityKeyringMu.Lock()
			acc, err = s.saveAntigravitySnapshot(ctx, e.Credential, false)
			providers.AntigravityKeyringMu.Unlock()
			if err == nil {
				_, err = s.Update(acc.ID, &e.DisplayName, nil)
			}
		} else {
			var temp string
			temp, err = os.MkdirTemp("", "tako-account-import-")
			if err == nil {
				err = os.WriteFile(filepath.Join(temp, "auth.json"), e.Credential, 0600)
				if err == nil {
					acc, err = s.importCodexCredentials(ctx, e.DisplayName, temp, false)
				}
				_ = os.RemoveAll(temp)
			}
		}
		if err != nil {
			result.Errors = append(result.Errors, fmt.Sprintf("Account %d (%s): could not save credentials", i+1, e.Provider))
			continue
		}
		result.Imported++
	}
	return result, nil
}
