package usage

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/projects"
	"github.com/cianpixel/tako/internal/providers"
)

const (
	codexUsageURL             = "https://chatgpt.com/backend-api/wham/usage"
	longContextThresholdToken = 272_000
	rateLimitCacheTTL         = 45 * time.Second
	analyticsCacheTTL         = 20 * time.Second
)

type RateLimitWindow struct {
	UsedPercent      float64 `json:"used_percent"`
	RemainingPercent float64 `json:"remaining_percent"`
	WindowMinutes    int     `json:"window_minutes"`
	ResetsAt         int64   `json:"resets_at,omitempty"` // Unix milliseconds
	ResetAfterSec    int64   `json:"reset_after_sec,omitempty"`
}

type RateLimitBucket struct {
	ID               string  `json:"id"`
	Name             string  `json:"name"`
	Group            string  `json:"group,omitempty"`
	WindowName       string  `json:"window_name,omitempty"`
	UsedPercent      float64 `json:"used_percent"`
	RemainingPercent float64 `json:"remaining_percent"`
	WindowMinutes    int     `json:"window_minutes"`
	ResetsAt         int64   `json:"resets_at,omitempty"` // Unix milliseconds
}

type AccountQuota struct {
	AccountID      string            `json:"account_id"`
	Provider       string            `json:"provider"`
	DisplayName    string            `json:"display_name"`
	Email          string            `json:"email,omitempty"`
	PlanLabel      string            `json:"plan_label,omitempty"`
	PlanType       string            `json:"plan_type,omitempty"`
	IsDefault      bool              `json:"is_default"`
	Status         string            `json:"status"` // ok | error | unavailable
	Error          string            `json:"error,omitempty"`
	SessionWindow  *RateLimitWindow  `json:"session_window,omitempty"`  // 5h window
	WeeklyWindow   *RateLimitWindow  `json:"weekly_window,omitempty"`   // 7d window
	MonthlyWindow  *RateLimitWindow  `json:"monthly_window,omitempty"`  // 30d window
	CreditsBalance string            `json:"credits_balance,omitempty"` // e.g. "0"
	ResetCredits   int               `json:"reset_credits,omitempty"`
	Buckets        []RateLimitBucket `json:"buckets,omitempty"`
	UpdatedAt      int64             `json:"updated_at"` // Unix milliseconds
	Cached         bool              `json:"cached,omitempty"`
	FailureKind    string            `json:"failure_kind,omitempty"`
}

type TokenAnalyticsSummary struct {
	Range                 string  `json:"range"`
	Sessions              int     `json:"sessions"`
	Events                int     `json:"events"`
	InputTokens           int64   `json:"input_tokens"`
	CachedInputTokens     int64   `json:"cached_input_tokens"`
	OutputTokens          int64   `json:"output_tokens"`
	ReasoningOutputTokens int64   `json:"reasoning_output_tokens"`
	TotalTokens           int64   `json:"total_tokens"`
	EstimatedCostUSD      float64 `json:"estimated_cost_usd"`
	TopModel              string  `json:"top_model,omitempty"`
	TopProject            string  `json:"top_project,omitempty"`
}

type DailyTokenPoint struct {
	Day                   string  `json:"day"` // YYYY-MM-DD
	InputTokens           int64   `json:"input_tokens"`
	CachedInputTokens     int64   `json:"cached_input_tokens"`
	OutputTokens          int64   `json:"output_tokens"`
	ReasoningOutputTokens int64   `json:"reasoning_output_tokens"`
	TotalTokens           int64   `json:"total_tokens"`
	EstimatedCostUSD      float64 `json:"estimated_cost_usd"`
}

type BreakdownRow struct {
	Key                   string  `json:"key"`
	Label                 string  `json:"label"`
	Sessions              int     `json:"sessions"`
	Events                int     `json:"events"`
	InputTokens           int64   `json:"input_tokens"`
	CachedInputTokens     int64   `json:"cached_input_tokens"`
	OutputTokens          int64   `json:"output_tokens"`
	ReasoningOutputTokens int64   `json:"reasoning_output_tokens"`
	TotalTokens           int64   `json:"total_tokens"`
	EstimatedCostUSD      float64 `json:"estimated_cost_usd"`
}

type SessionUsageRow struct {
	SessionID             string  `json:"session_id"`
	AccountName           string  `json:"account_name,omitempty"`
	LastActiveAt          string  `json:"last_active_at"`
	ProjectLabel          string  `json:"project_label"`
	Model                 string  `json:"model"`
	Events                int     `json:"events"`
	InputTokens           int64   `json:"input_tokens"`
	CachedInputTokens     int64   `json:"cached_input_tokens"`
	OutputTokens          int64   `json:"output_tokens"`
	ReasoningOutputTokens int64   `json:"reasoning_output_tokens"`
	TotalTokens           int64   `json:"total_tokens"`
	EstimatedCostUSD      float64 `json:"estimated_cost_usd"`
}

type UsageSnapshot struct {
	CodexAccounts       []AccountQuota        `json:"codex_accounts"`
	Antigravity         *AccountQuota         `json:"antigravity,omitempty"`
	AntigravityAccounts []AccountQuota        `json:"antigravity_accounts,omitempty"`
	Summary             TokenAnalyticsSummary `json:"summary"`
	Daily               []DailyTokenPoint     `json:"daily"`
	ModelBreakdown      []BreakdownRow        `json:"model_breakdown"`
	ProjBreakdown       []BreakdownRow        `json:"project_breakdown"`
	RecentSessions      []SessionUsageRow     `json:"recent_sessions"`
	UpdatedAt           int64                 `json:"updated_at"`
}

type parsedFileCacheEntry struct {
	mtimeNs int64
	session parsedSessionFile
	valid   bool
}

type parsedSessionFile struct {
	sessionID   string
	accountID   string
	accountName string
	cwd         string
	lastActive  time.Time
	model       string
	events      []parsedTokenEvent
}

type parsedTokenEvent struct {
	timestamp         time.Time
	day               string
	model             string
	cwd               string
	inputTokens       int64
	cachedInputTokens int64
	outputTokens      int64
	reasoningTokens   int64
	totalTokens       int64
	costUSD           float64
}

type Service struct {
	accounts *accounts.Service
	projects *projects.Service
	httpCli  *http.Client

	mu                  sync.Mutex
	fileCache           map[string]parsedFileCacheEntry
	quotaCache          map[string]AccountQuota
	lastQuotaFetch      time.Time
	agyLoginFingerprint string
	agySignInHolds      map[string]bool
	agyUnsupported      map[string]bool
	quotaGate           chan struct{}
	analyticsGate       chan struct{}
	analyticsCache      map[string]analyticsCacheEntry
}

func NewService(accSvc *accounts.Service, prjSvc *projects.Service) *Service {
	return &Service{
		accounts: accSvc,
		projects: prjSvc,
		httpCli: &http.Client{
			Timeout: 9 * time.Second,
		},
		fileCache:  make(map[string]parsedFileCacheEntry),
		quotaCache: make(map[string]AccountQuota),
	}
}

