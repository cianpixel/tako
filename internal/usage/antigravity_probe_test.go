package usage

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/providers"
)

// Exercise the actual subprocess boundary without accessing host credentials or OAuth.
func TestMain(m *testing.M) {
	if os.Getenv("TAKO_AGY_TEST_HELPER") == "1" {
		args := strings.Join(os.Args[1:], " ")
		f, _ := os.OpenFile(os.Getenv("TAKO_AGY_TEST_TRACE"), os.O_APPEND|os.O_WRONLY|os.O_CREATE, 0600)
		if f != nil {
			fmt.Fprintln(f, args)
			f.Close()
		}
		switch args {
		case "--version":
			version := os.Getenv("TAKO_AGY_TEST_VERSION")
			if version == "" {
				version = "1.5.32"
			}
			fmt.Println("agy " + version)
		case "login --status":
			if os.Getenv("TAKO_AGY_TEST_SIGNED_OUT") == "1" {
				os.Exit(1)
			}
			fmt.Println("Signed in as account@example.com (Google OAuth).")
		case "usage --json":
			if os.Getenv("TAKO_AGY_TEST_REFRESH") == "1" {
				home, _ := os.UserHomeDir()
				store := providers.NewAntigravityCredentialStore(home)
				before, err := store.Read()
				if err != nil {
					os.Exit(3)
				}
				var raw map[string]any
				if json.Unmarshal(before.Raw, &raw) != nil {
					os.Exit(3)
				}
				raw["token"].(map[string]any)["access_token"] = "refreshed-test-access"
				updated, _ := json.Marshal(raw)
				if store.CompareAndSwap(updated, before) != nil {
					os.Exit(3)
				}
			}
			if os.Getenv("TAKO_AGY_TEST_USAGE_MODE") == "model-turn" {
				fmt.Println(`{"status":"SUCCESS","num_turns":1,"conversation_id":"unexpected-model-turn"}`)
				os.Exit(0)
			}
			if os.Getenv("TAKO_AGY_TEST_USAGE_MODE") == "signed-out" {
				fmt.Fprintln(os.Stderr, "Not logged into Antigravity; sign in")
				os.Exit(1)
			}
			fmt.Println(`{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.78},{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.95}]}]}}}`)
		default:
			os.Exit(2)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestAntigravityUnsupportedUsageStopsSubsequentModelTurns(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	trace := filepath.Join(t.TempDir(), "commands")
	env := append(os.Environ(), "TAKO_AGY_TEST_HELPER=1", "TAKO_AGY_TEST_TRACE="+trace, "TAKO_AGY_TEST_USAGE_MODE=model-turn")
	s := &Service{}
	for i := 0; i < 2; i++ {
		q, _ := s.runAntigravityUsageProbe(context.Background(), exe, env)
		if q.FailureKind != "unsupported-command" {
			t.Fatal("model turn not rejected")
		}
	}
	commands, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(commands), "usage --json") != 1 {
		t.Fatal("unsupported probe kept starting model turns")
	}
}

func TestAntigravityQuotaVersionBoundary(t *testing.T) {
	for _, tc := range []struct {
		version, first string
		ok             bool
	}{{"1.0.0", "", false}, {"1.1.10", "", false}, {"1.1.11", "-p", true}, {"1.5.21", "-p", true}, {"1.5.22", "usage", true}, {"1.5.32", "usage", true}} {
		args, ok := antigravityUsageArguments(tc.version)
		if ok != tc.ok || ok && args[0] != tc.first {
			t.Fatalf("unsafe quota command for %s", tc.version)
		}
	}
}

func TestInactiveAntigravityQuotaNeverChangesNativeLogin(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("DPAPI integration; unit tests never unlock the host keyring")
	}
	home := t.TempDir()
	t.Setenv("USERPROFILE", home)
	t.Setenv("HOME", home)
	t.Setenv("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "true")
	t.Setenv("AGY_UNIFIED_LOGIN", "")
	store := providers.NewAntigravityCredentialStore(home)
	active := []byte(`{"token":{"access_token":"a","refresh_token":"active"},"id_token_email":"active@example.com"}`)
	before, _ := store.Read()
	if err := store.CompareAndSwap(active, before); err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(home, "saved")
	inactive := []byte(`{"token":{"access_token":"b","refresh_token":"inactive"},"id_token_email":"inactive@example.com"}`)
	if err := accounts.SaveAntigravityCredential(profile, inactive); err != nil {
		t.Fatal(err)
	}
	q := AccountQuota{AccountID: "saved", Email: "inactive@example.com", Status: "ok", UpdatedAt: 1234, SessionWindow: &RateLimitWindow{RemainingPercent: 78}}
	raw, _ := json.Marshal(q)
	if err := providers.AtomicAntigravityFile(filepath.Join(profile, "quota.json"), raw); err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	acc := accounts.Account{ID: "saved", HomePath: profile, Email: "inactive@example.com", DisplayName: "Inactive"}
	got := s.fetchAntigravityAccountQuota(context.Background(), acc)
	if !got.Cached || got.IsDefault || got.UpdatedAt != 1234 || got.SessionWindow.RemainingPercent != 78 {
		t.Fatalf("inactive reading not preserved: %+v", got)
	}
	still, _ := store.Read()
	if !bytes.Equal(still.Raw, active) {
		t.Fatal("inactive quota probe swapped native login")
	}
	acc.Email = "different@example.com"
	got = s.fetchAntigravityAccountQuota(context.Background(), acc)
	if got.Status == "ok" {
		t.Fatal("cached quota leaked to a different account identity")
	}
	acc.Email = "active@example.com"
	acc.HomePath = filepath.Join(home, "active-saved")
	if err := accounts.SaveAntigravityCredential(acc.HomePath, active); err != nil {
		t.Fatal(err)
	}
	s.agySignInHolds = map[string]bool{antigravityFingerprint(active): true}
	got = s.fetchAntigravityAccountQuota(context.Background(), acc)
	if got.Status != "unavailable" || !strings.Contains(got.Error, "then refresh") {
		t.Fatal("sign-in hold did not suppress the CLI probe")
	}
}

func TestLiveAntigravityUsageProbe(t *testing.T) {
	if os.Getenv("TAKO_AGY_LIVE_TEST") != "1" {
		t.Skip("opt-in host CLI check")
	}
	path, err := exec.LookPath("agy")
	if err != nil {
		t.Fatal(err)
	}
	want := providers.ReadAntigravityIdentity().Email
	if want == "" {
		t.Fatal("host credential identity was not found")
	}
	s := &Service{}
	q, email := s.runAntigravityUsageProbe(context.Background(), path, os.Environ())
	if q.Status != "ok" || q.SessionWindow == nil || q.WeeklyWindow == nil || !strings.EqualFold(email, want) {
		t.Fatalf("live quota check failed: status=%s error=%s identityMatches=%t", q.Status, q.Error, strings.EqualFold(email, want))
	}
}

func TestAntigravityProbeNeverStartsInteractiveLogin(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, signedOut := range []bool{false, true} {
		t.Run(fmt.Sprint("signedOut=", signedOut), func(t *testing.T) {
			trace := filepath.Join(t.TempDir(), "commands")
			env := append(os.Environ(), "TAKO_AGY_TEST_HELPER=1", "TAKO_AGY_TEST_TRACE="+trace)
			if signedOut {
				env = append(env, "TAKO_AGY_TEST_SIGNED_OUT=1")
			}
			s := &Service{}
			q, email := s.runAntigravityUsageProbe(context.Background(), exe, env)
			commands, err := os.ReadFile(trace)
			if err != nil {
				t.Fatal(err)
			}
			if signedOut {
				if q.Status != "unavailable" || email != "" || strings.TrimSpace(string(commands)) != "--version\nlogin --status" {
					t.Fatalf("signed-out probe ran quota/login: %+v; %s", q, commands)
				}
			} else {
				if q.Status != "ok" || email != "account@example.com" || q.SessionWindow == nil || q.WeeklyWindow == nil {
					t.Fatalf("quota not parsed: %+v; email=%s", q, email)
				}
				if strings.TrimSpace(string(commands)) != "--version\nlogin --status\nusage --json" {
					t.Fatalf("unexpected commands: %s", commands)
				}
			}
		})
	}
}
