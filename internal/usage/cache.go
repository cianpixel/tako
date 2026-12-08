package usage

import (
	"context"
	"time"
)

type analyticsCacheEntry struct {
	at       time.Time
	summary  TokenAnalyticsSummary
	daily    []DailyTokenPoint
	models   []BreakdownRow
	projects []BreakdownRow
	recent   []SessionUsageRow
}

// Gates serialize expensive work only, never HTTP response encoding or database
// readers. Waiting callers can cancel without starting more filesystem/CLI work.
func (s *Service) acquireWork(ctx context.Context, slot *chan struct{}) (func(), error) {
	s.mu.Lock()
	if *slot == nil {
		*slot = make(chan struct{}, 1)
	}
	gate := *slot
	s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	select {
	case gate <- struct{}{}:
		return func() { <-gate }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *Service) cachedTokenAnalytics(ctx context.Context, filter string, force bool) (TokenAnalyticsSummary, []DailyTokenPoint, []BreakdownRow, []BreakdownRow, []SessionUsageRow) {
	switch filter {
	case "":
		filter = "30d"
	case "7d", "30d", "90d":
	default:
		filter = "all"
	}
	requestedAt := time.Now()
	release, err := s.acquireWork(ctx, &s.analyticsGate)
	if err != nil {
		return TokenAnalyticsSummary{}, nil, nil, nil, nil
	}
	defer release()
	s.mu.Lock()
	cached, found := s.analyticsCache[filter]
	s.mu.Unlock()
	if found && time.Since(cached.at) < analyticsCacheTTL && (!force || cached.at.After(requestedAt)) {
		return cached.summary, cached.daily, cached.models, cached.projects, cached.recent
	}
	summary, daily, models, projects, recent := s.computeTokenAnalytics(ctx, filter)
	if ctx.Err() == nil {
		s.mu.Lock()
		if s.analyticsCache == nil {
			s.analyticsCache = make(map[string]analyticsCacheEntry)
		}
		s.analyticsCache[filter] = analyticsCacheEntry{at: time.Now(), summary: summary, daily: daily, models: models, projects: projects, recent: recent}
		s.mu.Unlock()
	}
	return summary, daily, models, projects, recent
}