func (s *Service) GetSnapshot(ctx context.Context, rangeFilter string, forceRefresh bool) (*UsageSnapshot, error) {
	if rangeFilter == "" {
		rangeFilter = "30d"
	}
	var (
		codexQuotas []AccountQuota
		agyQuota    *AccountQuota
		agyQuotas   []AccountQuota
		summary     TokenAnalyticsSummary
		daily       []DailyTokenPoint
		byModel     []BreakdownRow
		byProj      []BreakdownRow
		recent      []SessionUsageRow
		wg          sync.WaitGroup
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		codexQuotas, agyQuota, agyQuotas = s.getRateLimits(ctx, forceRefresh)
	}()
	go func() {
		defer wg.Done()
		summary, daily, byModel, byProj, recent = s.cachedTokenAnalytics(ctx, rangeFilter, forceRefresh)
	}()
	wg.Wait()
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	return &UsageSnapshot{
		CodexAccounts:       codexQuotas,
		Antigravity:         agyQuota,
		AntigravityAccounts: agyQuotas,
		Summary:             summary,
		Daily:               daily,
		ModelBreakdown:      byModel,
		ProjBreakdown:       byProj,
		RecentSessions:      recent,
		UpdatedAt:           time.Now().UnixMilli(),
	}, nil
}

func (s *Service) getRateLimits(ctx context.Context, force bool) ([]AccountQuota, *AccountQuota, []AccountQuota) {
	requestedAt := time.Now()
	release, err := s.acquireWork(ctx, &s.quotaGate)
	if err != nil {
		return nil, nil, nil
	}
	defer release()
	// A refresh completed while this caller waited already satisfies its force request.
	s.mu.Lock()
	if force && s.lastQuotaFetch.After(requestedAt) {
		force = false
	}
	s.mu.Unlock()
	rawLogin, _, _ := providers.ReadActiveAntigravityToken()
	loginFingerprint := antigravityFingerprint(rawLogin)
	accs, _ := s.accounts.List("codex")
	if force {
		s.mu.Lock()
		s.agySignInHolds = map[string]bool{}
		s.mu.Unlock()
	}
	agyAccs, _ := s.accounts.List("antigravity")

	s.mu.Lock()
	useCached := !force && loginFingerprint == s.agyLoginFingerprint && time.Since(s.lastQuotaFetch) < rateLimitCacheTTL && len(s.quotaCache) > 0
	if useCached {
		var out []AccountQuota
		for _, a := range accs {
			if q, ok := s.quotaCache[a.ID]; ok {
				q.DisplayName = a.DisplayName
				q.IsDefault = a.IsGlobalDefault
				out = append(out, q)
			}
		}
		var agyList []AccountQuota
		var agy *AccountQuota
		if len(agyAccs) > 0 {
			for _, a := range agyAccs {
				if q, ok := s.quotaCache[a.ID]; ok {
					q.DisplayName = a.DisplayName
					q.IsDefault = a.IsActive
					agyList = append(agyList, q)
					if a.IsActive {
						copyQ := q
						agy = &copyQ
					}
				}
			}

		}
		if agy == nil {
			if q, ok := s.quotaCache["__antigravity__"]; ok {
				copyQ := q
				agy = &copyQ
				if len(agyAccs) == 0 {
					agyList = []AccountQuota{copyQ}
				}
			}
		}
		s.mu.Unlock()
		if len(out) == len(accs) && (len(agyList) == len(agyAccs) || len(agyAccs) == 0) && agy != nil {
			return out, agy, agyList
		}
	} else {
		s.mu.Unlock()
	}

	var wg sync.WaitGroup
	codexResults := make([]AccountQuota, len(accs))
	for i, acc := range accs {
		wg.Add(1)
		go func(idx int, a accounts.Account) {
			defer wg.Done()
			codexResults[idx] = s.fetchCodexAccountQuota(ctx, a)
		}(i, acc)
	}

	var agyResult *AccountQuota
	var agyResults []AccountQuota
	if len(agyAccs) > 0 {
		agyResults = make([]AccountQuota, len(agyAccs))
		// Probe Antigravity accounts sequentially inside one goroutine so concurrent `agy`
		// processes do not collide on local language-server locks/ports or OS keyring.
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i, acc := range agyAccs {
				agyResults[i] = s.fetchAntigravityAccountQuota(ctx, acc)
			}
		}()
	}
	hasActive := false
	for _, a := range agyAccs {
		hasActive = hasActive || a.IsActive
	}
	if !hasActive {
		wg.Add(1)
		go func() { defer wg.Done(); agyResult = s.fetchAntigravityQuota(ctx) }()
	}

	wg.Wait()

	if len(agyResults) > 0 {
		for i := range agyResults {
			if agyResults[i].IsDefault {
				copyQ := agyResults[i]
				agyResult = &copyQ
				break
			}
		}

	} else if agyResult != nil {
		agyResults = []AccountQuota{*agyResult}
	}
	if agyResult == nil {
		agyResult = s.fetchAntigravityQuota(ctx)
	}

	if ctx.Err() != nil {
		return codexResults, agyResult, agyResults
	}
	s.mu.Lock()
	for _, q := range codexResults {
		s.quotaCache[q.AccountID] = q
	}
	for _, q := range agyResults {
		s.quotaCache[q.AccountID] = q
	}
	if agyResult != nil {
		s.quotaCache["__antigravity__"] = *agyResult
	}
	s.lastQuotaFetch = time.Now()
	refreshedLogin, _, _ := providers.ReadActiveAntigravityToken()
	s.agyLoginFingerprint = antigravityFingerprint(refreshedLogin)
	s.mu.Unlock()

	return codexResults, agyResult, agyResults
}

