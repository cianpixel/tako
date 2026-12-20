package usage

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/providers"
)

func TestParseAntigravityPlan(t *testing.T) {
	for _, tc := range []struct{ name, payload, label, kind string }{
		{"paid overrides free", `{"currentTier":{"id":"free-tier","name":"Antigravity"},"paidTier":{"id":"g1-pro-tier","name":"Google AI Pro"}}`, "Google AI Pro", "g1-pro-tier"},
		{"starter", `{"paidTier":{"id":"free-tier","name":"Antigravity Starter Quota"}}`, "Antigravity Starter Quota", "free-tier"},
		{"free fallback", `{"currentTier":{"id":"free-tier","name":"Antigravity"}}`, "Free", "free-tier"},
		{"ultra without name", `{"paidTier":{"id":"g1-ultra-tier"}}`, "Google AI Ultra", "g1-ultra-tier"},
		{"future tier", `{"paidTier":{"id":"future-tier","name":"Future Plan"}}`, "Future Plan", "future-tier"},
		{"missing entitlement", `{"allowedTiers":[{"id":"standard-tier"}]}`, "", ""},
		{"invalid", `not json`, "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			label, kind := parseAntigravityPlan(strings.NewReader(tc.payload))
			if label != tc.label || kind != tc.kind {
				t.Fatalf("got (%q, %q), want (%q, %q)", label, kind, tc.label, tc.kind)
			}
		})
	}
}

func TestSavedAntigravityPlanWithoutQuota(t *testing.T) {
	home := t.TempDir()
	calls := 0
	s := &Service{httpCli: &http.Client{Transport: planRoundTripper(func(r *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{"paidTier":{"id":"g1-pro-tier","name":"Google AI Pro"}}`))}, nil
	})}}
	acc := accounts.Account{HomePath: home, Email: "saved@example.com"}
	raw := []byte(`{"token":{"access_token":"saved-token"},"id_token_email":"saved@example.com"}`)
	q := AccountQuota{Status: "unavailable"}
	s.fillAntigravityPlan(context.Background(), acc, raw, &q)
	if q.PlanLabel != "Google AI Pro" || q.PlanType != "g1-pro-tier" || q.Status != "unavailable" {
		t.Fatalf("subscription should be independent of quota: %+v", q)
	}
	if got := providers.ReadAntigravityPlan(home, acc.Email); got.Label != q.PlanLabel {
		t.Fatal("subscription was not persisted for the saved account")
	}
	s.fillAntigravityPlan(context.Background(), acc, raw, &q)
	acc.Email = "other@example.com"
	s.fillAntigravityPlan(context.Background(), acc, raw, &AccountQuota{})
	if calls != 1 {
		t.Fatal("lookup should skip known plans and mismatched identities")
	}
}

type planRoundTripper func(*http.Request) (*http.Response, error)

func (f planRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestFetchAntigravityPlan(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusUnauthorized} {
		s := &Service{httpCli: &http.Client{Transport: planRoundTripper(func(r *http.Request) (*http.Response, error) {
			if r.URL.String() != antigravityPlanURL || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer test-token" {
				t.Fatal("unexpected plan request")
			}
			body, _ := io.ReadAll(r.Body)
			if !strings.Contains(string(body), `"ideType":"ANTIGRAVITY"`) {
				t.Fatal("missing Antigravity client metadata")
			}
			return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(`{"paidTier":{"id":"g1-pro-tier","name":"Google AI Pro"}}`))}, nil
		})}}
		label, _ := s.fetchAntigravityPlan(context.Background(), []byte(`{"token":{"access_token":"test-token"}}`))
		if status == http.StatusOK && label != "Google AI Pro" || status != http.StatusOK && label != "" {
			t.Fatalf("status %d: unexpected label %q", status, label)
		}
	}
}

func TestFetchUnifiedAntigravityPlan(t *testing.T) {
	for _, tc := range []struct{ payload, label, tier string }{
		{`{"licenses":[{"userTier":"g1-pro-tier","tierDisplayName":"Google AI Pro","upgradeSubscription":{"text":"Upgrade to Google AI Ultra"}}]}`, "Google AI Pro", "g1-pro-tier"},
		{`{"licenses":[{"userTier":"g1-ultra-tier","tierDisplayName":"Google AI Ultra"}]}`, "Google AI Ultra", "g1-ultra-tier"},
		{`{"licenses":[{"userTier":"free-tier","tierDisplayName":"Antigravity Starter Quota"}]}`, "Antigravity Starter Quota", "free-tier"},
		{`{"licenses":[]}`, "", ""},
		{`{"allowedTiers":[{"id":"standard-tier"}]}`, "", ""},
		{`invalid`, "", ""},
	} {
		s := &Service{httpCli: &http.Client{Transport: planRoundTripper(func(r *http.Request) (*http.Response, error) {
			if r.URL.String() != antigravityLicensesURL || r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer test-token" {
				t.Fatal("unified credentials must use AI Code licenses")
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(tc.payload))}, nil
		})}}
		label, tier := s.fetchAntigravityPlan(context.Background(), []byte(`{"unified":true,"token":{"access_token":"test-token"}}`))
		if label != tc.label || tier != tc.tier {
			t.Fatalf("got %q %q, want %q %q", label, tier, tc.label, tc.tier)
		}
	}
}
