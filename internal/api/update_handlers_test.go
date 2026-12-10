package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCheckLatestRelease(t *testing.T) {
	tests := []struct {
		name                 string
		status               int
		body                 string
		available, wantError bool
		latest               string
	}{
		{"newer", 200, `{"tag_name":"v1.10.0"}`, true, false, "1.10.0"},
		{"same", 200, `{"tag_name":"1.2.3"}`, false, false, "1.2.3"},
		{"older", 200, `{"tag_name":"v1.1.99"}`, false, false, "1.1.99"},
		{"no release", 404, ``, false, false, ""},
		{"rate limited", 403, ``, false, true, ""},
		{"invalid tag", 200, `{"tag_name":"nightly"}`, false, true, ""},
		{"prerelease", 200, `{"tag_name":"v2.0.0","prerelease":true}`, false, true, ""},
		{"malformed", 200, `{`, false, true, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tt.status)
				_, _ = w.Write([]byte(tt.body))
			}))
			defer server.Close()
			got, err := checkLatestRelease(context.Background(), server.Client(), server.URL, "1.2.3")
			if (err != nil) != tt.wantError || got.Available != tt.available || got.LatestVersion != tt.latest {
				t.Fatalf("got %+v, err %v", got, err)
			}
		})
	}
}
