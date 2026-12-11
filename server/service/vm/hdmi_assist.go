package vm

import (
	"fmt"
	"os"
	"strings"
	"sync"

	"NanoKVM-Server/config"
	"NanoKVM-Server/proto"
	edidpresets "NanoKVM-Server/service/vm/edid_presets"
	hdmiassist "NanoKVM-Server/service/vm/hdmi_assist"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

var (
	firmwareAssist     *hdmiassist.Assist
	firmwareAssistOnce sync.Once
)

func getFirmwareAssist() *hdmiassist.Assist {
	firmwareAssistOnce.Do(func() {
		conf := config.GetInstance().FirmwareAssist
		firmwareAssist = hdmiassist.New(hdmiassist.Config{
			Enabled:        conf.Enabled,
			StableRestoreS: conf.StableRestoreS,
			TriggerS:       conf.TriggerS,
			RearmS:         conf.RearmS,
			Preset:         edidpresets.BIOS1080pDVI,
			StatePath:      hdmiassist.DefaultStatePath,
		}, lt6911Device{}, &PulseLock, nil)
	})

	return firmwareAssist
}

// StartFirmwareAssist restores state left by a previous run and starts the
// assist's retry loop. The assist acts on observations of the HDMI recovery
// watchdog, so it only engages while that watchdog runs.
func StartFirmwareAssist() {
	getFirmwareAssist().Start()
}

// StopFirmwareAssist restores the saved EDID and loop-out (server shutdown).
// Stop the HDMI recovery watchdog first so no observation races it.
func StopFirmwareAssist() {
	getFirmwareAssist().Shutdown()
}

func (s *Service) GetFirmwareAssist(c *gin.Context) {
	var rsp proto.Response
	rsp.OkRspWithData(c, firmwareAssistRsp(getFirmwareAssist().Status()))
}

func (s *Service) SetFirmwareAssist(c *gin.Context) {
	var req proto.SetFirmwareAssistReq
	var rsp proto.Response

	if err := proto.ParseFormRequest(c, &req); err != nil {
		rsp.ErrRsp(c, -1, "invalid arguments")
		return
	}

	a := getFirmwareAssist()
	a.SetEnabled(req.Enabled)

	rsp.OkRspWithData(c, firmwareAssistRsp(a.Status()))
	log.Debugf("set HDMI firmware assist enabled: %t", req.Enabled)
}

func firmwareAssistRsp(st hdmiassist.Status) *proto.GetFirmwareAssistRsp {
	entries := make([]proto.FirmwareAssistLogEntry, 0, len(st.Log))
	for _, e := range st.Log {
		entries = append(entries, proto.FirmwareAssistLogEntry{
			At:     e.AtMs,
			Event:  e.Event,
			Reason: e.Reason,
			Ok:     e.OK,
			Error:  e.Error,
		})
	}
	return &proto.GetFirmwareAssistRsp{
		Enabled:        st.Enabled,
		Active:         st.Active,
		RestorePending: st.RestorePending,
		SavedEdid:      st.SavedEdid,
		SavedLoopout:   st.SavedLoopout,
		EngagedAt:      unixMilli(st.EngagedAt),
		NextRetryAt:    unixMilli(st.NextRetry),
		StableRestoreS: st.StableRestoreS,
		TriggerS:       st.TriggerS,
		RearmS:         st.RearmS,
		Log:            entries,
	}
}

// userEdidSnapshot describes an EDID the user just switched to. Called with
// PulseLock held.
func userEdidSnapshot(name string, data []byte) hdmiassist.EdidSnapshot {
	snap := hdmiassist.EdidSnapshot{Name: name}
	if normalized, err := edidpresets.Normalize(data); err == nil {
		snap.Data = normalized
	}
	snap.Flag, snap.FlagPresent = readEdidFlag()
	return snap
}

func readEdidFlag() (string, bool) {
	flag, err := os.ReadFile(CustomEdidFlag)
	if err != nil {
		return "", false
	}
	return strings.TrimSpace(string(flag)), true
}

// lt6911Device is the assist's hardware. The assist holds PulseLock around
// every call, so nothing here takes it.
type lt6911Device struct{}

func (lt6911Device) ReadEdid() (hdmiassist.EdidSnapshot, error) {
	var snap hdmiassist.EdidSnapshot

	name, nameErr := currentEdidName()
	snap.Name = name
	snap.Flag, snap.FlagPresent = readEdidFlag()

	raw, err := os.ReadFile(LT6911Edid)
	if err == nil {
		var decoded []byte
		if decoded, err = edidpresets.DecodeReadback(raw); err == nil {
			snap.Data, err = edidpresets.Normalize(decoded)
		}
	}
	if err == nil {
		if snap.Name == "" {
			snap.Name = "current"
		}
		return snap, nil
	}

	// The driver image is unusable: fall back to restoring by name.
	if nameErr == nil && name != "" && isSafeEdidName(name) {
		if _, _, lerr := loadEdidByName(name); lerr == nil {
			snap.Data = nil
			return snap, nil
		}
	}
	return snap, fmt.Errorf("cannot save the current EDID (driver image: %v; name %q: %v)", err, name, nameErr)
}

func (lt6911Device) WriteEdid(snap hdmiassist.EdidSnapshot) error {
	data := snap.Data
	if len(data) == 0 {
		if !isSafeEdidName(snap.Name) {
			return fmt.Errorf("invalid EDID name %q", snap.Name)
		}
		var err error
		if data, _, err = loadEdidByName(snap.Name); err != nil {
			return fmt.Errorf("load EDID %q: %w", snap.Name, err)
		}
	}

	if err := writeEdid(data); err != nil {
		return err
	}

	if snap.FlagPresent {
		if cur, ok := readEdidFlag(); !ok || cur != snap.Flag {
			if err := os.WriteFile(CustomEdidFlag, []byte(snap.Flag), 0644); err != nil {
				log.Warnf("hdmi assist: restore %s failed: %s", CustomEdidFlag, err)
			}
		}
	}
	return nil
}

func (lt6911Device) ApplyPreset(name string) error {
	data, ok := edidpresets.Lookup(name)
	if !ok {
		return fmt.Errorf("unknown EDID preset %q", name)
	}
	return writeEdid(data)
}

func (lt6911Device) ReadLoopout() (bool, error) {
	return isHdmiEnabled(LT6911LoopoutPower)
}

func (lt6911Device) SetLoopout(on bool) error {
	if on {
		return enableHdmiPassthrough()
	}
	return disableHdmiPassthrough()
}
