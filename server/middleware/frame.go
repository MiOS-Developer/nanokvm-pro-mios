package middleware

import (
	"net"
	"strings"

	"github.com/gin-gonic/gin"

	"NanoKVM-Server/config"
)

// FrameAncestors is the CSP frame-ancestors value for a request reaching the
// KVM on host (the Host or X-Forwarded-Host header). The page may be framed by
// itself, by the configured mios_ai.frame_ancestors origins, and, when it is
// reached by its tailnet name (<device>.<tailnet>.ts.net), by any https page of
// that same tailnet: the MiOS Portal shows the KVM full-bleed in its own frame.
// Any other name (an IP, a LAN name) allows only itself.
func FrameAncestors(host string, extra []string) string {
	parts := []string{"'self'"}
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	labels := strings.Split(host, ".")
	// device.tailnet.ts.net: four labels or more, every one non-empty and plain
	if len(labels) >= 4 && strings.HasSuffix(host, ".ts.net") && plainLabels(labels) {
		parts = append(parts, "https://*."+strings.Join(labels[1:], "."))
	}
	for _, o := range extra {
		if o = strings.TrimSpace(o); o != "" && safeOrigin(o) {
			parts = append(parts, o)
		}
	}
	return "frame-ancestors " + strings.Join(parts, " ")
}

func plainLabels(labels []string) bool {
	for _, l := range labels {
		if l == "" {
			return false
		}
		for _, r := range l {
			if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-') {
				return false
			}
		}
	}
	return true
}

// safeOrigin admits https origins (optionally with a leading *. wildcard) and
// nothing that could break out of the header value.
func safeOrigin(o string) bool {
	if !strings.HasPrefix(o, "https://") {
		return false
	}
	rest := strings.TrimPrefix(strings.TrimPrefix(o, "https://"), "*.")
	if h, _, err := net.SplitHostPort(rest); err == nil {
		rest = h
	}
	return rest != "" && plainLabels(strings.Split(strings.ToLower(rest), "."))
}

// Frame sets the frame-ancestors policy on every response (it replaces the stock
// X-Frame-Options: DENY, which no allow-list can express).
func Frame() gin.HandlerFunc {
	return func(c *gin.Context) {
		host := c.GetHeader("X-Forwarded-Host")
		if host == "" {
			host = c.Request.Host
		}
		c.Header("Content-Security-Policy", FrameAncestors(host, config.GetInstance().MiosAi.FrameAncestors))
		c.Next()
	}
}
