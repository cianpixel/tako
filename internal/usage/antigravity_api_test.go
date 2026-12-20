package usage

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/providers"
)

const apiQuotaFixture = `{"quotaSummary":{"groups":[{"displayName":"Gemini Models","buckets":[{"bucketId":"gemini-5h","displayName":"Five Hour Limit Remaining","refreshWindowLabel":"5h","remainingFraction":0.78,"resetTime":"2026-12-20T16:58:17Z"},{"bucketId":"gemini-weekly","refreshWindowLabel":"weekly","remainingFraction":0.42}]},{"displayName":"Claude and GPT models","buckets":[{"bucketId":"3p-5h","refreshWindowLabel":"5h","remainingFraction":1},{"bucketId":"3p-weekly","refreshWindowLabel":"weekly"}]}]}}`

func TestParseAntigravityAPIQuota(t *testing.T) {
	q := parseAntigravityAPIQuota(strings.NewReader(apiQuotaFixture))
	if q.Status != "ok" || len(q.Buckets) != 4 || q.SessionWindow.RemainingPercent != 78 || q.WeeklyWindow.RemainingPercent != 0 || q.Buckets[0].ResetsAt == 0 || q.Buckets[2].ResetsAt != 0 {
		t.Fatalf("incorrect quota: %+v", q)
	}
	for _, payload := range []string{`{}`, `invalid`, `{"buckets":[{"remainingFraction":1}]}`, `{"quotaSummary":{"groups":[{"buckets":[{"bucketId":"bad","refreshWindowLabel":"5h","remainingFraction":null},{"bucketId":"bad","refreshWindowLabel":"weekly","remainingFraction":2}]}]}}`} {
		if q := parseAntigravityAPIQuota(strings.NewReader(payload)); q.Status == "ok" {
			t.Fatal("invalid or placeholder quota accepted")
		}
	}
}

func TestInactiveAntigravityUsesSavedToken(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("DPAPI fixture")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "true")
	t.Setenv("AGY_UNIFIED_LOGIN", "true")
	store := providers.NewAntigravityCredentialStore(home)
	active := []byte(`{"unified":true,"token":{"access_token":"native-access","refresh_token":"native-refresh"},"id_token_email":"native@example.com"}`)
	before, _ := store.Read()
	if err := store.CompareAndSwap(active, before); err != nil {
		t.Fatal(err)
	}
	saved := []byte(`{"unified":true,"token":{"access_token":"saved-access","refresh_token":"saved-refresh"},"id_token_email":"saved@example.com"}`)
	acc := accounts.Account{ID: "saved", Email: "saved@example.com", HomePath: filepath.Join(home, "saved"), DisplayName: "Saved"}
	if err := accounts.SaveAntigravityCredential(acc.HomePath, saved); err != nil {
		t.Fatal(err)
	}
	quotaCalls := 0
	s := &Service{httpCli: &http.Client{Transport: planRoundTripper(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "Bearer saved-access" {
			t.Fatal("wrong account token")
		}
		payload := `{"licenses":[{"userTier":"g1-pro-tier","tierDisplayName":"Google AI Pro"}]}`
		if r.URL.String() == antigravityQuotaURL {
			quotaCalls++
			payload = apiQuotaFixture
		} else if r.URL.String() != antigravityLicensesURL {
			t.Fatal("unexpected endpoint")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(payload))}, nil
	})}}
	q := s.fetchAntigravityAccountQuota(context.Background(), acc)
	if q.Status != "ok" || q.Cached || q.IsDefault || len(q.Buckets) != 4 || q.PlanLabel != "Google AI Pro" || quotaCalls != 1 {
		t.Fatalf("inactive quota: %+v", q)
	}
	after, _ := store.Read()
	if !bytes.Equal(after.Raw, active) {
		t.Fatal("native login changed")
	}
	data, err := os.ReadFile(filepath.Join(acc.HomePath, "quota.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cached AccountQuota
	if json.Unmarshal(data, &cached) != nil || cached.AccountID != acc.ID {
		t.Fatal("missing account quota cache")
	}
	s.httpCli = &http.Client{Transport: planRoundTripper(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 429, Body: io.NopCloser(strings.NewReader(`{}`))}, nil
	})}
	q = s.fetchAntigravityAccountQuota(context.Background(), acc)
	if !q.Cached || q.Error == "" || len(q.Buckets) != 4 {
		t.Fatal("failed request lost cached quota")
	}
	acc.Email = "other@example.com"
	q = s.fetchAntigravityAccountQuota(context.Background(), acc)
	if q.Cached {
		t.Fatal("cache leaked between identities")
	}
}

func TestSavedAntigravityRefreshKeepsNativeLogin(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("DPAPI fixture")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "true")
	t.Setenv("AGY_UNIFIED_LOGIN", "true")
	t.Setenv("TAKO_AGY_TEST_HELPER", "1")
	t.Setenv("TAKO_AGY_TEST_REFRESH", "1")
	bin := filepath.Join(home, "bin")
	if err := os.Mkdir(bin, 0700); err != nil {
		t.Fatal(err)
	}
	exe, _ := os.Executable()
	if err := os.Link(exe, filepath.Join(bin, "agy.exe")); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	store := providers.NewAntigravityCredentialStore(home)
	active := []byte(`{"unified":true,"token":{"access_token":"native-access","refresh_token":"native-refresh"},"id_token_email":"native@example.com"}`)
	before, _ := store.Read()
	if err := store.CompareAndSwap(active, before); err != nil {
		t.Fatal(err)
	}
	saved := []byte(`{"unified":true,"token":{"access_token":"expired-access","refresh_token":"saved-refresh"},"id_token_email":"account@example.com","future_field":"preserve"}`)
	acc := accounts.Account{ID: "saved", Email: "account@example.com", HomePath: filepath.Join(home, "saved")}
	if err := accounts.SaveAntigravityCredential(acc.HomePath, saved); err != nil {
		t.Fatal(err)
	}
	calls := 0
	s := &Service{httpCli: &http.Client{Transport: planRoundTripper(func(r *http.Request) (*http.Response, error) {
		status := 200
		payload := `{"licenses":[]}`
		if r.URL.String() == antigravityQuotaURL {
			calls++
			if r.Header.Get("Authorization") == "Bearer expired-access" {
				status = 401
				payload = `{}`
			} else if r.Header.Get("Authorization") == "Bearer refreshed-test-access" {
				payload = apiQuotaFixture
			} else {
				t.Fatal("unexpected access token")
			}
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(payload))}, nil
	})}}
	q := s.fetchAntigravityAccountQuota(context.Background(), acc)
	if q.Status != "ok" || q.Cached || calls != 2 {
		t.Fatalf("refresh did not retry quota: %+v calls=%d", q, calls)
	}
	after, _ := store.Read()
	if !bytes.Equal(after.Raw, active) {
		t.Fatal("refresh changed native login")
	}
	updated, err := accounts.ReadSavedAntigravityCredential(acc.HomePath)
	if err != nil || !bytes.Contains(updated, []byte("refreshed-test-access")) || !bytes.Contains(updated, []byte("future_field")) {
		t.Fatal("refreshed snapshot was not preserved")
	}
}
