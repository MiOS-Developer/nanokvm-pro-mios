package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestIsPagePath(t *testing.T) {
	cases := []struct {
		method, path string
		want         bool
	}{
		{"GET", "/", true},
		{"HEAD", "/", true},
		{"GET", "/index.html", true},
		{"GET", "/INDEX.HTML", true},
		{"GET", "/assets/index-DbdPBEr9.js", false},
		{"GET", "/assets/index-x.css", false},
		{"GET", "/api/mios/theme", false},
		{"GET", "/api/x.html", false},
		{"POST", "/", false},
	}
	for _, c := range cases {
		if got := IsPagePath(c.method, c.path); got != c.want {
			t.Errorf("IsPagePath(%s %s) = %v, want %v", c.method, c.path, got, c.want)
		}
	}
}

func TestRevalidatePageHeader(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(RevalidatePage())
	r.GET("/", func(c *gin.Context) { c.String(200, "page") })
	r.GET("/assets/a.js", func(c *gin.Context) { c.String(200, "js") })
	for path, want := range map[string]string{"/": "no-cache", "/assets/a.js": ""} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if got := w.Header().Get("Cache-Control"); got != want {
			t.Errorf("%s: Cache-Control %q, want %q", path, got, want)
		}
	}
}
