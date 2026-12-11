package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func localCtx(remote string, hdr map[string]string) *gin.Context {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, e := gin.CreateTestContext(w)
	_ = e.SetTrustedProxies(nil)
	r := httptest.NewRequest(http.MethodGet, "/api/x", nil)
	r.RemoteAddr = remote
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	c.Request = r
	return c
}

func TestIsLocalRequest(t *testing.T) {
	cases := []struct {
		name   string
		remote string
		hdr    map[string]string
		want   bool
	}{
		{"loopback v4", "127.0.0.1:5000", nil, true},
		{"loopback v6", "[::1]:5000", nil, true},
		{"tailnet direct", "100.70.1.2:5000", nil, false},
		{"tailscale serve relay", "127.0.0.1:5000", map[string]string{"X-Forwarded-For": "100.70.1.2"}, false},
		{"relay host only", "127.0.0.1:5000", map[string]string{"X-Forwarded-Host": "kvm.example.ts.net"}, false},
		{"tailscale identity", "127.0.0.1:5000", map[string]string{"Tailscale-User-Login": "someone"}, false},
	}
	for _, tc := range cases {
		if got := IsLocalRequest(localCtx(tc.remote, tc.hdr)); got != tc.want {
			t.Errorf("%s: got %v want %v", tc.name, got, tc.want)
		}
	}
}

func TestCheckTokenRefusesRelayedLoopback(t *testing.T) {
	c := localCtx("127.0.0.1:5000", map[string]string{"X-Forwarded-For": "100.70.1.2"})
	CheckToken()(c)
	if !c.IsAborted() {
		t.Fatal("a relayed loopback request without a token got past the login")
	}
	c = localCtx("127.0.0.1:5000", nil)
	CheckToken()(c)
	if c.IsAborted() {
		t.Fatal("a real local caller was refused")
	}
}
