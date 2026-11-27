package providers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func makeTestJWT(t *testing.T, claims map[string]any) string {
	t.Helper()
	h := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","typ":"JWT"}`))
	pBytes, err := json.Marshal(claims)
	if err != nil {
		t.Fatal(err)
	}
	p := base64.RawURLEncoding.EncodeToString(pBytes)
	return h + "." + p + ".sig"
}

func TestRefreshCodexOAuthToken_RefreshesAndPreservesFields(t *testing.T) {
	dir := t.TempDir()
	expiredJWT := makeTestJWT(t, map[string]any{
		"exp":       time.Now().Add(-1 * time.Hour).Unix(),
		"client_id": "app_test_client",
	})
	freshJWT := makeTestJWT(t, map[string]any{
		"exp":       time.Now().Add(24 * time.Hour).Unix(),
		"client_id": "app_test_client",
	})

	initial := map[string]any{
		"auth_mode":      "chatgpt",
		"OPENAI_API_KEY": nil,
		"last_refresh":   "2026-01-01T00:00:00Z",
		"tokens": map[string]any{
			"access_token":     expiredJWT,
			"refresh_token":    "rt_old_123",
			"id_token":         "id_old",
			"account_id":       "acct_abc",
			"oauth_provenance": "codex",
		},
	}
	raw, _ := json.MarshalIndent(initial, "", "  ")
	authPath := filepath.Join(dir, "auth.json")
	if err := os.WriteFile(authPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}

	var gotReq map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&gotReq); err != nil {
			t.Errorf("decode request: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token":  freshJWT,
			"refresh_token": "rt_new_456",
			"id_token":      "id_new",
		})
	}))
	defer srv.Close()

	origURL := codexOAuthTokenURL
	codexOAuthTokenURL = srv.URL
	defer func() { codexOAuthTokenURL = origURL }()

	tok, refreshed, err := RefreshCodexOAuthToken(context.Background(), srv.Client(), dir, expiredJWT, false)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !refreshed {
		t.Fatalf("expected refreshed=true")
	}
	if tok.AccessToken != freshJWT || tok.RefreshToken != "rt_new_456" {
		t.Fatalf("unexpected returned token: %+v", tok)
	}
	if gotReq["client_id"] != "app_test_client" || gotReq["refresh_token"] != "rt_old_123" || gotReq["grant_type"] != "refresh_token" {
		t.Fatalf("unexpected oauth request: %+v", gotReq)
	}

	// Verify auth.json preserved unrelated fields and persisted rotated refresh token.
	updatedBytes, err := os.ReadFile(authPath)
	if err != nil {
		t.Fatal(err)
	}
	var updated map[string]any
	if err := json.Unmarshal(updatedBytes, &updated); err != nil {
		t.Fatal(err)
	}
	if updated["auth_mode"] != "chatgpt" {
		t.Fatalf("auth_mode lost: %v", updated["auth_mode"])
	}
	toks := updated["tokens"].(map[string]any)
	if toks["access_token"] != freshJWT || toks["refresh_token"] != "rt_new_456" || toks["id_token"] != "id_new" {
		t.Fatalf("tokens not updated: %+v", toks)
	}
	if toks["oauth_provenance"] != "codex" || toks["account_id"] != "acct_abc" {
		t.Fatalf("extra token fields lost: %+v", toks)
	}

	// Second call with force=false should skip network call since token is now fresh.
	tok2, refreshed2, err := RefreshCodexOAuthToken(context.Background(), srv.Client(), dir, "", false)
	if err != nil {
		t.Fatalf("unexpected error on second call: %v", err)
	}
	if refreshed2 {
		t.Fatalf("expected refreshed=false when token is still fresh")
	}
	if tok2.AccessToken != freshJWT {
		t.Fatalf("expected cached fresh token")
	}
}
