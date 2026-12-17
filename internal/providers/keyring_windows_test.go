//go:build windows

package providers

import "testing"

func TestAntigravityKeyringSlotSurvivesCompaction(t *testing.T) {
	for _, tc := range []struct{ raw, want string }{
		{`{"token":{"access_token":"test"},"unified":true}`, "antigravity-unified"},
		{`{"token":{"access_token":"test"},"auth_method":"consumer"}`, "antigravity"},
		{`{"token":{"access_token":"test"},"unified":false}`, "antigravity"},
	} {
		if got := antigravityKeyringName(CompactAntigravityKeyringToken([]byte(tc.raw))); got != tc.want {
			t.Fatalf("credential routed to %s, want %s", got, tc.want)
		}
	}
}
