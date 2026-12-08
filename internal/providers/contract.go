package providers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

type CapabilityState string

const (
	CapSupported   CapabilityState = "supported"
	CapUnsupported CapabilityState = "unsupported"
	CapUnknown     CapabilityState = "unknown"
)

type Capabilities struct {
	AddAccount          CapabilityState `json:"addAccount"`
	ImportHome          CapabilityState `json:"importHome"`
	ParallelAccounts    CapabilityState `json:"parallelAccounts"`
	NativeHistoryRead   CapabilityState `json:"nativeHistoryRead"`
	NativeResume        CapabilityState `json:"nativeResume"`
	StructuredChat      CapabilityState `json:"structuredChat"`
	NativeFork          CapabilityState `json:"nativeFork"`
	ApprovalEvents      CapabilityState `json:"approvalEvents"`
	GlobalAccountSwitch CapabilityState `json:"globalAccountSwitch"`
}

type ProviderProbe struct {
	ID           string       `json:"id"`
	Installed    bool         `json:"installed"`
	CLIPath      string       `json:"cli_path,omitempty"`
	Version      string       `json:"version,omitempty"`
	Capabilities Capabilities `json:"capabilities"`
	ProbedAt     string       `json:"probed_at"`
	Notes        string       `json:"notes,omitempty"`
}

func ProbeCodex(ctx context.Context) ProviderProbe { return probeCodex(ctx, true) }

// DetectCodex resolves installation and supported features without spawning a CLI.
func DetectCodex() ProviderProbe { return probeCodex(context.Background(), false) }

func probeCodex(ctx context.Context, version bool) ProviderProbe {
	probe := ProviderProbe{
		ID:       "codex",
		ProbedAt: time.Now().UTC().Format(time.RFC3339),
		Capabilities: Capabilities{
			AddAccount:          CapUnsupported,
			ImportHome:          CapUnsupported,
			ParallelAccounts:    CapUnsupported,
			NativeHistoryRead:   CapUnsupported,
			NativeResume:        CapUnsupported,
			StructuredChat:      CapUnknown,
			NativeFork:          CapUnsupported,
			ApprovalEvents:      CapUnknown,
			GlobalAccountSwitch: CapUnsupported,
		},
	}

	path, err := exec.LookPath("codex")
	if err != nil {
		probe.Notes = "Codex CLI not found in PATH"
		return probe
	}
	probe.Installed = true
	probe.CLIPath = path

	if version {
		cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		out, err := config.HideWindow(exec.CommandContext(cctx, path, "--version")).CombinedOutput()
		if err == nil {
			probe.Version = strings.TrimSpace(string(out))
		}
	}

	probe.Capabilities = Capabilities{
		AddAccount:          CapSupported,
		ImportHome:          CapSupported,
		ParallelAccounts:    CapSupported,
		NativeHistoryRead:   CapSupported,
		NativeResume:        CapSupported,
		StructuredChat:      CapUnknown, // P2
		NativeFork:          CapSupported,
		ApprovalEvents:      CapUnknown, // P2
		GlobalAccountSwitch: CapUnsupported,
	}
	return probe
}

// ProbeAntigravity verifies agy CLI and read-only history.jsonl availability.
// Keeps multi-account/global switch strictly unsupported until an official CLI mechanism exists.
func ProbeAntigravity(ctx context.Context) ProviderProbe { return probeAntigravity(ctx, true) }

// DetectAntigravity resolves installation and supported features without spawning a CLI.
func DetectAntigravity() ProviderProbe { return probeAntigravity(context.Background(), false) }

func probeAntigravity(ctx context.Context, version bool) ProviderProbe {
	probe := ProviderProbe{
		ID:       "antigravity",
		ProbedAt: time.Now().UTC().Format(time.RFC3339),
		Capabilities: Capabilities{
			AddAccount:          CapUnknown,
			ImportHome:          CapUnsupported,
			ParallelAccounts:    CapUnsupported,
			NativeHistoryRead:   CapUnsupported,
			NativeResume:        CapUnsupported,
			StructuredChat:      CapUnknown,
			NativeFork:          CapUnknown,
			ApprovalEvents:      CapUnknown,
			GlobalAccountSwitch: CapUnsupported,
		},
	}

	path, err := exec.LookPath("agy")
	if err != nil {
		probe.Notes = "Antigravity CLI (agy) not found in PATH"
		return probe
	}
	probe.Installed = true
	probe.CLIPath = path

	if version {
		cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		out, err := config.HideWindow(exec.CommandContext(cctx, path, "--version")).CombinedOutput()
		if err == nil {
			probe.Version = strings.TrimSpace(string(out))
		}
	}

	probe.Capabilities.NativeResume = CapSupported
	if home, herr := os.UserHomeDir(); herr == nil {
		histPath := home + string(os.PathSeparator) + ".gemini" + string(os.PathSeparator) + "antigravity-cli" + string(os.PathSeparator) + "history.jsonl"
		if _, serr := os.Stat(histPath); serr == nil {
			probe.Capabilities.NativeHistoryRead = CapSupported
		}
	}
	probe.Notes = "Shared single-account runtime; native CLI launch, history.jsonl read-only index, and --conversation resume verified. Global account switch remains unsupported."
	return probe
}