func (s *Service) fetchCodexAccountQuota(ctx context.Context, acc accounts.Account) AccountQuota {
	q := AccountQuota{
		AccountID:   acc.ID,
		Provider:    "codex",
		DisplayName: acc.DisplayName,
		Email:       acc.Email,
		PlanLabel:   acc.PlanLabel,
		IsDefault:   acc.IsGlobalDefault,
		UpdatedAt:   time.Now().UnixMilli(),
	}
	if acc.HomePath == "" {
		q.Status = "unavailable"
		q.Error = "Missing CODEX_HOME"
		return q
	}
	authPath := filepath.Join(acc.HomePath, "auth.json")
	b, err := os.ReadFile(authPath)
	if err != nil {
		q.Status = "unavailable"
		q.Error = "Not signed in (auth.json not found)"
		return q
	}
	var authFile struct {
		OpenAIAPIKey string `json:"OPENAI_API_KEY"`
		Tokens       *struct {
			AccessToken  string `json:"access_token"`
			RefreshToken string `json:"refresh_token"`
			AccountID    string `json:"account_id"`
		} `json:"tokens"`
	}
	if err := json.Unmarshal(b, &authFile); err != nil {
		q.Status = "error"
		q.Error = "Invalid auth.json"
		return q
	}
	if authFile.Tokens == nil || strings.TrimSpace(authFile.Tokens.AccessToken) == "" {
		if strings.TrimSpace(authFile.OpenAIAPIKey) != "" {
			q.Status = "unavailable"
			q.Error = "API key authentication has no ChatGPT plan rate-limit windows"
			return q
		}
		q.Status = "unavailable"
		q.Error = "No active OAuth token"
		return q
	}

	accessToken := strings.TrimSpace(authFile.Tokens.AccessToken)
	accountID := strings.TrimSpace(authFile.Tokens.AccountID)
	hasRefresh := strings.TrimSpace(authFile.Tokens.RefreshToken) != ""

	// Proactively refresh expired/expiring OAuth access tokens before calling the usage API.
	if hasRefresh {
		if refreshed, didRefresh, rerr := providers.RefreshCodexOAuthToken(ctx, s.httpCli, acc.HomePath, accessToken, false); rerr == nil && didRefresh && refreshed != nil && refreshed.AccessToken != "" {
			accessToken = refreshed.AccessToken
			if refreshed.AccountID != "" {
				accountID = refreshed.AccountID
			}
		}
	}

	doUsageReq := func(bearer string) (*http.Response, context.CancelFunc, error) {
		reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, codexUsageURL, nil)
		if err != nil {
			cancel()
			return nil, nil, err
		}
		req.Header.Set("Authorization", "Bearer "+bearer)
		req.Header.Set("User-Agent", "codex-cli")
		req.Header.Set("OpenAI-Beta", "codex-1")
		req.Header.Set("originator", "Codex Desktop")
		if accountID != "" {
			req.Header.Set("ChatGPT-Account-Id", accountID)
		}
		resp, err := s.httpCli.Do(req)
		if err != nil {
			cancel()
			return nil, nil, err
		}
		return resp, cancel, nil
	}

	resp, cancelReq, err := doUsageReq(accessToken)
	if err != nil {
		q.Status = "error"
		q.Error = err.Error()
		return q
	}

	// On HTTP 401, attempt a forced OAuth refresh once and retry with the new access token.
	if resp.StatusCode == http.StatusUnauthorized && hasRefresh {
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
		cancelReq()
		refreshed, _, rerr := providers.RefreshCodexOAuthToken(ctx, s.httpCli, acc.HomePath, accessToken, true)
		if rerr == nil && refreshed != nil && refreshed.AccessToken != "" {
			accessToken = refreshed.AccessToken
			resp, cancelReq, err = doUsageReq(accessToken)
			if err != nil {
				q.Status = "error"
				q.Error = err.Error()
				return q
			}
		} else {
			q.Status = "error"
			q.Error = "Session token expired (401). Please sign in again."
			return q
		}
	}
	defer func() {
		_ = resp.Body.Close()
		cancelReq()
	}()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, resp.Body)
		q.Status = "error"
		if resp.StatusCode == http.StatusUnauthorized {
			q.Error = "Session token expired (401). Please sign in again."
		} else {
			q.Error = fmt.Sprintf("Usage endpoint returned HTTP %d", resp.StatusCode)
		}
		return q
	}

	var payload struct {
		Email     string `json:"email"`
		PlanType  string `json:"plan_type"`
		RateLimit *struct {
			PrimaryWindow   *rawCodexWindow `json:"primary_window"`
			SecondaryWindow *rawCodexWindow `json:"secondary_window"`
		} `json:"rate_limit"`
		SpendControl *struct {
			IndividualLimit *struct {
				RemainingPercent *float64 `json:"remaining_percent"`
				ResetAt          *int64   `json:"reset_at"`
			} `json:"individual_limit"`
		} `json:"spend_control"`
		Credits *struct {
			Balance string `json:"balance"`
		} `json:"credits"`
		RateLimitResetCredits *struct {
			AvailableCount int `json:"available_count"`
		} `json:"rate_limit_reset_credits"`
	}

	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		q.Status = "error"
		q.Error = "Failed to parse usage response"
		return q
	}

	if payload.Email != "" && q.Email == "" {
		q.Email = payload.Email
	}
	if payload.PlanType != "" {
		q.PlanType = payload.PlanType
	}
	if payload.Credits != nil && payload.Credits.Balance != "" {
		q.CreditsBalance = payload.Credits.Balance
	}
	if payload.RateLimitResetCredits != nil {
		q.ResetCredits = payload.RateLimitResetCredits.AvailableCount
	}

	if payload.RateLimit != nil {
		for _, rw := range []*rawCodexWindow{payload.RateLimit.PrimaryWindow, payload.RateLimit.SecondaryWindow} {
			w := mapRawCodexWindow(rw)
			if w == nil {
				continue
			}
			if w.WindowMinutes <= 360 && q.SessionWindow == nil {
				q.SessionWindow = w
			} else if w.WindowMinutes > 360 && q.WeeklyWindow == nil {
				q.WeeklyWindow = w
			}
		}
	}

	if q.SessionWindow == nil && q.WeeklyWindow == nil && payload.SpendControl != nil && payload.SpendControl.IndividualLimit != nil {
		il := payload.SpendControl.IndividualLimit
		if il.RemainingPercent != nil {
			rem := math.Max(0, math.Min(100, *il.RemainingPercent))
			used := math.Max(0, math.Min(100, 100-rem))
			var resetsMs int64
			if il.ResetAt != nil && *il.ResetAt > 0 {
				resetsMs = *il.ResetAt * 1000
			}
			q.MonthlyWindow = &RateLimitWindow{
				UsedPercent:      math.Round(used*10) / 10,
				RemainingPercent: math.Round(rem*10) / 10,
				WindowMinutes:    43200,
				ResetsAt:         resetsMs,
			}
		}
	}

	q.Status = "ok"
	return q
}

type rawCodexWindow struct {
	UsedPercent        *float64 `json:"used_percent"`
	LimitWindowSeconds *int64   `json:"limit_window_seconds"`
	ResetAfterSeconds  *int64   `json:"reset_after_seconds"`
	ResetAt            *int64   `json:"reset_at"`
}

func mapRawCodexWindow(rw *rawCodexWindow) *RateLimitWindow {
	if rw == nil || rw.UsedPercent == nil {
		return nil
	}
	used := math.Max(0, math.Min(100, *rw.UsedPercent))
	rem := math.Max(0, math.Min(100, 100-used))
	mins := 300
	if rw.LimitWindowSeconds != nil && *rw.LimitWindowSeconds > 0 {
		mins = int(math.Ceil(float64(*rw.LimitWindowSeconds) / 60.0))
	}
	var resetsMs int64
	if rw.ResetAt != nil && *rw.ResetAt > 0 {
		resetsMs = *rw.ResetAt * 1000
	}
	var resetAfter int64
	if rw.ResetAfterSeconds != nil && *rw.ResetAfterSeconds > 0 {
		resetAfter = *rw.ResetAfterSeconds
	}
	return &RateLimitWindow{
		UsedPercent:      math.Round(used*10) / 10,
		RemainingPercent: math.Round(rem*10) / 10,
		WindowMinutes:    mins,
		ResetsAt:         resetsMs,
		ResetAfterSec:    resetAfter,
	}
}

