package auth

import "testing"

func TestTailscaleHostAndOriginAllowance(t *testing.T) {
	mgr, err := NewManager("127.0.0.1:47821", nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// Tailscale CGNAT IPv4 (100.64.0.0/10), Tailscale ULA IPv6, and MagicDNS (*.ts.net)
	// must be allowed even when public Wi-Fi LAN mode is disabled.
	allowedHosts := []string{
		"100.64.0.1:47821",
		"100.101.202.55:47821",
		"100.127.255.254",
		"[fd7a:115c:a1e0::1]:47821",
		"[fd7a:115c:a1e0:ab12:4843:cd96:626b:430b]",
		"my-workstation.tail12345.ts.net",
		"my-workstation.tail12345.ts.net:47821",
	}
	for _, h := range allowedHosts {
		if !mgr.IsHostAllowed(h) {
			t.Fatalf("expected Tailscale host %q to be allowed", h)
		}
	}

	if !mgr.IsOriginAllowed("http://100.101.202.55:47821") {
		t.Fatalf("expected Tailscale HTTP origin to be allowed")
	}
	if !mgr.IsOriginAllowed("https://my-workstation.tail12345.ts.net") {
		t.Fatalf("expected Tailscale HTTPS MagicDNS origin to be allowed")
	}

	// Public IPs outside 100.64.0.0/10 and untrusted domains must remain blocked!
	blockedHosts := []string{
		"100.63.255.255:47821",
		"100.128.0.1:47821",
		"8.8.8.8:47821",
		"evil-ts.net:47821",
		"attacker.example.com",
		"192.168.1.50:47821", // blocked when allowLAN == false
	}
	for _, h := range blockedHosts {
		if mgr.IsHostAllowed(h) {
			t.Fatalf("expected untrusted host %q to be blocked when allowLAN=false", h)
		}
	}

	// Enabling allowLAN permits RFC 1918 LAN IPs too
	mgr.SetAllowLAN(true)
	if !mgr.IsHostAllowed("192.168.1.50:47821") {
		t.Fatalf("expected 192.168.1.50:47821 to be allowed when allowLAN=true")
	}
}
