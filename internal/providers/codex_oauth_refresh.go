package providers

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	defaultCodexOAuthTokenURL = "https://auth.openai.com/oauth/token"
	defaultCodexOAuthClientID = "app_EMoamEEZ73f0CkXaXp7hrann"
	codexRefreshLeeway        = 5 * time.Minute
)

var (
	// Overridable in tests.
	codexOAuthTokenURL = defaultCodexOAuthTokenURL

	codexRefreshLocksMu sync.Mutex
	codexRefreshLocks   = map[string]*sync.Mutex{}
)

func lockForCodexHome(codexHome string) *sync.Mutex {
	key := strings.ToLower(filepath.Clean(strings.TrimSpace(codexHome)))
	codexRefreshLocksMu.Lock()
	defer codexRefreshLocksMu.Unlock()
	m, ok := codexRefreshLocks[key]
	if !ok {
		m = &sync.Mutex{}
		codexRefreshLocks[key] = m
	}
	return m
}

// CodexAuthTokens holds the active OAuth token fields read from CODEX_HOME/auth.json.
type CodexAuthTokens struct {
	AccessToken  string
	RefreshToken string
	IDToken      string
	AccountID    string
	ClientID     string
	ExpiresAt    time.Time
}

// ReadCodexAuthTokens parses the OAuth token section of CODEX_HOME/auth.json.
func ReadCodexAuthTokens(codexHome string) (*CodexAuthTokens, error) {
	if strings.TrimSpace(codexHome) == "" {
		return nil, errors.New("empty CODEX_HOME")
	}
	b, err := os.ReadFile(filepath.Join(codexHome, "auth.json"))
	if err != nil {
		return nil, err
	}
	var raw map[string]any
	if err := json.Unmarshal(b, &raw); err != nil {
		return nil, err
	}
	tokensMap, _ := raw["tokens"].(map[string]any)
	if tokensMap == nil {
		return nil, errors.New("no oauth tokens in auth.json")
	}
	tok := &CodexAuthTokens{
		AccessToken:  strings.TrimSpace(readStrClaim(tokensMap, "access_token")),
		RefreshToken: strings.TrimSpace(readStrClaim(tokensMap, "refresh_token")),
		IDToken:      strings.TrimSpace(readStrClaim(tokensMap, "id_token")),
		AccountID:    strings.TrimSpace(readStrClaim(tokensMap, "account_id")),
	}
	if tok.AccessToken != "" {
		tok.ExpiresAt, tok.ClientID = parseJWTExpiryAndClientID(tok.AccessToken)
	}
	return tok, nil
}

// IsExpired reports whether the access token is expired or within the refresh leeway.
func (t *CodexAuthTokens) IsExpired(now time.Time) bool {
	if t == nil || t.AccessToken == "" {
		return true
	}
	if t.ExpiresAt.IsZero() {
		return false
	}
	return !now.Add(codexRefreshLeeway).Before(t.ExpiresAt)
}

func parseJWTExpiryAndClientID(jwt string) (time.Time, string) {
	parts := strings.Split(jwt, ".")
	if len(parts) < 2 {
		return time.Time{}, ""
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return time.Time{}, ""
	}
	var payload map[string]any
	if err := json.Unmarshal(payloadBytes, &payload); err != nil {
		return time.Time{}, ""
	}
	var expTime time.Time
	switch v := payload["exp"].(type) {
	case float64:
		if v > 0 {
			expTime = time.Unix(int64(v), 0).UTC()
		}
	case json.Number:
		if n, err := v.Int64(); err == nil && n > 0 {
			expTime = time.Unix(n, 0).UTC()
		}
	}
	clientID := strings.TrimSpace(readStrClaim(payload, "client_id"))
	return expTime, clientID
}

