package middleware

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
)

// ForwardHeaders mark a request that a local reverse proxy relayed from
// somewhere else. `tailscale serve` (the KVM's tailnet name on :8443) connects
// from 127.0.0.1 and adds X-Forwarded-For/-Host/-Proto and, for user nodes,
// Tailscale-User-Login, so the loopback address alone would let every tailnet
// device past the login.
var ForwardHeaders = []string{
	"X-Forwarded-For",
	"X-Forwarded-Host",
	"X-Forwarded-Proto",
	"X-Real-Ip",
	"Forwarded",
	"Tailscale-User-Login",
	"Tailscale-User-Name",
	"Tailscale-Headers-Info",
}

// IsLocalRequest is true only for a loopback client that no proxy relayed.
func IsLocalRequest(c *gin.Context) bool {
	ip := c.ClientIP()
	if ip != "::1" && !strings.HasPrefix(ip, "127.") {
		return false
	}
	for _, h := range ForwardHeaders {
		if c.Request.Header.Get(h) != "" {
			return false
		}
	}
	return true
}

func LocalAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		if IsLocalRequest(c) {
			c.Next()
			return
		}

		c.JSON(http.StatusUnauthorized, "unauthorized")
		c.Abort()
	}
}