func (s *Service) fetchAntigravityAccountQuota(ctx context.Context, acc accounts.Account) AccountQuota {
	q := AccountQuota{AccountID: acc.ID, Provider: "antigravity", DisplayName: acc.DisplayName, Email: acc.Email, PlanLabel: acc.PlanLabel, IsDefault: acc.IsActive, UpdatedAt: time.Now().UnixMilli()}
	raw, _, err := providers.ReadActiveAntigravityToken()
	saved, serr := accounts.ReadSavedAntigravityCredential(acc.HomePath)
	if serr == nil && s.httpCli != nil {
		if credential, parseErr := providers.ParseAntigravityCredential(saved); parseErr == nil && credential.Unified {
			return s.fetchSavedAntigravityQuota(ctx, acc, saved)
		}
	}
	if serr == nil {
		s.fillAntigravityPlan(ctx, acc, saved, &q)
	}
	if err != nil || serr != nil || !providers.SameAntigravityAccount(raw, saved) {
		var cached AccountQuota
		cachePath := filepath.Join(acc.HomePath, "quota.json")
		data, rerr := os.ReadFile(cachePath)
		if rerr == nil && json.Unmarshal(data, &cached) == nil && cached.Status == "ok" && cached.AccountID == acc.ID && strings.EqualFold(cached.Email, acc.Email) {
			cached.DisplayName = acc.DisplayName
			cached.IsDefault = false
			cached.Cached = true
			if cached.PlanLabel == "" {
				cached.PlanLabel, cached.PlanType = q.PlanLabel, q.PlanType
			}
			return cached
		}
		q.Status = "unavailable"
		q.Error = "Select this account to read its quota"
		return q
	}
	providers.AntigravityKeyringMu.Lock()
	defer providers.AntigravityKeyringMu.Unlock()
	before, _, err := providers.ReadActiveAntigravityToken()
	if err != nil || !providers.SameAntigravityAccount(before, saved) {
		q.Status = "unavailable"
		q.Error = "Antigravity login changed; refresh usage"
		return q
	}
	fingerprint := antigravityFingerprint(before)
	s.mu.Lock()
	held := s.agySignInHolds[fingerprint]
	s.mu.Unlock()
	if held {
		q.Status = "unavailable"
		q.Error = "Sign in to Antigravity, then refresh usage"
		return q
	}
	path, err := exec.LookPath("agy")
	if err != nil {
		q.Status = "unavailable"
		q.Error = "agy CLI not found"
		return q
	}
	res, email := s.runAntigravityUsageProbe(ctx, path, append(os.Environ(), "AGY_CLI_DISABLE_AUTO_UPDATE=true"))
	after, _, readErr := providers.ReadActiveAntigravityToken()
	if readErr != nil || !providers.SameAntigravityAccount(before, after) || (email != "" && acc.Email != "" && !strings.EqualFold(email, acc.Email)) {
		q.Status = "unavailable"
		q.Error = "Antigravity login changed while reading quota; refresh usage"
		return q
	}
	res.AccountID = q.AccountID
	res.DisplayName = q.DisplayName
	res.Email = q.Email
	res.IsDefault = true
	if res.Status == "ok" {
		// CLI refreshes belong to the same OAuth grant, and are kept in the encrypted snapshot.
		if err := accounts.SaveAntigravityCredential(acc.HomePath, after); err != nil {
			res.Status = "error"
			res.Error = "Could not preserve refreshed Antigravity credentials"
			return res
		}
		res.PlanLabel, res.PlanType = s.fetchAntigravityPlan(ctx, after)
		if res.PlanLabel == "" {
			res.PlanLabel, res.PlanType = q.PlanLabel, q.PlanType
		}
		providers.SaveAntigravityPlan(acc.HomePath, providers.AntigravityPlanMetadata{Email: acc.Email, Label: res.PlanLabel, Type: res.PlanType})
		if data, err := json.Marshal(res); err == nil {
			_ = providers.AtomicAntigravityFile(filepath.Join(acc.HomePath, "quota.json"), data)
		}
	} else if res.FailureKind == "missing-credentials" {
		s.mu.Lock()
		if s.agySignInHolds == nil {
			s.agySignInHolds = map[string]bool{}
		}
		s.agySignInHolds[antigravityFingerprint(after)] = true
		s.mu.Unlock()
	}
	if res.PlanLabel == "" {
		res.PlanLabel = q.PlanLabel
	}
	return res
}

func antigravityFingerprint(raw []byte) string {
	sum := sha256.Sum256(raw)
	return fmt.Sprintf("%x", sum[:])
}

func (s *Service) fetchAntigravityQuota(ctx context.Context) *AccountQuota {
	q := AccountQuota{AccountID: "antigravity", Provider: "antigravity", DisplayName: "Antigravity (AGY)", IsDefault: true, UpdatedAt: time.Now().UnixMilli()}
	providers.AntigravityKeyringMu.Lock()
	defer providers.AntigravityKeyringMu.Unlock()
	before, _, err := providers.ReadActiveAntigravityToken()
	if err != nil {
		q.Status = "unavailable"
		q.Error = "Sign in to Antigravity to read quota"
		q.FailureKind = "missing-credentials"
		return &q
	}
	meta := providers.ReadAntigravityIdentityFromBytes(before)
	q.Email = meta.Email
	if meta.Email != "" {
		q.DisplayName = meta.Email
	}
	fingerprint := antigravityFingerprint(before)
	s.mu.Lock()
	held := s.agySignInHolds[fingerprint]
	s.mu.Unlock()
	if held {
		q.Status = "unavailable"
		q.Error = "Sign in to Antigravity, then refresh usage"
		return &q
	}
	path, err := exec.LookPath("agy")
	if err != nil {
		q.Status = "unavailable"
		q.Error = "agy CLI not found"
		return &q
	}
	res, email := s.runAntigravityUsageProbe(ctx, path, append(os.Environ(), "AGY_CLI_DISABLE_AUTO_UPDATE=true"))
	after, _, err := providers.ReadActiveAntigravityToken()
	if err != nil || !providers.SameAntigravityAccount(before, after) || email != "" && meta.Email != "" && !strings.EqualFold(email, meta.Email) {
		q.Status = "unavailable"
		q.Error = "Antigravity login changed while reading quota; refresh usage"
		return &q
	}
	res.AccountID = q.AccountID
	res.DisplayName = q.DisplayName
	res.Email = q.Email
	res.IsDefault = true
	if res.Status == "ok" {
		res.PlanLabel, res.PlanType = s.fetchAntigravityPlan(ctx, after)
	}
	if res.FailureKind == "missing-credentials" {
		s.mu.Lock()
		if s.agySignInHolds == nil {
			s.agySignInHolds = map[string]bool{}
		}
		s.agySignInHolds[antigravityFingerprint(after)] = true
		s.mu.Unlock()
	}
	return &res
}

