package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"
)

func TestActivityMarksMergeAcrossClients(t *testing.T) {
	ts, auth, _, cleanup := setupTestServer(t)
	defer cleanup()
	request := func(method, body string) *http.Response {
		t.Helper()
		req, err := http.NewRequest(method, ts.URL+"/api/v1/activity/marks", bytes.NewBufferString(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+auth.LocalToken())
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	for _, patch := range []string{`{"terminal:a":{"read":true}}`, `{"terminal:b":{"cleared":true}}`, `{"terminal:a":{"cleared":true}}`} {
		res := request(http.MethodPatch, patch)
		if res.StatusCode != http.StatusOK {
			t.Fatalf("patch status %d", res.StatusCode)
		}
		res.Body.Close()
	}
	res := request(http.MethodGet, "")
	defer res.Body.Close()
	var result struct {
		Marks map[string]map[string]bool `json:"marks"`
	}
	if err := json.NewDecoder(res.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if !result.Marks["terminal:a"]["read"] || !result.Marks["terminal:a"]["cleared"] || !result.Marks["terminal:b"]["cleared"] {
		t.Fatalf("lost marks: %#v", result.Marks)
	}
	invalid := request(http.MethodPatch, `{"terminal:a":{"read":null}}`)
	defer invalid.Body.Close()
	if invalid.StatusCode != http.StatusBadRequest {
		t.Fatalf("invalid mark returned %d", invalid.StatusCode)
	}
}
