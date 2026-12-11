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
// and /api/mios/theme, all behind the NanoKVM login, plus the visual-only
// /api/mios/theme/public for the login page.
//
// With the proxy enabled, the proxy auth bridge secret is created at
// startup when missing (root-only, 0600); the AI Mode app only reads it.
func miosRouter(r *gin.Engine) {
	conf := config.GetInstance().MiosAi
	theme := miosai.NewTheme(conf.ThemePath)

	var key *miosai.ProxyKey
	if conf.Enabled {
		if created, err := miosai.EnsureProxyKey(conf.ProxyKeyPath); err != nil {
			log.Warnf("mios ai: cannot create proxy key %s: %v; AI Mode proxy runs without the auth bridge",
				conf.ProxyKeyPath, err)
		} else if created {
			log.Infof("mios ai: created proxy key %s", conf.ProxyKeyPath)
		}
		key = miosai.NewProxyKey(conf.ProxyKeyPath)
	}

	proxy, err := miosai.NewProxy(miosai.Options{
		Enabled:               conf.Enabled,
		Upstream:              conf.Upstream,
		DialTimeout:           time.Duration(conf.DialTimeoutMs) * time.Millisecond,
		ResponseHeaderTimeout: time.Duration(conf.ResponseHeaderTimeoutS) * time.Second,
		Key:                   key,
		Site:                  theme,
	})
	if err != nil {
		log.Errorf("mios ai: %v; AI Mode proxy disabled", err)
		proxy, _ = miosai.NewProxy(miosai.Options{Enabled: false, Upstream: "http://127.0.0.1:5000"})
	}

	miosai.Register(r, middleware.CheckToken(), proxy, theme)
}