func (s *Service) runAntigravityUsageProbe(ctx context.Context, path string, env []string) (AccountQuota, string) {
	q := AccountQuota{
		Provider:  "antigravity",
		UpdatedAt: time.Now().UnixMilli(),
	}

	cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	versionCmd := config.HideWindow(exec.CommandContext(cctx, path, "--version"))
	versionCmd.Env = env
	versionOut, versionErr := boundedAntigravityOutput(versionCmd)
	version := regexp.MustCompile(`\d+\.\d+\.\d+`).FindString(string(versionOut))
	args, versionOK := antigravityUsageArguments(version)
	if versionErr != nil || !versionOK {
		q.Status = "unavailable"
		q.Error = "Antigravity quota requires agy 1.1.11 or newer with a readable version"
		q.FailureKind = "cli-unavailable"
		return q, ""
	}
	runtimeKey := path + ":" + version
	s.mu.Lock()
	unsupported := s.agyUnsupported[runtimeKey]
	s.mu.Unlock()
	if unsupported {
		q.Status = "unavailable"
		q.Error = "This agy runtime does not support quota reads"
		q.FailureKind = "unsupported-command"
		return q, ""
	}

	// Status is read-only and must succeed before any background quota request.
	// Never fall back to a print prompt: it can open OAuth in the browser.
	statusCmd := config.HideWindow(exec.CommandContext(cctx, path, "login", "--status"))
	statusCmd.Env = env
	statusOut, statusErr := boundedAntigravityOutput(statusCmd)
	if statusErr != nil {
		q.Status = "unavailable"
		q.Error = "Antigravity is not signed in or its credentials have expired; sign in using Add account"
		q.FailureKind = "missing-credentials"
		return q, ""
	}
	authedEmail := ""
	if _, rest, ok := strings.Cut(string(statusOut), "Signed in as "); ok {
		if fields := strings.Fields(rest); len(fields) > 0 {
			authedEmail = fields[0]
		}
	}
	cmd := config.HideWindow(exec.CommandContext(cctx, path, args...))
	cmd.Env = env
	out, err := boundedAntigravityOutput(cmd)
	if err != nil && len(out) == 0 {
		q.Status = "error"
		q.Error = err.Error()
		return q, authedEmail
	}

	var envelope struct {
		Status  string `json:"status"`
		Command *struct {
			Name string `json:"name"`
			Data *struct {
				Groups []struct {
					Name    string `json:"name"`
					Buckets []struct {
						ID                string   `json:"id"`
						Name              string   `json:"name"`
						Window            string   `json:"window"`
						RemainingFraction *float64 `json:"remaining_fraction"`
						ResetTime         string   `json:"reset_time"`
						Disabled          bool     `json:"disabled"`
					} `json:"buckets"`
				} `json:"groups"`
			} `json:"data"`
		} `json:"command"`
	}

	// Find JSON line in stdout
	lines := strings.Split(string(out), "\n")
	parsedOK := false
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "{") {
			continue
		}
		if json.Unmarshal([]byte(line), &envelope) == nil && envelope.Status == "SUCCESS" && envelope.Command != nil && envelope.Command.Data != nil {
			parsedOK = true
			break
		}
	}
	if !parsedOK {
		q.Status = "unavailable"
		q.Error = "Could not read Antigravity usage quota"
		lower := strings.ToLower(string(out))
		if strings.Contains(lower, "sign in") || strings.Contains(lower, "not logged") || strings.Contains(lower, "oauth") {
			q.FailureKind = "missing-credentials"
		}
		var turn struct {
			NumTurns       int    `json:"num_turns"`
			ConversationID string `json:"conversation_id"`
		}
		for _, line := range lines {
			if json.Unmarshal([]byte(strings.TrimSpace(line)), &turn) == nil && (turn.NumTurns > 0 || turn.ConversationID != "") {
				s.mu.Lock()
				if s.agyUnsupported == nil {
					s.agyUnsupported = map[string]bool{}
				}
				s.agyUnsupported[runtimeKey] = true
				s.mu.Unlock()
				q.FailureKind = "unsupported-command"
				q.Error = "This agy runtime started a model turn instead of reading quota; automatic probes stopped"
				break
			}
		}
		return q, authedEmail
	}

	var maxSessionUsed float64 = -1
	var maxWeeklyUsed float64 = -1
	var bestSession *RateLimitWindow
	var bestWeekly *RateLimitWindow

	for _, grp := range envelope.Command.Data.Groups {
		for _, b := range grp.Buckets {
			if b.Disabled || b.RemainingFraction == nil {
				continue
			}
			rem := math.Max(0, math.Min(100, math.Round((*b.RemainingFraction)*1000)/10))
			used := math.Max(0, math.Min(100, math.Round((1.0-*b.RemainingFraction)*1000)/10))
			winMins := 0
			if b.Window == "5h" {
				winMins = 300
			} else if b.Window == "weekly" {
				winMins = 10080
			}
			var resetsMs int64
			if b.ResetTime != "" && !strings.HasPrefix(b.ResetTime, "1970-01-01") {
				if t, terr := time.Parse(time.RFC3339, b.ResetTime); terr == nil {
					resetsMs = t.UnixMilli()
				}
			}
			label := grp.Name
			if b.Window == "5h" {
				label += " (5h)"
			} else if b.Window == "weekly" {
				label += " (Weekly)"
			} else if b.Name != "" {
				label += " · " + b.Name
			}
			bucket := RateLimitBucket{
				ID:               b.ID,
				Name:             label,
				Group:            grp.Name,
				WindowName:       b.Name,
				UsedPercent:      used,
				RemainingPercent: rem,
				WindowMinutes:    winMins,
				ResetsAt:         resetsMs,
			}
			q.Buckets = append(q.Buckets, bucket)

			w := &RateLimitWindow{
				UsedPercent:      used,
				RemainingPercent: rem,
				WindowMinutes:    winMins,
				ResetsAt:         resetsMs,
			}
			if winMins == 300 && used > maxSessionUsed {
				maxSessionUsed = used
				bestSession = w
			} else if winMins == 10080 && used > maxWeeklyUsed {
				maxWeeklyUsed = used
				bestWeekly = w
			}
		}
	}

	q.SessionWindow = bestSession
	q.WeeklyWindow = bestWeekly
	if len(q.Buckets) == 0 {
		q.Status = "unavailable"
		q.Error = "Antigravity returned no quota buckets"
		return q, authedEmail
	}
	q.Status = "ok"
	return q, authedEmail
}

func antigravityUsageArguments(version string) ([]string, bool) {
	var major, minor, patch int
	if _, err := fmt.Sscanf(version, "%d.%d.%d", &major, &minor, &patch); err != nil {
		return nil, false
	}
	atLeast := func(a, b, c int) bool { return major > a || major == a && (minor > b || minor == b && patch >= c) }
	if atLeast(1, 5, 22) {
		return []string{"usage", "--json"}, true
	}
	if atLeast(1, 1, 11) {
		return []string{"-p", "/usage", "--output-format", "json", "--print-timeout", "20s"}, true
	}
	return nil, false
}

