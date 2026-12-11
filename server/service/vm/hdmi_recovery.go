package vm

import (
	"sync"
	"time"

	"NanoKVM-Server/config"
	"NanoKVM-Server/proto"
	hdmirecovery "NanoKVM-Server/service/vm/hdmi_recovery"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

var (
	hdmiRecovery     *hdmirecovery.Monitor
	hdmiRecoveryOnce sync.Once
)

func getHdmiRecovery() *hdmirecovery.Monitor {
	hdmiRecoveryOnce.Do(func() {
		conf := config.GetInstance().HdmiRecovery
		hdmiRecovery = hdmirecovery.New(hdmirecovery.Config{
			Enabled:             conf.Enabled,
			PollMs:              conf.PollMs,
			StableS:             conf.StableS,
			TriggerS:            conf.TriggerS,
			PulseMs:             conf.PulseMs,
			BackoffInitialS:     conf.BackoffInitialS,
			BackoffMaxS:         conf.BackoffMaxS,
			MaxPulsesPerEpisode: conf.MaxPulsesPerEpisode,
		}, hdmirecovery.DefaultProcDir, nil)
		hdmiRecovery.PulseLock = &PulseLock
		hdmiRecovery.HostState = func() string { return hdmirecovery.UDCState("") }
		hdmiRecovery.AddObserver(getFirmwareAssist())
	})

	return hdmiRecovery
}

// StartHdmiRecovery starts the HDMI signal-recovery watchdog if it is enabled.
func StartHdmiRecovery() {
	getHdmiRecovery().Start()
}

// StopHdmiRecovery stops the HDMI signal-recovery watchdog.
func StopHdmiRecovery() {
	getHdmiRecovery().Stop()
}

func (s *Service) GetHdmiRecovery(c *gin.Context) {
	var rsp proto.Response

	st := getHdmiRecovery().Status()

	rsp.OkRspWithData(c, &proto.GetHdmiRecoveryRsp{
		Enabled:             st.Enabled,
		Running:             st.Running,
		Classification:      string(st.Classification),
		Width:               st.Width,
		Height:              st.Height,
		HadSignal:           st.HadSignal,
		EpisodePulses:       st.EpisodePulses,
		MaxPulsesPerEpisode: st.MaxPulsesPerEpisode,
		TotalPulses:         st.TotalPulses,
		LastPulseAt:         unixMilli(st.LastPulse),
		NextPulseAt:         unixMilli(st.NextPulse),
	})
	log.Debugf("get HDMI recovery status: %+v", st)
}

func (s *Service) SetHdmiRecovery(c *gin.Context) {
	var req proto.SetHdmiRecoveryReq
	var rsp proto.Response

	if err := proto.ParseFormRequest(c, &req); err != nil {
		rsp.ErrRsp(c, -1, "invalid arguments")
		return
	}

	getHdmiRecovery().SetEnabled(req.Enabled)

	rsp.OkRsp(c)
	log.Debugf("set HDMI recovery enabled: %t", req.Enabled)
}

func unixMilli(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}
