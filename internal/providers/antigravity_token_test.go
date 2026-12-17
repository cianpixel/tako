package providers

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestCompactAntigravityTokenPreservesSession(t *testing.T) {
	for _, unified := range []bool{false, true} {
		original := map[string]any{
			"token":       map[string]any{"access_token": "access", "refresh_token": "refresh", "expiry": "2026-12-17T20:00:00Z"},
			"auth_method": "consumer", "id_token_email": "account@example.com",
			"id_token": strings.Repeat("large-unused-claim", 300),
		}
		if unified {
			original["unified"] = true
		}
		raw, _ := json.Marshal(original)
		compact := CompactAntigravityKeyringToken(raw)
		var restored map[string]any
		if err := json.Unmarshal(compact, &restored); err != nil {
			t.Fatal(err)
		}
		if len(compact) > 2560 {
			t.Fatal("credential exceeds Windows keyring limit")
		}
		if got, _ := restored["unified"].(bool); got != unified {
			t.Fatal("unified session discriminator lost")
		}
		if restored["token"].(map[string]any)["refresh_token"] != "refresh" {
			t.Fatal("refresh token lost")
		}
		if ReadAntigravityIdentityFromBytes(compact).Email != "account@example.com" {
			t.Fatal("identity lost")
		}
	}
}