type antigravityOutput struct{ data []byte }

func (b *antigravityOutput) Write(p []byte) (int, error) {
	n := len(p)
	room := 512*1024 - len(b.data)
	if room > len(p) {
		room = len(p)
	}
	if room > 0 {
		b.data = append(b.data, p[:room]...)
	}
	return n, nil
}
func boundedAntigravityOutput(cmd *exec.Cmd) ([]byte, error) {
	var out antigravityOutput
	cmd.Stdout = &out
	cmd.Stderr = &out
	err := cmd.Run()
	return out.data, err
}

// Model pricing table per 1M tokens (synced with Tako's codex-model-pricing.ts)
type tokenRates struct {
	input       float64
	cachedInput float64
	output      float64
	longInput   float64
	longCached  float64
	longOutput  float64
}

var codexModelRates = map[string]tokenRates{
	"gpt-5":               {input: 1.25, cachedInput: 0.125, output: 10},
	"gpt-5.1":             {input: 1.25, cachedInput: 0.125, output: 10},
	"gpt-5.1-codex":       {input: 1.25, cachedInput: 0.125, output: 10},
	"gpt-5.1-codex-max":   {input: 1.25, cachedInput: 0.125, output: 10},
	"gpt-5.2":             {input: 1.75, cachedInput: 0.175, output: 14},
	"gpt-5.2-pro":         {input: 21, cachedInput: 21, output: 168},
	"gpt-5.2-codex":       {input: 1.75, cachedInput: 0.175, output: 14},
	"gpt-5.3":             {input: 1.75, cachedInput: 0.175, output: 14},
	"gpt-5.3-codex":       {input: 1.75, cachedInput: 0.175, output: 14},
	"gpt-5.3-codex-spark": {input: 1.75, cachedInput: 0.175, output: 14},
	"gpt-5.4-mini":        {input: 0.75, cachedInput: 0.075, output: 4.5},
	"gpt-5.4-nano":        {input: 0.2, cachedInput: 0.02, output: 1.25},
	"gpt-5.4-pro":         {input: 30, cachedInput: 30, output: 180, longInput: 60, longCached: 60, longOutput: 270},
	"gpt-5.4":             {input: 2.5, cachedInput: 0.25, output: 15, longInput: 5, longCached: 0.5, longOutput: 22.5},
	"gpt-5.5-pro":         {input: 30, cachedInput: 30, output: 180, longInput: 60, longCached: 60, longOutput: 270},
	"gpt-5.5":             {input: 5, cachedInput: 0.5, output: 30, longInput: 10, longCached: 1, longOutput: 45},
	"gpt-5.6-sol":         {input: 4, cachedInput: 0.4, output: 20, longInput: 8, longCached: 0.8, longOutput: 30},
	"gpt-5.6-terra":       {input: 2, cachedInput: 0.2, output: 12, longInput: 4, longCached: 0.4, longOutput: 18},
	"gpt-5.6-luna":        {input: 0.2, cachedInput: 0.02, output: 1.2, longInput: 0.4, longCached: 0.04, longOutput: 1.8},
	"gpt-6-astra":         {input: 10, cachedInput: 1, output: 50, longInput: 20, longCached: 2, longOutput: 75},
	"gpt-6-sol":           {input: 2, cachedInput: 0.2, output: 10, longInput: 4, longCached: 0.4, longOutput: 15},
	"gpt-6.1-sol":         {input: 2, cachedInput: 0.1, output: 10, longInput: 4, longCached: 0.2, longOutput: 15},
	"gpt-6-luna":          {input: 0.1, cachedInput: 0.01, output: 0.5, longInput: 0.2, longCached: 0.02, longOutput: 0.75},
}

var codexModelPrefixesDesc = func() []string {
	keys := make([]string, 0, len(codexModelRates))
	for k := range codexModelRates {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		if len(keys[i]) != len(keys[j]) {
			return len(keys[i]) > len(keys[j])
		}
		return keys[i] < keys[j]
	})
	return keys
}()

func normalizeModelForPricing(raw string) string {
	m := strings.ToLower(strings.TrimSpace(raw))
	if m == "" {
		return "gpt-5.3-codex"
	}
	if idx := strings.Index(m, "("); idx > 0 {
		m = strings.TrimSpace(m[:idx])
	}
	for _, tier := range []string{"-minimal", "-low", "-medium", "-high", "-xhigh", "-auto", "-none"} {
		m = strings.TrimSuffix(m, tier)
	}
	if _, exact := codexModelRates[m]; exact {
		return m
	}
	for _, prefix := range codexModelPrefixesDesc {
		if strings.HasPrefix(m, prefix+"-") {
			return prefix
		}
	}
	return "gpt-5.3-codex"
}

func estimateEventCostUSD(model string, input, cached, output int64, isLong bool) float64 {
	norm := normalizeModelForPricing(model)
	r, ok := codexModelRates[norm]
	if !ok {
		r = codexModelRates["gpt-5.3-codex"]
	}
	if cached > input {
		cached = input
	}
	if cached < 0 {
		cached = 0
	}
	nonCached := input - cached
	if nonCached < 0 {
		nonCached = 0
	}
	inRate, cacheRate, outRate := r.input, r.cachedInput, r.output
	if isLong && r.longInput > 0 {
		inRate, cacheRate, outRate = r.longInput, r.longCached, r.longOutput
	}
	return (float64(nonCached)*inRate + float64(cached)*cacheRate + float64(output)*outRate) / 1_000_000.0
}