// CheckCodexLoginStatus runs official `codex login status` with isolated CODEX_HOME.
// Never reads or parses auth.json directly.
func CheckCodexLoginStatus(ctx context.Context, codexHome string) (status string, reason string) {
	if _, err := os.Stat(codexHome); err != nil {
		return "unavailable", "CODEX_HOME directory does not exist"
	}
	path, err := exec.LookPath("codex")
	if err != nil {
		return "unavailable", "Codex CLI not found in PATH"
	}
	cctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	cmd := config.HideWindow(exec.CommandContext(cctx, path, "login", "status"))
	cmd.Env = FilteredEnvWithCodexHome(codexHome)
	out, err := cmd.CombinedOutput()
	text := strings.TrimSpace(string(out))
	if err == nil {
		return "ready", text
	}
	if strings.Contains(strings.ToLower(text), "not logged in") {
		return "expired", "Not logged in"
	}
	return "unknown", text
}

// CodexIdentityMetadata holds public non-secret identity & subscription plan claims extracted from CODEX_HOME/auth.json id_token JWT.
type CodexIdentityMetadata struct {
	Email              string `json:"email,omitempty"`
	PlanLabel          string `json:"plan_label,omitempty"`
	WorkspaceLabel     string `json:"workspace_label,omitempty"`
	AccountID          string `json:"account_id,omitempty"`
	IdentityLabel      string `json:"identity_label,omitempty"`
	HasAuthCredentials bool   `json:"-"`
}

var codexPlanLabels = map[string]string{
	"free":       "Personal (Free)",
	"go":         "Personal (Go)",
	"plus":       "Personal (Plus)",
	"pro":        "Personal (Pro)",
	"team":       "Team",
	"business":   "Business",
	"enterprise": "Enterprise",
	"edu":        "Education",
}

// ReadCodexIdentity reads public identity claims (email, workspace_name, chatgpt_plan_type) from codexHome/auth.json.
// Never exposes or returns tokens or secret keys.
func ReadCodexIdentity(codexHome string) CodexIdentityMetadata {
	var meta CodexIdentityMetadata
	if strings.TrimSpace(codexHome) == "" {
		return meta
	}
	b, err := os.ReadFile(filepath.Join(codexHome, "auth.json"))
	if err != nil {
		return meta
	}
	var raw map[string]any
	if err := json.Unmarshal(b, &raw); err != nil {
		return meta
	}
	tokens, _ := raw["tokens"].(map[string]any)
	if tokens == nil {
		if apiKey, _ := raw["OPENAI_API_KEY"].(string); strings.TrimSpace(apiKey) != "" {
			meta.PlanLabel = "API Key"
			meta.IdentityLabel = "API Key"
			meta.HasAuthCredentials = true
		}
		return meta
	}
	accessTok, _ := tokens["access_token"].(string)
	if accessTok == "" {
		accessTok, _ = tokens["accessToken"].(string)
	}
	refreshTok, _ := tokens["refresh_token"].(string)
	if refreshTok == "" {
		refreshTok, _ = tokens["refreshToken"].(string)
	}
	idToken, _ := tokens["id_token"].(string)
	if idToken == "" {
		idToken, _ = tokens["idToken"].(string)
	}
	if strings.TrimSpace(accessTok) != "" || strings.TrimSpace(refreshTok) != "" || strings.TrimSpace(idToken) != "" {
		meta.HasAuthCredentials = true
	}
	parts := strings.Split(idToken, ".")
	if len(parts) < 2 {
		return meta
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return meta
	}
	var payload map[string]any
	if err := json.Unmarshal(payloadBytes, &payload); err != nil {
		return meta
	}

	authClaims, _ := payload["https://api.openai.com/auth"].(map[string]any)
	profileClaims, _ := payload["https://api.openai.com/profile"].(map[string]any)

	email := readStrClaim(payload, "email")
	if email == "" {
		email = readStrClaim(profileClaims, "email")
	}
	meta.Email = email

	wsName := readStrClaim(authClaims, "workspace_name")
	if wsName == "" {
		wsName = readStrClaim(profileClaims, "workspace_name")
	}
	planRaw := strings.ToLower(readStrClaim(authClaims, "chatgpt_plan_type"))
	planFormatted := codexPlanLabels[planRaw]
	if planFormatted == "" && planRaw != "" && planRaw != "unknown" {
		planFormatted = strings.ToUpper(planRaw[:1]) + planRaw[1:]
	}
	meta.PlanLabel = planFormatted
	if wsName != "" {
		meta.WorkspaceLabel = wsName
	} else {
		meta.WorkspaceLabel = planFormatted
	}

	var labelParts []string
	if meta.Email != "" {
		labelParts = append(labelParts, meta.Email)
	}
	if meta.WorkspaceLabel != "" {
		labelParts = append(labelParts, meta.WorkspaceLabel)
	}
	if meta.PlanLabel != "" && meta.PlanLabel != meta.WorkspaceLabel {
		labelParts = append(labelParts, meta.PlanLabel)
	}
	meta.IdentityLabel = strings.Join(labelParts, " · ")
	return meta
}

