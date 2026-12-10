package main

import "testing"

func TestNewerUpdateVersion(t *testing.T) {
	for _, tt := range []struct {
		candidate, current string
		want               bool
	}{
		{"1.10.0", "1.2.3", true},
		{"2.0.0", "1.9.9", true},
		{"1.2.3", "1.2.3", false},
		{"1.2.2", "1.2.3", false},
		{"1.2.3-beta", "1.2.3", false},
		{"01.2.3", "1.2.3", false},
		{"+2.0.0", "1.2.3", false},
		{"2.0.0", "unknown", false},
	} {
		if got := newerVersion(tt.candidate, tt.current); got != tt.want {
			t.Errorf("newerVersion(%q, %q) = %v", tt.candidate, tt.current, got)
		}
	}
}
