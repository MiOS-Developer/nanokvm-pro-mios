package middleware

import (
	"strings"

	"github.com/gin-gonic/gin"
)

// RevalidatePage makes browsers and app caches ask again for the page itself ("/" and any .html),
// so a web install is picked up on the next plain reload. The scripts and styles it loads carry a
// content hash in their names, so they stay cacheable. Without this, the MiOS Portal app kept
// serving the old index.html from its cache after the web was swapped (2026-12-12).
func RevalidatePage() gin.HandlerFunc {
	return func(c *gin.Context) {
		if IsPagePath(c.Request.Method, c.Request.URL.Path) {
			c.Header("Cache-Control", "no-cache")
		}
		c.Next()
	}
}

// IsPagePath: a GET or HEAD for the page shell ("/" or a .html file), not an API call or asset.
func IsPagePath(method, path string) bool {
	if method != "GET" && method != "HEAD" {
		return false
	}
	if strings.HasPrefix(path, "/api/") {
		return false
	}
	return path == "/" || path == "" || strings.HasSuffix(strings.ToLower(path), ".html")
}
