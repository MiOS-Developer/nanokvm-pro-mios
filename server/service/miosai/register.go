package miosai

import (
	"github.com/gin-gonic/gin"
)

// Register mounts the AI Mode proxy (and its session helper) and the theme
// endpoints. Every route but /api/mios/theme/public needs auth: the router
// passes the NanoKVM login middleware (middleware.CheckToken). The public
// theme carries visual tokens only, so the login page can be themed.
func Register(r *gin.Engine, auth gin.HandlerFunc, proxy *Proxy, theme *Theme) {
	r.Any(Prefix+"/*path", PublicOr(auth), proxy.Handle)
	r.GET("/api/mios/theme", auth, theme.Handle)
	r.GET("/api/mios/theme/public", theme.HandlePublic)
}

// PublicPaths are the AI Mode paths a browser reaches without the NanoKVM
// login: the MiOS Portal sends the operator back to the MCP sign-in callback
// in whatever browser they allowed it in (on an iPhone the home-screen app
// and Safari keep separate cookies). The app checks the single-use state and
// PKCE proof that only its own sign-in started, so the callback grants
// nothing on its own.
var PublicPaths = map[string]bool{"/mios/mcp/callback": true}

// PublicOr runs auth for every request except a GET of a PublicPaths entry.
func PublicOr(auth gin.HandlerFunc) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.Method == "GET" && PublicPaths[c.Param("path")] {
			c.Next()
			return
		}
		auth(c)
	}
}
