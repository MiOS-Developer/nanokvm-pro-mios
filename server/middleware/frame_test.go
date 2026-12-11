package middleware

import "testing"

func TestFrameAncestors(t *testing.T) {
	cases := []struct {
		host  string
		extra []string
		want  string
	}{
		{"mios-nanokvm-pro.taildd86d0.ts.net:8443", nil, "frame-ancestors 'self' https://*.taildd86d0.ts.net"},
		{"MIOS-NANOKVM-PRO.TAILDD86D0.TS.NET.", nil, "frame-ancestors 'self' https://*.taildd86d0.ts.net"},
		// not a tailnet name: itself only
		{"100.75.227.36", nil, "frame-ancestors 'self'"},
		{"127.0.0.1:443", nil, "frame-ancestors 'self'"},
		{"kvm.lan", nil, "frame-ancestors 'self'"},
		{"ts.net", nil, "frame-ancestors 'self'"},
		{"evil.ts.net", nil, "frame-ancestors 'self'"},
		{"a.b c.ts.net", nil, "frame-ancestors 'self'"},
		// configured extras: https only, no header injection
		{"x", []string{"https://portal.example.org", "http://plain.example", "https://a;b", "https://*.good.example:8443"},
			"frame-ancestors 'self' https://portal.example.org https://*.good.example:8443"},
	}
	for _, c := range cases {
		if got := FrameAncestors(c.host, c.extra); got != c.want {
			t.Errorf("FrameAncestors(%q, %v) = %q, want %q", c.host, c.extra, got, c.want)
		}
	}
}