// AntigravityKeyringMu serializes all reads/writes/swaps of the host Antigravity
// credential (OS keyring + ~/.gemini/jetski-standalone-oauth-token) across account
// switching, syncing, and multi-account quota probing.
var AntigravityKeyringMu sync.Mutex

var (
	agyProbeIdentityMu     sync.RWMutex
	agyProbePinnedIdentity *AntigravityIdentityMetadata

	agyLaunchCooldownMu    sync.Mutex
	agyLaunchCooldownUntil time.Time
)

// MarkAntigravityLaunchCooldown reserves a short window after spawning `agy` so
// background multi-account quota probes wait until `agy` finishes reading the host
// OS keyring during startup.
func MarkAntigravityLaunchCooldown(d time.Duration) {
	agyLaunchCooldownMu.Lock()
	until := time.Now().Add(d)
	if until.After(agyLaunchCooldownUntil) {
		agyLaunchCooldownUntil = until
	}
	agyLaunchCooldownMu.Unlock()
}

// WaitAntigravityLaunchCooldown blocks until any active `agy` startup window elapses
// (or ctx is canceled) before a background quota probe temporarily swaps the keyring.
func WaitAntigravityLaunchCooldown(ctx context.Context) {
	for {
		agyLaunchCooldownMu.Lock()
		rem := time.Until(agyLaunchCooldownUntil)
		agyLaunchCooldownMu.Unlock()
		if rem <= 0 {
			return
		}
		t := time.NewTimer(rem)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-t.C:
		}
	}
}

// SetAntigravityProbePinnedIdentity pins the true host Antigravity identity while
// a temporary keyring swap is in progress for multi-account quota probing, so concurrent
// readers (e.g. Session History, Resume Options) never observe the temporarily swapped account.
func SetAntigravityProbePinnedIdentity(meta *AntigravityIdentityMetadata) {
	agyProbeIdentityMu.Lock()
	defer agyProbeIdentityMu.Unlock()
	if meta == nil {
		agyProbePinnedIdentity = nil
		return
	}
	cp := *meta
	agyProbePinnedIdentity = &cp
}

// AntigravityIdentityMetadata holds public non-secret identity claims extracted from
// an Antigravity OAuth token (OS keyring or ~/.gemini/jetski-standalone-oauth-token).
// Never exposes tokens or secrets.
type AntigravityIdentityMetadata struct {
	Email         string `json:"email,omitempty"`
	Name          string `json:"name,omitempty"`
	IdentityLabel string `json:"identity_label,omitempty"`
}

// AntigravityTokenFilePath returns the host path where Antigravity CLI stores its fallback OAuth token file.
func AntigravityTokenFilePath() string {
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return ""
	}
	return filepath.Join(home, ".gemini", "jetski-standalone-oauth-token")
}

// ReadActiveAntigravityToken reads the currently active Antigravity OAuth token
// matching the CLI's ChainedAuth precedence: OS keyring first, then file fallback.
// Returns (rawBytes, source, err) where source is "keyring" or "file".
func ReadActiveAntigravityToken() ([]byte, string, error) {
	if raw, err := ReadAntigravityKeyringToken(); err == nil && len(raw) > 0 {
		return raw, "keyring", nil
	}
	p := AntigravityTokenFilePath()
	if p == "" {
		return nil, "", os.ErrNotExist
	}
	raw, err := os.ReadFile(p)
	if err != nil || len(raw) == 0 {
		return nil, "", os.ErrNotExist
	}
	return raw, "file", nil
}

