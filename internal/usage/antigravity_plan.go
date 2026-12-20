package usage

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/providers"
)

const antigravityPlanURL = "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist"
const antigravityLicensesURL = "https://aicode.googleapis.com/v1alpha:fetchLicenses"

// fetchAntigravityPlan uses the credential refreshed by the CLI's usage probe.
// Plan lookup is optional: a failure must not hide a valid quota result.
func (s *Service) fetchAntigravityPlan(ctx context.Context, rawToken []byte) (string, string) {
	if s.httpCli == nil {
		return "", ""
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	credential, err := providers.ParseAntigravityCredential(rawToken)
	if err != nil {
		return "", ""
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, antigravityPlanURL,
		bytes.NewBufferString(`{"metadata":{"ideType":"ANTIGRAVITY"}}`))
	// Unified consumer sessions expose their subscription through AI Code.
	// The legacy endpoint returns no current/paid tier for these credentials.
	if credential.Unified {
		req, err = http.NewRequestWithContext(ctx, http.MethodGet, antigravityLicensesURL, nil)
	}
	if err != nil {
		return "", ""
	}
	req.Header.Set("Authorization", "Bearer "+credential.AccessToken)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "antigravity")
	resp, err := s.httpCli.Do(req)
	if err != nil {
		return "", ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", ""
	}
	if credential.Unified {
		return parseAntigravityLicenses(io.LimitReader(resp.Body, 1<<20))
	}
	return parseAntigravityPlan(io.LimitReader(resp.Body, 1<<20))
}

func parseAntigravityLicenses(r io.Reader) (string, string) {
	var payload struct {
		Licenses []struct {
			UserTier        string `json:"userTier"`
			TierDisplayName string `json:"tierDisplayName"`
		} `json:"licenses"`
	}
	if json.NewDecoder(r).Decode(&payload) != nil {
		return "", ""
	}
	for _, license := range payload.Licenses {
		if id := strings.TrimSpace(license.UserTier); id != "" {
			label := strings.TrimSpace(license.TierDisplayName)
			if label == "" {
				label = id
			}
			return label, id
		}
	}
	return "", ""
}

// Subscription lookup can use a saved login without switching the native CLI
// account or requiring its quota command to succeed.
func (s *Service) fillAntigravityPlan(ctx context.Context, acc accounts.Account, raw []byte, q *AccountQuota) {
	if q.PlanLabel != "" || len(raw) == 0 {
		return
	}
	meta := providers.ReadAntigravityIdentityFromBytes(raw)
	if acc.Email == "" || !strings.EqualFold(meta.Email, acc.Email) {
		return
	}
	q.PlanLabel, q.PlanType = s.fetchAntigravityPlan(ctx, raw)
	providers.SaveAntigravityPlan(acc.HomePath, providers.AntigravityPlanMetadata{Email: acc.Email, Label: q.PlanLabel, Type: q.PlanType})
}

func parseAntigravityPlan(r io.Reader) (string, string) {
	type tier struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	var payload struct {
		PaidTier    tier `json:"paidTier"`
		CurrentTier tier `json:"currentTier"`
	}
	if json.NewDecoder(r).Decode(&payload) != nil {
		return "", ""
	}
	selected := payload.PaidTier
	if selected.ID == "" && selected.Name == "" {
		selected = payload.CurrentTier
	}
	label := strings.TrimSpace(selected.Name)
	if label == "" || label == "Antigravity" {
		switch selected.ID {
		case "free-tier":
			label = "Free"
		case "g1-pro-tier":
			label = "Google AI Pro"
		case "g1-ultra-tier":
			label = "Google AI Ultra"
		default:
			label = selected.ID
		}
	}
	return label, selected.ID
}
