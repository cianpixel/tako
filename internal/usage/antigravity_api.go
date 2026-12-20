package usage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/providers"
	"github.com/cianpixel/tako/internal/securestore"
)

const antigravityQuotaURL = "https://aicode.googleapis.com/v1alpha:fetchQuotaStatus"

func (s *Service) requestAntigravityQuota(ctx context.Context, raw []byte) (AccountQuota, int) {
	q := AccountQuota{Provider: "antigravity", Status: "unavailable", UpdatedAt: time.Now().UnixMilli()}
	credential, err := providers.ParseAntigravityCredential(raw)
	if err != nil {
		q.Error = "Saved Antigravity credentials are invalid"
		return q, 0
	}
	ctx, cancel := context.WithTimeout(ctx, 9*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, antigravityQuotaURL, nil)
	if err != nil {
		return q, 0
	}
	req.Header.Set("Authorization", "Bearer "+credential.AccessToken)
	req.Header.Set("User-Agent", "tako")
	resp, err := s.httpCli.Do(req)
	if err != nil {
		q.Error = "Could not reach Antigravity quota service"
		return q, 0
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		switch resp.StatusCode {
		case http.StatusUnauthorized:
			q.Error = "Antigravity credentials expired; sign in again"
			q.FailureKind = "missing-credentials"
		case http.StatusTooManyRequests:
			q.Error = "Antigravity quota requests are rate limited; try again later"
		default:
			q.Error = "Antigravity quota service rejected the request"
		}
		return q, resp.StatusCode
	}
	q = parseAntigravityAPIQuota(io.LimitReader(resp.Body, 1<<20))
	return q, resp.StatusCode
}

func parseAntigravityAPIQuota(r io.Reader) AccountQuota {
	q := AccountQuota{Provider: "antigravity", Status: "unavailable", Error: "Antigravity returned no usable quota buckets", UpdatedAt: time.Now().UnixMilli()}
	var payload struct {
		Summary struct {
			Groups []struct {
				Name    string `json:"displayName"`
				Buckets []struct {
					ID        string          `json:"bucketId"`
					Name      string          `json:"displayName"`
					Window    string          `json:"refreshWindowLabel"`
					Remaining json.RawMessage `json:"remainingFraction"`
					Reset     string          `json:"resetTime"`
					Disabled  bool            `json:"disabled"`
				} `json:"buckets"`
			} `json:"groups"`
		} `json:"quotaSummary"`
	}
	if json.NewDecoder(r).Decode(&payload) != nil {
		return q
	}
	for _, group := range payload.Summary.Groups {
		for _, b := range group.Buckets {
			fraction := float64(0) // An omitted proto3 fraction means exhausted.
			if len(b.Remaining) > 0 && (bytes.Equal(b.Remaining, []byte("null")) || json.Unmarshal(b.Remaining, &fraction) != nil) {
				continue
			}
			if b.ID == "" || b.Disabled || fraction < 0 || fraction > 1 {
				continue
			}
			minutes := 0
			switch b.Window {
			case "5h":
				minutes = 300
			case "weekly":
				minutes = 10080
			default:
				continue
			}
			remaining := math.Round(fraction*1000) / 10
			reset := int64(0)
			if t, err := time.Parse(time.RFC3339, b.Reset); err == nil && t.Unix() > 0 {
				reset = t.UnixMilli()
			}
			q.Buckets = append(q.Buckets, RateLimitBucket{ID: b.ID, Name: group.Name + " (" + b.Window + ")", Group: group.Name, WindowName: b.Name, UsedPercent: 100 - remaining, RemainingPercent: remaining, WindowMinutes: minutes, ResetsAt: reset})
			w := &RateLimitWindow{UsedPercent: 100 - remaining, RemainingPercent: remaining, WindowMinutes: minutes, ResetsAt: reset}
			if minutes == 300 && (q.SessionWindow == nil || w.UsedPercent > q.SessionWindow.UsedPercent) {
				q.SessionWindow = w
			}
			if minutes == 10080 && (q.WeeklyWindow == nil || w.UsedPercent > q.WeeklyWindow.UsedPercent) {
				q.WeeklyWindow = w
			}
		}
	}
	if len(q.Buckets) > 0 {
		q.Status = "ok"
		q.Error = ""
	}
	return q
}

