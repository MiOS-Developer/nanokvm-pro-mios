package router

import (
	"github.com/gin-gonic/gin"

	"NanoKVM-Server/middleware"
	"NanoKVM-Server/service/hid"
)

func hidRouter(r *gin.Engine) {
	service := hid.NewService()
	api := r.Group("/api").Use(middleware.CheckToken())

	api.POST("/hid/reset", service.Reset) // reset hid
	api.POST("/hid/paste", service.Paste) // paste

	api.GET("/hid/shortcuts", service.GetShortcuts)     // get shortcuts
	api.POST("/hid/shortcut", service.AddShortcut)      // add shortcut
	api.DELETE("/hid/shortcut", service.DeleteShortcut) // delete shortcut

	api.GET("/hid/shortcut/leader-key", service.GetLeaderKey)  // set shortcut leader key
	api.POST("/hid/shortcut/leader-key", service.SetLeaderKey) // set shortcut leader key

	api.GET("/hid/mode", service.GetHidMode)                       // get hid mode
	api.GET("/hid/macro/firmware", service.GetFirmwareMacro)       // get BIOS key macro state
	api.POST("/hid/macro/firmware", service.StartFirmwareMacro)    // start BIOS key macro (409 while one runs)
	api.DELETE("/hid/macro/firmware", service.CancelFirmwareMacro) // cancel BIOS key macro
	api.POST("/hid/mode", service.SetHidMode)                      // set hid mode
}