// CompactAntigravityKeyringToken converts a full jetski-standalone-oauth-token JSON
// payload into the compact keyring format ({token, auth_method, id_token_email}) so
// it always fits comfortably under Windows Credential Manager's 2,560-byte limit.
func CompactAntigravityKeyringToken(raw []byte) []byte {
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil || m == nil {
		return raw
	}
	email := readStrClaim(m, "id_token_email")
	if email == "" {
		email = ReadAntigravityIdentityFromBytes(raw).Email
	}
	compact := make(map[string]any, 3)
	if tok, ok := m["token"]; ok {
		compact["token"] = tok
	}
	if am, ok := m["auth_method"]; ok {
		compact["auth_method"] = am
	}
	if email != "" {
		compact["id_token_email"] = email
	}
	b, err := json.Marshal(compact)
	if err != nil || len(b) == 0 {
		return raw
	}
	return b
}

// ReadAntigravityIdentity reads public identity claims (email, name) from the
// currently active Antigravity credential (OS keyring first, then token file).
// Never exposes or returns tokens or secret keys.
func ReadAntigravityIdentity() AntigravityIdentityMetadata {
	agyProbeIdentityMu.RLock()
	if agyProbePinnedIdentity != nil {
		cp := *agyProbePinnedIdentity
		agyProbeIdentityMu.RUnlock()
		return cp
	}
	agyProbeIdentityMu.RUnlock()

	raw, _, err := ReadActiveAntigravityToken()
	if err != nil || len(raw) == 0 {
		return AntigravityIdentityMetadata{}
	}
	return ReadAntigravityIdentityFromBytes(raw)
}

// ReadAntigravityIdentityFromFile reads public identity claims (email, name) from a specific
// jetski-standalone-oauth-token file path. Never exposes or returns tokens or secret keys.
func ReadAntigravityIdentityFromFile(tokenPath string) AntigravityIdentityMetadata {
	if strings.TrimSpace(tokenPath) == "" {
		return AntigravityIdentityMetadata{}
	}
	b, err := os.ReadFile(tokenPath)
	if err != nil {
		return AntigravityIdentityMetadata{}
	}
	return ReadAntigravityIdentityFromBytes(b)
}

// ReadAntigravityIdentityFromBytes reads public identity claims (email, name) from raw
// Antigravity OAuth JSON bytes (supporting both keyring id_token_email and file id_token JWT).
// Never exposes or returns tokens or secret keys.
func ReadAntigravityIdentityFromBytes(b []byte) AntigravityIdentityMetadata {
	var meta AntigravityIdentityMetadata
	if len(b) == 0 {
		return meta
	}
	var raw map[string]any
	if err := json.Unmarshal(b, &raw); err != nil {
		return meta
	}
	// Keyring compact format stores plain id_token_email directly.
	if email := readStrClaim(raw, "id_token_email"); email != "" {
		meta.Email = email
	}
	idToken, _ := raw["id_token"].(string)
	if idToken == "" {
		idToken, _ = raw["idToken"].(string)
	}
	if parts := strings.Split(idToken, "."); len(parts) >= 2 {
		if payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1]); err == nil {
			var payload map[string]any
			if json.Unmarshal(payloadBytes, &payload) == nil {
				if e := readStrClaim(payload, "email"); e != "" {
					meta.Email = e
				}
				meta.Name = readStrClaim(payload, "name")
			}
		}
	}
	if meta.Email != "" && meta.Name != "" {
		meta.IdentityLabel = meta.Email + " · " + meta.Name
	} else if meta.Email != "" {
		meta.IdentityLabel = meta.Email
	} else {
		meta.IdentityLabel = meta.Name
	}
	return meta
}

func readStrClaim(m map[string]any, k string) string {
	if m == nil {
		return ""
	}
	v, _ := m[k].(string)
	return strings.TrimSpace(v)
}

// FilteredEnvWithCodexHome constructs a clean child environment with explicit CODEX_HOME
// so credentials never leak across accounts.
func FilteredEnvWithCodexHome(codexHome string) []string {
	return FilteredEnvWithCodexHomeAndSqlite(codexHome, "")
}

// FilteredEnvWithCodexHomeAndSqlite constructs a clean child environment with per-account
// CODEX_HOME (isolating auth.json credentials) and optional shared CODEX_SQLITE_HOME
// (sharing goals_1.sqlite / state_5.sqlite across accounts on local storage).
func FilteredEnvWithCodexHomeAndSqlite(codexHome, sqliteHome string) []string {
	var env []string
	for _, kv := range os.Environ() {
		upper := strings.ToUpper(kv)
		if strings.HasPrefix(upper, "CODEX_HOME=") || strings.HasPrefix(upper, "CODEX_SQLITE_HOME=") {
			continue
		}
		env = append(env, kv)
	}
	if strings.TrimSpace(codexHome) != "" {
		env = append(env, "CODEX_HOME="+strings.TrimSpace(codexHome))
	}
	if strings.TrimSpace(sqliteHome) != "" {
		env = append(env, "CODEX_SQLITE_HOME="+strings.TrimSpace(sqliteHome))
	}
	return env
}