func (s *Service) computeTokenAnalytics(
	ctx context.Context,
	rangeFilter string,
) (TokenAnalyticsSummary, []DailyTokenPoint, []BreakdownRow, []BreakdownRow, []SessionUsageRow) {
	accs, _ := s.accounts.List("codex")
	prjs, _ := s.projects.List()

	var cutoff time.Time
	now := time.Now()
	switch rangeFilter {
	case "7d":
		cutoff = now.AddDate(0, 0, -7)
	case "30d":
		cutoff = now.AddDate(0, 0, -30)
	case "90d":
		cutoff = now.AddDate(0, 0, -90)
	default:
		rangeFilter = "all"
	}

	projLabelCache := make(map[string]string, 32)
	resolveProjectLabel := func(rawCwd string) string {
		if strings.TrimSpace(rawCwd) == "" {
			return "Unassigned"
		}
		if cached, ok := projLabelCache[rawCwd]; ok {
			return cached
		}
		label := rawCwd
		canon := strings.ToLower(config.CanonicalizePath(rawCwd))
		matched := false
		for _, p := range prjs {
			pCanon := strings.ToLower(p.CanonicalPath)
			if canon == pCanon || strings.HasPrefix(canon, pCanon+string(os.PathSeparator)) {
				label = p.Name
				matched = true
				break
			}
		}
		if !matched {
			base := filepath.Base(strings.TrimRight(rawCwd, `/\`))
			if base != "" && base != "." {
				label = base
			}
		}
		projLabelCache[rawCwd] = label
		return label
	}

	var allSessions []parsedSessionFile
	var scannedDirs []os.FileInfo

	for _, acc := range accs {
		if acc.HomePath == "" {
			continue
		}
		for _, sub := range []string{"sessions", "archived_sessions"} {
			dir := filepath.Join(acc.HomePath, sub)
			info, err := os.Stat(dir)
			if err != nil || !info.IsDir() {
				continue
			}
			// Deduplicate shared NTFS junctions so accounts sharing sessions/ never N-count tokens
			alreadyScanned := false
			for _, prev := range scannedDirs {
				if os.SameFile(prev, info) {
					alreadyScanned = true
					break
				}
			}
			if alreadyScanned {
				continue
			}
			scannedDirs = append(scannedDirs, info)
			walkSessionFiles := func(p string, d fs.DirEntry, err error) error {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				if err != nil || d.IsDir() || !strings.HasSuffix(strings.ToLower(d.Name()), ".jsonl") {
					return nil
				}
				fInfo, err := d.Info()
				if err != nil {
					return nil
				}
				mtimeNs := fInfo.ModTime().UnixNano()

				s.mu.Lock()
				cached, found := s.fileCache[p]
				s.mu.Unlock()

				if found && cached.mtimeNs == mtimeNs {
					if cached.valid {
						cp := cached.session
						cp.accountName = acc.DisplayName
						allSessions = append(allSessions, cp)
					}
					return nil
				}

				parsed, ok := parseCodexUsageFile(p, acc.ID, acc.DisplayName)
				s.mu.Lock()
				s.fileCache[p] = parsedFileCacheEntry{
					mtimeNs: mtimeNs,
					session: parsed,
					valid:   ok,
				}
				s.mu.Unlock()

				if ok {
					allSessions = append(allSessions, parsed)
				}
				return nil
			}
			// Read top-level entries via os.ReadDir so Windows NTFS Directory Junctions are traversed
			if topEntries, rErr := os.ReadDir(dir); rErr == nil {
				for _, entry := range topEntries {
					child := filepath.Join(dir, entry.Name())
					if entry.IsDir() {
						_ = filepath.WalkDir(child, walkSessionFiles)
					} else {
						_ = walkSessionFiles(child, entry, nil)
					}
				}
			}
		}
	}

	summary := TokenAnalyticsSummary{Range: rangeFilter}
	dailyMap := make(map[string]*DailyTokenPoint)
	modelMap := make(map[string]*BreakdownRow)
	modelSessSet := make(map[string]map[string]struct{})
	projMap := make(map[string]*BreakdownRow)
	projSessSet := make(map[string]map[string]struct{})
	var sessionRows []SessionUsageRow

	for _, sess := range allSessions {
		var sRow SessionUsageRow
		sRow.SessionID = sess.sessionID
		sRow.AccountName = sess.accountName
		sRow.Model = sess.model
		if sRow.Model == "" {
			sRow.Model = "gpt-5.3-codex"
		}
		sRow.ProjectLabel = resolveProjectLabel(sess.cwd)
		var latestEv time.Time

		for _, ev := range sess.events {
			if !cutoff.IsZero() && ev.timestamp.Before(cutoff) {
				continue
			}
			if ev.timestamp.After(latestEv) {
				latestEv = ev.timestamp
			}
			sRow.Events++
			sRow.InputTokens += ev.inputTokens
			sRow.CachedInputTokens += ev.cachedInputTokens
			sRow.OutputTokens += ev.outputTokens
			sRow.ReasoningOutputTokens += ev.reasoningTokens
			sRow.TotalTokens += ev.totalTokens
			sRow.EstimatedCostUSD += ev.costUSD

			summary.Events++
			summary.InputTokens += ev.inputTokens
			summary.CachedInputTokens += ev.cachedInputTokens
			summary.OutputTokens += ev.outputTokens
			summary.ReasoningOutputTokens += ev.reasoningTokens
			summary.TotalTokens += ev.totalTokens
			summary.EstimatedCostUSD += ev.costUSD

			// Daily
			dp, ok := dailyMap[ev.day]
			if !ok {
				dp = &DailyTokenPoint{Day: ev.day}
				dailyMap[ev.day] = dp
			}
			dp.InputTokens += ev.inputTokens
			dp.CachedInputTokens += ev.cachedInputTokens
			dp.OutputTokens += ev.outputTokens
			dp.ReasoningOutputTokens += ev.reasoningTokens
			dp.TotalTokens += ev.totalTokens
			dp.EstimatedCostUSD += ev.costUSD

			// By Model
			mKey := ev.model
			if mKey == "" {
				mKey = sRow.Model
			}
			mr, ok := modelMap[mKey]
			if !ok {
				mr = &BreakdownRow{Key: mKey, Label: mKey}
				modelMap[mKey] = mr
				modelSessSet[mKey] = make(map[string]struct{})
			}
			mr.Events++
			mr.InputTokens += ev.inputTokens
			mr.CachedInputTokens += ev.cachedInputTokens
			mr.OutputTokens += ev.outputTokens
			mr.ReasoningOutputTokens += ev.reasoningTokens
			mr.TotalTokens += ev.totalTokens
			mr.EstimatedCostUSD += ev.costUSD
			modelSessSet[mKey][sess.sessionID] = struct{}{}

			// By Project
			pKey := resolveProjectLabel(ev.cwd)
			pr, ok := projMap[pKey]
			if !ok {
				pr = &BreakdownRow{Key: pKey, Label: pKey}
				projMap[pKey] = pr
				projSessSet[pKey] = make(map[string]struct{})
			}
			pr.Events++
			pr.InputTokens += ev.inputTokens
			pr.CachedInputTokens += ev.cachedInputTokens
			pr.OutputTokens += ev.outputTokens
			pr.ReasoningOutputTokens += ev.reasoningTokens
			pr.TotalTokens += ev.totalTokens
			pr.EstimatedCostUSD += ev.costUSD
			projSessSet[pKey][sess.sessionID] = struct{}{}
		}

		if sRow.Events > 0 {
			summary.Sessions++
			if !latestEv.IsZero() {
				sRow.LastActiveAt = latestEv.UTC().Format(time.RFC3339)
			} else if !sess.lastActive.IsZero() {
				sRow.LastActiveAt = sess.lastActive.UTC().Format(time.RFC3339)
			}
			sRow.EstimatedCostUSD = math.Round(sRow.EstimatedCostUSD*10000) / 10000
			sessionRows = append(sessionRows, sRow)
		}
	}

	summary.EstimatedCostUSD = math.Round(summary.EstimatedCostUSD*100) / 100

	daily := make([]DailyTokenPoint, 0, len(dailyMap))
	for _, dp := range dailyMap {
		dp.EstimatedCostUSD = math.Round(dp.EstimatedCostUSD*100) / 100
		daily = append(daily, *dp)
	}
	sort.Slice(daily, func(i, j int) bool { return daily[i].Day < daily[j].Day })

	models := make([]BreakdownRow, 0, len(modelMap))
	for k, mr := range modelMap {
		mr.Sessions = len(modelSessSet[k])
		mr.EstimatedCostUSD = math.Round(mr.EstimatedCostUSD*100) / 100
		models = append(models, *mr)
	}
	sort.Slice(models, func(i, j int) bool { return models[i].TotalTokens > models[j].TotalTokens })
	if len(models) > 0 {
		summary.TopModel = models[0].Label
	}

	projs := make([]BreakdownRow, 0, len(projMap))
	for k, pr := range projMap {
		pr.Sessions = len(projSessSet[k])
		pr.EstimatedCostUSD = math.Round(pr.EstimatedCostUSD*100) / 100
		projs = append(projs, *pr)
	}
	sort.Slice(projs, func(i, j int) bool { return projs[i].TotalTokens > projs[j].TotalTokens })
	if len(projs) > 0 {
		summary.TopProject = projs[0].Label
	}

	sort.Slice(sessionRows, func(i, j int) bool { return sessionRows[i].LastActiveAt > sessionRows[j].LastActiveAt })
	if len(sessionRows) > 25 {
		sessionRows = sessionRows[:25]
	}

	return summary, daily, models, projs, sessionRows
}

type rawTokenUsage struct {
	InputTokens           int64 `json:"input_tokens"`
	CachedInputTokens     int64 `json:"cached_input_tokens"`
	OutputTokens          int64 `json:"output_tokens"`
	ReasoningOutputTokens int64 `json:"reasoning_output_tokens"`
	TotalTokens           int64 `json:"total_tokens"`
}

func parseCodexUsageFile(path, accountID, accountName string) (parsedSessionFile, bool) {
	var res parsedSessionFile
	res.accountID = accountID
	res.accountName = accountName
	res.sessionID = filepath.Base(path)

	f, err := os.Open(path)
	if err != nil {
		return res, false
	}
	defer f.Close()

	reader := bufio.NewReaderSize(f, 64*1024)
	var prevTotals *rawTokenUsage
	var curModel string
	var curCwd string

	for {
		line, rerr := reader.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := strings.TrimSpace(string(line))
			if trimmed != "" {
				var row struct {
					Timestamp string          `json:"timestamp"`
					Type      string          `json:"type"`
					Payload   json.RawMessage `json:"payload"`
				}
				if json.Unmarshal([]byte(trimmed), &row) == nil {
					var ts time.Time
					if row.Timestamp != "" {
						if t, terr := time.Parse(time.RFC3339Nano, row.Timestamp); terr == nil {
							ts = t
							res.lastActive = t
						} else if t, terr := time.Parse(time.RFC3339, row.Timestamp); terr == nil {
							ts = t
							res.lastActive = t
						}
					}

					switch row.Type {
					case "session_meta":
						var meta struct {
							ID        string `json:"id"`
							SessionID string `json:"session_id"`
							CWD       string `json:"cwd"`
						}
						if json.Unmarshal(row.Payload, &meta) == nil {
							if meta.SessionID != "" {
								res.sessionID = meta.SessionID
							} else if meta.ID != "" {
								res.sessionID = meta.ID
							}
							if meta.CWD != "" {
								res.cwd = meta.CWD
								curCwd = meta.CWD
							}
						}
					case "turn_context":
						var tc struct {
							CWD   string `json:"cwd"`
							Model string `json:"model"`
						}
						if json.Unmarshal(row.Payload, &tc) == nil {
							if tc.CWD != "" {
								curCwd = tc.CWD
								if res.cwd == "" {
									res.cwd = tc.CWD
								}
							}
							if tc.Model != "" {
								curModel = tc.Model
								res.model = tc.Model
							}
						}
					case "event_msg":
						var ev struct {
							Type  string `json:"type"`
							Model string `json:"model"`
							Info  *struct {
								Model           string         `json:"model"`
								TotalTokenUsage *rawTokenUsage `json:"total_token_usage"`
								LastTokenUsage  *rawTokenUsage `json:"last_token_usage"`
							} `json:"info"`
						}
						if json.Unmarshal(row.Payload, &ev) == nil && ev.Type == "token_count" && ev.Info != nil {
							if ev.Info.Model != "" {
								curModel = ev.Info.Model
								res.model = ev.Info.Model
							} else if ev.Model != "" {
								curModel = ev.Model
								res.model = ev.Model
							}

							var delta rawTokenUsage
							hasDelta := false
							tot := ev.Info.TotalTokenUsage
							last := ev.Info.LastTokenUsage

							if tot != nil && prevTotals != nil {
								dIn := tot.InputTokens - prevTotals.InputTokens
								dCache := tot.CachedInputTokens - prevTotals.CachedInputTokens
								dOut := tot.OutputTokens - prevTotals.OutputTokens
								dReason := tot.ReasoningOutputTokens - prevTotals.ReasoningOutputTokens
								dTot := tot.TotalTokens - prevTotals.TotalTokens
								if dIn >= 0 && dOut >= 0 && dTot >= 0 {
									delta = rawTokenUsage{
										InputTokens:           dIn,
										CachedInputTokens:     dCache,
										OutputTokens:          dOut,
										ReasoningOutputTokens: dReason,
										TotalTokens:           dTot,
									}
									hasDelta = true
								} else if last != nil {
									delta = *last
									hasDelta = true
								}
								cp := *tot
								prevTotals = &cp
							} else if last != nil {
								delta = *last
								hasDelta = true
								if tot != nil {
									cp := *tot
									prevTotals = &cp
								}
							} else if tot != nil {
								delta = *tot
								hasDelta = true
								cp := *tot
								prevTotals = &cp
							}

							if hasDelta {
								if delta.CachedInputTokens > delta.InputTokens {
									delta.CachedInputTokens = delta.InputTokens
								}
								if delta.TotalTokens == 0 {
									delta.TotalTokens = delta.InputTokens + delta.OutputTokens
								}
								if delta.TotalTokens > 0 {
									if ts.IsZero() {
										ts = time.Now()
									}
									isLong := last != nil && delta.InputTokens > longContextThresholdToken
									m := curModel
									if m == "" {
										m = "gpt-5.3-codex"
									}
									c := curCwd
									if c == "" {
										c = res.cwd
									}
									res.events = append(res.events, parsedTokenEvent{
										timestamp:         ts,
										day:               ts.Local().Format("2006-01-02"),
										model:             m,
										cwd:               c,
										inputTokens:       delta.InputTokens,
										cachedInputTokens: delta.CachedInputTokens,
										outputTokens:      delta.OutputTokens,
										reasoningTokens:   delta.ReasoningOutputTokens,
										totalTokens:       delta.TotalTokens,
										costUSD:           estimateEventCostUSD(m, delta.InputTokens, delta.CachedInputTokens, delta.OutputTokens, isLong),
									})
								}
							}
						}
					}
				}
			}
		}
		if rerr != nil {
			break
		}
	}

	return res, len(res.events) > 0
}
