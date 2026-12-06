package providers

import "testing"

func TestAntigravityPlanIsScopedToIdentity(t *testing.T) {
	home := t.TempDir()
	SaveAntigravityPlan(home, AntigravityPlanMetadata{Email: "a@example.com", Label: "Google AI Pro", Type: "g1-pro-tier"})
	if got := ReadAntigravityPlan(home, "A@example.com"); got.Label != "Google AI Pro" {
		t.Fatalf("matching account lost plan: %+v", got)
	}
	for _, email := range []string{"b@example.com", ""} {
		if got := ReadAntigravityPlan(home, email); got.Label != "" {
			t.Fatalf("plan leaked to %q", email)
		}
	}
}
