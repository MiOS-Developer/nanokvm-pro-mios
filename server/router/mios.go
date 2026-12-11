package router

import (
	"time"

	"NanoKVM-Server/config"
	"NanoKVM-Server/middleware"
	"NanoKVM-Server/service/miosai"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// miosRouter mounts the MiOS AI Mode bridge: /api/mios/ai/* (reverse proxy
// to the app, incl. socket.io and websocket upgrade), /api/mios/ai/session
// and /api/mios/theme, all behind the NanoKVM login.
func miosRouter(r *gin.Engine) {
	conf := config.GetInstance().MiosAi

	proxy, err := miosai.NewProxy(miosai.Options{
		Enabled:               conf.Enabled,
		Upstream:              conf.Upstream,
		DialTimeout:           time.Duration(conf.DialTimeoutMs) * time.Millisecond,
		ResponseHeaderTimeout: time.Duration(conf.ResponseHeaderTimeoutS) * time.Second,
	})
	if err != nil {
		log.Errorf("mios ai: %v; AI Mode proxy disabled", err)
		proxy, _ = miosai.NewProxy(miosai.Options{Enabled: false, Upstream: "http://127.0.0.1:5000"})
	}

	miosai.Register(r, middleware.CheckToken(), proxy, miosai.NewTheme(conf.ThemePath))
}