func (s *Service) fetchSavedAntigravityQuota(ctx context.Context, acc accounts.Account, raw []byte) AccountQuota {
	meta := providers.ReadAntigravityIdentityFromBytes(raw)
	if acc.Email == "" || !strings.EqualFold(meta.Email, acc.Email) {
		return AccountQuota{AccountID: acc.ID, Provider: "antigravity", DisplayName: acc.DisplayName, Email: acc.Email, IsDefault: acc.IsActive, Status: "unavailable", Error: "Saved Antigravity login does not match this account", UpdatedAt: time.Now().UnixMilli()}
	}
	q, status := s.requestAntigravityQuota(ctx, raw)
	if status == http.StatusUnauthorized {
		refreshed, err := s.refreshSavedAntigravityLogin(ctx, acc, raw)
		if err == nil {
			raw = refreshed
			q, _ = s.requestAntigravityQuota(ctx, raw)
		} else {
			q.Error = err.Error()
		}
	}
	q.AccountID = acc.ID
	q.DisplayName = acc.DisplayName
	q.Email = acc.Email
	q.IsDefault = acc.IsActive
	q.PlanLabel = acc.PlanLabel
	s.fillAntigravityPlan(ctx, acc, raw, &q)
	if q.Status == "ok" {
		if data, err := json.Marshal(q); err == nil {
			_ = providers.AtomicAntigravityFile(filepath.Join(acc.HomePath, "quota.json"), data)
		}
	} else {
		var cached AccountQuota
		data, err := os.ReadFile(filepath.Join(acc.HomePath, "quota.json"))
		if err == nil && json.Unmarshal(data, &cached) == nil && cached.Status == "ok" && cached.AccountID == acc.ID && acc.Email != "" && strings.EqualFold(cached.Email, acc.Email) {
			cached.DisplayName = acc.DisplayName
			cached.IsDefault = acc.IsActive
			cached.Cached = true
			cached.Error = q.Error
			cached.FailureKind = q.FailureKind
			if q.PlanLabel != "" {
				cached.PlanLabel = q.PlanLabel
				cached.PlanType = q.PlanType
			}
			return cached
		}
	}
	return q
}

// Let the installed CLI refresh its own OAuth grant in a private file-only home.
// Neither the native credential store nor the selected login is written.
func (s *Service) refreshSavedAntigravityLogin(ctx context.Context, acc accounts.Account, before []byte) ([]byte, error) {
	providers.AntigravityKeyringMu.Lock()
	defer providers.AntigravityKeyringMu.Unlock()
	current, err := accounts.ReadSavedAntigravityCredential(acc.HomePath)
	if err != nil {
		return nil, errors.New("Could not read saved Antigravity login")
	}
	if !bytes.Equal(current, before) {
		return current, nil
	}
	credential, err := providers.ParseAntigravityCredential(before)
	if err != nil || credential.RefreshToken == "" {
		return nil, errors.New("Antigravity login cannot be refreshed; sign in again")
	}
	cli, err := exec.LookPath("agy")
	if err != nil {
		return nil, errors.New("Install agy to refresh expired Antigravity credentials")
	}
	home, err := os.MkdirTemp("", "tako-agy-refresh-")
	if err != nil {
		return nil, errors.New("Could not prepare Antigravity token refresh")
	}
	defer os.RemoveAll(home)
	if err = securestore.PrivateDir(home); err != nil {
		return nil, errors.New("Could not protect Antigravity token refresh")
	}
	store := providers.NewAntigravityCredentialStore(home)
	store.FileOnly = true
	store.UnifiedEnabled = credential.Unified
	initial, err := store.Read()
	if err != nil {
		return nil, errors.New("Could not initialize isolated Antigravity login")
	}
	if err = store.CompareAndSwap(before, initial); err != nil {
		return nil, errors.New("Could not initialize isolated Antigravity login")
	}
	env := []string{}
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		switch strings.ToUpper(key) {
		case "HOME", "USERPROFILE", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "AGY_CLI_TOKEN_SEEDED", "AGY_CLI_DISABLE_AUTO_UPDATE", "AGY_UNIFIED_LOGIN":
			continue
		}
		env = append(env, entry)
	}
	unified := "false"
	if credential.Unified {
		unified = "true"
	}
	env = append(env, "HOME="+home, "USERPROFILE="+home, "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true", "AGY_CLI_DISABLE_AUTO_UPDATE=true", "AGY_UNIFIED_LOGIN="+unified)
	cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	versionCmd := config.HideWindow(exec.CommandContext(cctx, cli, "--version"))
	versionCmd.Env = env
	output, err := boundedAntigravityOutput(versionCmd)
	version := regexp.MustCompile(`\d+\.\d+\.\d+`).FindString(string(output))
	args, ok := antigravityUsageArguments(version)
	if err != nil || !ok || args[0] != "usage" {
		return nil, errors.New("Update agy to 1.5.22 or newer to refresh saved logins")
	}
	result, email := s.runAntigravityUsageProbe(cctx, cli, env)
	if result.Status != "ok" || (email != "" && !strings.EqualFold(email, acc.Email)) {
		return nil, errors.New("Could not refresh saved Antigravity login; sign in again")
	}
	after, err := store.Read()
	if err != nil {
		return nil, errors.New("Could not read refreshed Antigravity credentials")
	}
	meta := providers.ReadAntigravityIdentityFromBytes(after.Raw)
	if acc.Email == "" || !strings.EqualFold(meta.Email, acc.Email) {
		return nil, errors.New("Antigravity refresh returned a different account")
	}
	// Preserve a concurrent writer's credentials instead of overwriting them.
	latest, err := accounts.ReadSavedAntigravityCredential(acc.HomePath)
	if err != nil {
		return nil, errors.New("Could not verify saved Antigravity login")
	}
	if !bytes.Equal(latest, before) {
		return latest, nil
	}
	if err = accounts.SaveAntigravityCredential(acc.HomePath, after.Raw); err != nil {
		return nil, errors.New("Could not preserve refreshed Antigravity credentials")
	}
	return after.Raw, nil
}
