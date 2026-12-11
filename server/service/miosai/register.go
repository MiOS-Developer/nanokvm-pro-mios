package miosai

import (
	"github.com/gin-gonic/gin"
)

// Register mounts the AI Mode proxy (and its session helper) and the theme
// endpoints. Every route but /api/mios/theme/public needs auth: the router
// passes the NanoKVM login middleware (middleware.CheckToken). The public
// theme carries visual tokens only, so the login page can be themed.
func Register(r *gin.Engine, auth gin.HandlerFunc, proxy *Proxy, theme *Theme) {
	r.Any(Prefix+"/*path", auth, proxy.Handle)
	r.GET("/api/mios/theme", auth, theme.Handle)
	r.GET("/api/mios/theme/public", theme.HandlePublic)
}
