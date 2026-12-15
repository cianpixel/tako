package hub

import (
	"path/filepath"
	"sync"
	"testing"
)

func TestDeviceCodeTokenIsDeliveredOnlyOnce(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "hub.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	username, password, _, err := store.BootstrapDefaultAdmin("", "")
	if err != nil {
		t.Fatal(err)
	}
	user, err := store.AuthenticatePassword(username, password)
	if err != nil {
		t.Fatal(err)
	}
	code, short, _, err := store.CreateDeviceCode("test", "linux", "amd64", "1", "test-public-key")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = store.ApproveDeviceCode(user, short, ""); err != nil {
		t.Fatal(err)
	}
	const n = 12
	results := make(chan string, n)
	var group sync.WaitGroup
	for i := 0; i < n; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			rec, err := store.PollDeviceCode(code)
			if err != nil {
				t.Errorf("poll: %v", err)
				return
			}
			results <- rec.IssuedHostToken
		}()
	}
	group.Wait()
	close(results)
	count := 0
	for token := range results {
		if token != "" {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("issued token delivered %d times", count)
	}
}
