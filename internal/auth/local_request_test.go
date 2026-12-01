package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLocalDesktopIdentityExcludesPairedSessions(t *testing.T) {
	manager, err := NewManager("127.0.0.1:0", nil)
	if err != nil {
		t.Fatal(err)
	}
	local, _ := manager.CreateDeviceSession("")
	remote, _ := manager.CreateDeviceSession("paired-phone")
	for _, test := range []struct {
		name, token, cookie string
		want                bool
	}{
		{name: "local token", token: manager.LocalToken(), want: true},
		{name: "local cookie", cookie: local, want: true},
		{name: "paired cookie", cookie: remote},
		{name: "paired token cannot borrow local cookie", token: "paired-device-token", cookie: local},
		{name: "no identity"},
	} {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest("POST", "http://localhost/", nil)
			if test.token != "" {
				request.Header.Set("Authorization", "Bearer "+test.token)
			}
			if test.cookie != "" {
				request.AddCookie(&http.Cookie{Name: SessionCookieName, Value: test.cookie})
			}
			if got := manager.AuthenticateLocalRequest(request); got != test.want {
				t.Fatalf("local identity: %v, want %v", got, test.want)
			}
		})
	}
}
