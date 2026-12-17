package providers

import (
	"bytes"
	"errors"
	"os"
	"testing"
)

func credentialFixture(unified bool, grant string) []byte {
	flag := "false"
	if unified {
		flag = "true"
	}
	return []byte(`{"token":{"access_token":"access-` + grant + `","refresh_token":"` + grant + `"},"auth_method":"consumer","unified":` + flag + `,"id_token_email":"` + grant + `@example.com","project_id":"keep-exactly","future_field":{"x":1}}`)
}

func keyringFixture(t *testing.T) (*AntigravityCredentialStore, map[string][]byte) {
	t.Helper()
	items := map[string][]byte{}
	s := &AntigravityCredentialStore{Home: t.TempDir(), UnifiedEnabled: true}
	s.ReadKeyring = func(name string) ([]byte, error) {
		raw, ok := items[name]
		if !ok {
			return nil, os.ErrNotExist
		}
		return append([]byte(nil), raw...), nil
	}
	s.WriteKeyring = func(name string, raw []byte) error { items[name] = append([]byte(nil), raw...); return nil }
	return s, items
}

func TestAntigravitySwitchFollowsFlagAndPreservesBothSlots(t *testing.T) {
	s, items := keyringFixture(t)
	legacy, unified := credentialFixture(false, "old"), credentialFixture(true, "new")
	items["antigravity"] = legacy
	items["antigravity-unified"] = unified
	before, err := s.Read()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before.Raw, legacy) {
		t.Fatal("inactive unified credential shadowed the flag-selected legacy login")
	}
	if err = s.CompareAndSwap(unified, before); err != nil {
		t.Fatal(err)
	}
	now, err := s.Read()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(now.Raw, unified) || now.Slot != "antigravity-unified" {
		t.Fatal("unified login not published")
	}
	if !bytes.Equal(items["antigravity"], legacy) || !bytes.Equal(items["antigravity-unified"], unified) {
		t.Fatal("switch changed or removed credential fields")
	}
	if err = s.CompareAndSwap(legacy, now); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(s.flagPath()); !os.IsNotExist(err) {
		t.Fatal("legacy switch left unified flag enabled")
	}
	s.UnifiedEnabled = false
	latest, _ := s.Read()
	if err = s.CompareAndSwap(unified, latest); err == nil {
		t.Fatal("unified account bypassed AGY_UNIFIED_LOGIN")
	}
}

func TestAntigravitySwitchRejectsConcurrentLogin(t *testing.T) {
	s, items := keyringFixture(t)
	items["antigravity"] = credentialFixture(false, "old")
	before, _ := s.Read()
	external := credentialFixture(false, "external")
	items["antigravity"] = external
	if err := s.CompareAndSwap(credentialFixture(true, "new"), before); !errors.Is(err, ErrAntigravityCredentialConflict) {
		t.Fatalf("stale switch accepted: %v", err)
	}
	if !bytes.Equal(items["antigravity"], external) {
		t.Fatal("external login overwritten")
	}
	if _, ok := items["antigravity-unified"]; ok {
		t.Fatal("stale switch wrote a token")
	}
}

func TestAntigravityCrossSlotStageDoesNotPublishOverExternalChange(t *testing.T) {
	s, items := keyringFixture(t)
	external := credentialFixture(false, "external")
	items["antigravity"] = credentialFixture(false, "old")
	before, _ := s.Read()
	s.WriteKeyring = func(name string, raw []byte) error { items[name] = raw; items["antigravity"] = external; return nil }
	if err := s.CompareAndSwap(credentialFixture(true, "new"), before); !errors.Is(err, ErrAntigravityCredentialConflict) {
		t.Fatalf("concurrent change during stage ignored: %v", err)
	}
	active, _ := s.Read()
	if !bytes.Equal(active.Raw, external) {
		t.Fatal("stage flipped flag after another CLI changed the source login")
	}
}

func TestAntigravityFileStoreUsesItsOwnFlag(t *testing.T) {
	s, _ := keyringFixture(t)
	s.FileOnly = true
	before, _ := s.Read()
	unified := credentialFixture(true, "new")
	if err := s.CompareAndSwap(unified, before); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.flagPath()); err != nil {
		t.Fatal(err)
	}
	active, err := s.Read()
	if err != nil || !bytes.Equal(active.Raw, unified) {
		t.Fatal("file login did not round trip")
	}
	other := *s
	other.FileOnly = false
	if slot, _ := other.activeSlot(); slot != "antigravity" {
		t.Fatal("file-store flag leaked into desktop keyring selection")
	}
}
