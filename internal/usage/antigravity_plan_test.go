package usage

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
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
