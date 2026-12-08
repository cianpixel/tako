package usage

import (
	"context"
	"fmt"
	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/projects"
	"github.com/cianpixel/tako/internal/storage"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func usageFixture(t *testing.T) (*Service, func(int)) {
	t.Helper()
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	home := filepath.Join(root, "home")
	dir := filepath.Join(home, "sessions")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	_, err = db.SQL.Exec(`INSERT INTO accounts(id,provider,display_name,home_path,source_type,status,created_at,updated_at) VALUES('fixture','codex','Fixture',?,'imported','ready','now','now')`, home)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "fixture.jsonl")
	write := func(tokens int) {
		timestamp := time.Now().UTC().Format(time.RFC3339Nano)
		data := fmt.Sprintf("{\"timestamp\":%q,\"type\":\"session_meta\",\"payload\":{\"id\":\"fixture\"}}\n{\"timestamp\":%q,\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"model\":\"gpt-5\",\"last_token_usage\":{\"input_tokens\":%d,\"total_tokens\":%d}}}}\n", timestamp, timestamp, tokens, tokens)
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		modified := time.Now().Add(time.Duration(tokens) * time.Millisecond)
		if err := os.Chtimes(path, modified, modified); err != nil {
			t.Fatal(err)
		}
	}
	return NewService(accounts.NewService(db.SQL, root), projects.NewService(db.SQL)), write
}

func TestAnalyticsCacheRefreshExpiryAndCancellation(t *testing.T) {
	svc, write := usageFixture(t)
	write(100)
	initial, _, _, _, _ := svc.cachedTokenAnalytics(context.Background(), "30d", false)
	if initial.TotalTokens != 100 {
		t.Fatalf("initial total %d", initial.TotalTokens)
	}
	write(250)
	cached, _, _, _, _ := svc.cachedTokenAnalytics(context.Background(), "30d", false)
	if cached.TotalTokens != 100 {
		t.Fatal("warm request repeated analytics")
	}
	fresh, _, _, _, _ := svc.cachedTokenAnalytics(context.Background(), "30d", true)
	if fresh.TotalTokens != 250 {
		t.Fatal("explicit refresh ignored file changes")
	}
	write(400)
	svc.mu.Lock()
	entry := svc.analyticsCache["30d"]
	entry.at = time.Now().Add(-analyticsCacheTTL)
	svc.analyticsCache["30d"] = entry
	svc.mu.Unlock()
	expired, _, _, _, _ := svc.cachedTokenAnalytics(context.Background(), "30d", false)
	if expired.TotalTokens != 400 {
		t.Fatal("expired analytics did not refresh")
	}
	release, err := svc.acquireWork(context.Background(), &svc.analyticsGate)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	done := make(chan struct{})
	go func() { defer close(done); svc.cachedTokenAnalytics(ctx, "7d", true) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("cancelled waiter blocked")
	}
	release()
	svc.mu.Lock()
	_, exists := svc.analyticsCache["7d"]
	svc.mu.Unlock()
	if exists {
		t.Fatal("cancelled computation cached")
	}
}

func TestConcurrentAnalyticsSharesCachedComputation(t *testing.T) {
	svc, write := usageFixture(t)
	write(123)
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			value, _, _, _, _ := svc.cachedTokenAnalytics(context.Background(), "30d", false)
			if value.TotalTokens != 123 {
				t.Error(value.TotalTokens)
			}
		}()
	}
	wg.Wait()
	if len(svc.analyticsCache) != 1 {
		t.Fatal("unbounded analytics cache")
	}
}

type quotaTestTransport func(*http.Request) (*http.Response, error)

func (transport quotaTestTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func TestConcurrentQuotaRequestsShareOneFetch(t *testing.T) {
	svc, _ := usageFixture(t)
	t.Setenv("PATH", t.TempDir()) // Never launch the real AGY CLI from a quota unit test.
	acc, err := svc.accounts.Get("fixture")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(acc.HomePath, "auth.json"), []byte(`{"tokens":{"access_token":"fixture-token","account_id":"fixture"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	svc.httpCli = &http.Client{Transport: quotaTestTransport(func(request *http.Request) (*http.Response, error) {
		calls.Add(1)
		time.Sleep(20 * time.Millisecond)
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"plan_type":"pro","rate_limit":{"primary_window":{"used_percent":12,"limit_window_seconds":18000}}}`))}, nil
	})}
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			quotas, _, _ := svc.getRateLimits(context.Background(), false)
			if len(quotas) != 1 || quotas[0].Status != "ok" {
				t.Errorf("quota: %+v", quotas)
			}
		}()
	}
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatal("duplicated quota HTTP calls", calls.Load())
	}
	svc.getRateLimits(context.Background(), true)
	if calls.Load() != 2 {
		t.Fatal("explicit refresh ignored")
	}
	release, err := svc.acquireWork(context.Background(), &svc.quotaGate)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	done := make(chan struct{})
	go func() { defer close(done); svc.getRateLimits(ctx, true) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("cancelled quota waiter blocked")
	}
	release()
	if calls.Load() != 2 {
		t.Fatal("cancelled waiter fetched quota")
	}
}
