package usage

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

const antigravityPlanURL = "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist"

// fetchAntigravityPlan uses the credential refreshed by the CLI's usage probe.
// Plan lookup is optional: a failure must not hide a valid quota result.
func (s *Service) fetchAntigravityPlan(ctx context.Context, rawToken []byte) (string, string) {
	var credential struct {
		Token struct {
			AccessToken string `json:"access_token"`
		} `json:"token"`
	}
	if json.Unmarshal(rawToken, &credential) != nil || credential.Token.AccessToken == "" {
		return "", ""
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, antigravityPlanURL,
		bytes.NewBufferString(`{"metadata":{"ideType":"ANTIGRAVITY"}}`))
	if err != nil {
		return "", ""
	}
	req.Header.Set("Authorization", "Bearer "+credential.Token.AccessToken)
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
	return parseAntigravityPlan(io.LimitReader(resp.Body, 1<<20))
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
