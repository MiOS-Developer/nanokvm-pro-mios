package miosai

import (
	"github.com/gin-gonic/gin"
)

// Register mounts the AI Mode proxy (and its session helper) and the theme
// endpoint behind auth. Every route needs auth: the router passes the
// NanoKVM login middleware (middleware.CheckToken).
func Register(r *gin.Engine, auth gin.HandlerFunc, proxy *Proxy, theme *Theme) {
	r.Any(Prefix+"/*path", auth, proxy.Handle)
	r.GET("/api/mios/theme", auth, theme.Handle)
}
