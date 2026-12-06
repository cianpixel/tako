package providers

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// AntigravityPlanMetadata caches public subscription metadata, never credentials.
type AntigravityPlanMetadata struct {
	Email string `json:"email"`
	Label string `json:"label"`
	Type  string `json:"type"`
}

func ReadAntigravityPlan(home, email string) AntigravityPlanMetadata {
	var plan AntigravityPlanMetadata
	raw, err := os.ReadFile(filepath.Join(home, "tako-plan.json"))
	if err != nil || json.Unmarshal(raw, &plan) != nil || email == "" || !strings.EqualFold(plan.Email, email) {
		return AntigravityPlanMetadata{}
	}
	return plan
}

func SaveAntigravityPlan(home string, plan AntigravityPlanMetadata) {
	if home == "" || plan.Email == "" || plan.Label == "" {
		return
	}
	raw, err := json.Marshal(plan)
	if err == nil {
		_ = os.WriteFile(filepath.Join(home, "tako-plan.json"), raw, 0o600)
	}
}