// RefreshCodexOAuthToken exchanges the refresh_token in CODEX_HOME/auth.json for a fresh
// access_token (+ rotated refresh_token) and persists it atomically back to auth.json,
// preserving all unrelated fields.
//
// If force is false and the access_token is still valid beyond the leeway window, it returns
// the existing token without making a network call.
// If prevAccessToken is non-empty and another caller already updated auth.json to a different
// non-expired access_token while waiting for the per-home lock, it returns that updated token
// without double-spending the rotating refresh_token.
func RefreshCodexOAuthToken(ctx context.Context, httpCli *http.Client, codexHome string, prevAccessToken string, force bool) (*CodexAuthTokens, bool, error) {
	if strings.TrimSpace(codexHome) == "" {
		return nil, false, errors.New("missing CODEX_HOME")
	}
	mu := lockForCodexHome(codexHome)
	mu.Lock()
	defer mu.Unlock()

	authPath := filepath.Join(codexHome, "auth.json")
	b, err := os.ReadFile(authPath)
	if err != nil {
		return nil, false, err
	}
	var raw map[string]any
	if err := json.Unmarshal(b, &raw); err != nil {
		return nil, false, fmt.Errorf("invalid auth.json: %w", err)
	}
	tokensMap, _ := raw["tokens"].(map[string]any)
	if tokensMap == nil {
		return nil, false, errors.New("no oauth tokens in auth.json")
	}
	currentAccess := strings.TrimSpace(readStrClaim(tokensMap, "access_token"))
	refreshTok := strings.TrimSpace(readStrClaim(tokensMap, "refresh_token"))
	accountID := strings.TrimSpace(readStrClaim(tokensMap, "account_id"))
	idTok := strings.TrimSpace(readStrClaim(tokensMap, "id_token"))
	expAt, clientID := parseJWTExpiryAndClientID(currentAccess)

	current := &CodexAuthTokens{
		AccessToken:  currentAccess,
		RefreshToken: refreshTok,
		IDToken:      idTok,
		AccountID:    accountID,
		ClientID:     clientID,
		ExpiresAt:    expAt,
	}

	now := time.Now().UTC()
	// Another caller already refreshed auth.json while we were waiting on the lock.
	if prevAccessToken != "" && currentAccess != "" && currentAccess != prevAccessToken && !current.IsExpired(now) {
		return current, true, nil
	}
	if !force && !current.IsExpired(now) {
		return current, false, nil
	}
	if refreshTok == "" {
		return current, false, errors.New("no refresh_token available in auth.json")
	}

	if clientID == "" {
		clientID = defaultCodexOAuthClientID
	}
	reqBody, err := json.Marshal(map[string]string{
		"client_id":     clientID,
		"grant_type":    "refresh_token",
		"refresh_token": refreshTok,
		"scope":         "openid profile email",
	})
	if err != nil {
		return current, false, err
	}

	if httpCli == nil {
		httpCli = &http.Client{Timeout: 10 * time.Second}
	}
	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, codexOAuthTokenURL, bytes.NewReader(reqBody))
	if err != nil {
		return current, false, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "codex-cli")

	resp, err := httpCli.Do(req)
	if err != nil {
		return current, false, err
	}
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return current, false, err
	}
	if resp.StatusCode != http.StatusOK {
		var errPayload struct {
			Error            any    `json:"error"`
			ErrorDescription string `json:"error_description"`
		}
		_ = json.Unmarshal(respBytes, &errPayload)
		detail := strings.TrimSpace(errPayload.ErrorDescription)
		if detail == "" {
			switch e := errPayload.Error.(type) {
			case string:
				detail = e
			case map[string]any:
				if code, ok := e["code"].(string); ok && code != "" {
					detail = code
				} else if msg, ok := e["message"].(string); ok && msg != "" {
					detail = msg
				}
			}
		}
		if detail != "" {
			return current, false, fmt.Errorf("oauth refresh HTTP %d (%s)", resp.StatusCode, detail)
		}
		return current, false, fmt.Errorf("oauth refresh HTTP %d", resp.StatusCode)
	}

	var refreshed struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		IDToken      string `json:"id_token"`
	}
	if err := json.Unmarshal(respBytes, &refreshed); err != nil {
		return current, false, fmt.Errorf("parse oauth refresh response: %w", err)
	}
	refreshed.AccessToken = strings.TrimSpace(refreshed.AccessToken)
	refreshed.RefreshToken = strings.TrimSpace(refreshed.RefreshToken)
	refreshed.IDToken = strings.TrimSpace(refreshed.IDToken)
	if refreshed.AccessToken == "" {
		return current, false, errors.New("oauth refresh returned empty access_token")
	}

	// Update tokens in place, preserving all other keys in auth.json.
	tokensMap["access_token"] = refreshed.AccessToken
	if refreshed.RefreshToken != "" {
		tokensMap["refresh_token"] = refreshed.RefreshToken
	}
	if refreshed.IDToken != "" {
		tokensMap["id_token"] = refreshed.IDToken
	}
	raw["tokens"] = tokensMap
	raw["last_refresh"] = time.Now().UTC().Format(time.RFC3339Nano)

	outBytes, err := json.MarshalIndent(raw, "", "  ")
	if err != nil {
		return current, false, err
	}
	outBytes = append(outBytes, '\n')

	if err := writeFileAtomic(authPath, outBytes, 0o600); err != nil {
		return current, false, fmt.Errorf("persist refreshed auth.json: %w", err)
	}

	newExp, newClientID := parseJWTExpiryAndClientID(refreshed.AccessToken)
	next := &CodexAuthTokens{
		AccessToken:  refreshed.AccessToken,
		RefreshToken: refreshed.RefreshToken,
		IDToken:      refreshed.IDToken,
		AccountID:    accountID,
		ClientID:     newClientID,
		ExpiresAt:    newExp,
	}
	if next.RefreshToken == "" {
		next.RefreshToken = refreshTok
	}
	if next.IDToken == "" {
		next.IDToken = idTok
	}
	return next, true, nil
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".auth-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(perm); err != nil {
		// On Windows chmod may be a no-op; ignore non-fatal errors only if needed.
		_ = err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		// Windows os.Rename replaces existing files on modern Go, but fall back cleanly if locked.
		if writeErr := os.WriteFile(path, data, perm); writeErr != nil {
			return err
		}
		_ = os.Remove(tmpPath)
		cleanup = false
		return nil
	}
	cleanup = false
	return nil
}
