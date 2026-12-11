package miosai

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestPublicOrSkipsAuthOnlyForTheCallbackGet(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	deny := func(c *gin.Context) { c.AbortWithStatus(http.StatusUnauthorized) }
	r.Any(Prefix+"/*path", PublicOr(deny), func(c *gin.Context) { c.Status(http.StatusOK) })
	cases := []struct {
		method, path string
		want         int
	}{
		{"GET", Prefix + "/mios/mcp/callback?code=x&state=y", 200},
		{"POST", Prefix + "/mios/mcp/callback", 401},
		{"GET", Prefix + "/mios/mcp/page", 401},
		{"GET", Prefix + "/mios/mcp/login", 401},
		{"GET", Prefix + "/get_status", 401},
	}
	for _, tc := range cases {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, nil))
		if w.Code != tc.want {
			t.Errorf("%s %s = %d, want %d", tc.method, tc.path, w.Code, tc.want)
		}
	}
}
