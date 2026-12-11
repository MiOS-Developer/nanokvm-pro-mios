package hid

import (
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"

	"NanoKVM-Server/proto"
	"NanoKVM-Server/service/hid/macro"
	"NanoKVM-Server/service/vm/atx"
)

var (
	firmwareMacro     *macro.Runner
	firmwareMacroOnce sync.Once
)

func getFirmwareMacro() *macro.Runner {
	firmwareMacroOnce.Do(func() {
		h := GetHid()
		kb := macro.KeyboardWriterFunc(func(report []byte) error {
			// The same report path (and locks) as browser and MCP input.
			return h.WithInputReports(func(w *ReportWriter) error {
				return w.WriteKeyboardReport(report)
			})
		})
		firmwareMacro = macro.NewRunner(kb, atx.PressButton, nil)
	})
	return firmwareMacro
}

// StopFirmwareMacro cancels a running firmware key macro (server shutdown).
func StopFirmwareMacro() {
	if _, was := getFirmwareMacro().Cancel(); was {
		log.Info("firmware macro: cancelled on shutdown")
	}
}

// StartFirmwareMacro handles POST /api/hid/macro/firmware.
func (s *Service) StartFirmwareMacro(c *gin.Context) {
	var req proto.FirmwareMacroReq
	var rsp proto.Response

	if err := proto.ParseFormRequest(c, &req); err != nil {
		rsp.ErrRsp(c, -1, "invalid arguments")
		return
	}

	st, err := getFirmwareMacro().Start(macro.Request{
		Key:        req.Key,
		HoldS:      req.HoldS,
		IntervalMs: req.IntervalMs,
		Reset:      req.Reset,
	})
	switch {
	case errors.Is(err, macro.ErrBusy):
		rsp.Err(-3, err.Error())
		rsp.Data = firmwareMacroRsp(st)
		c.JSON(http.StatusConflict, &rsp)
		return
	case err != nil:
		rsp.ErrRsp(c, -2, err.Error())
		return
	}

	rsp.OkRspWithData(c, firmwareMacroRsp(st))
}

// CancelFirmwareMacro handles DELETE /api/hid/macro/firmware.
func (s *Service) CancelFirmwareMacro(c *gin.Context) {
	var rsp proto.Response
	st, _ := getFirmwareMacro().Cancel()
	rsp.OkRspWithData(c, firmwareMacroRsp(st))
}

// GetFirmwareMacro handles GET /api/hid/macro/firmware.
func (s *Service) GetFirmwareMacro(c *gin.Context) {
	var rsp proto.Response
	rsp.OkRspWithData(c, firmwareMacroRsp(getFirmwareMacro().State()))
}

func firmwareMacroRsp(st macro.State) *proto.FirmwareMacroRsp {
	return &proto.FirmwareMacroRsp{
		Running:     st.Running,
		Result:      st.Result,
		Key:         st.Key,
		HoldS:       st.HoldS,
		IntervalMs:  st.IntervalMs,
		Reset:       st.Reset,
		StartedAt:   unixMilli(st.StartedAt),
		EndsAt:      unixMilli(st.EndsAt),
		FinishedAt:  unixMilli(st.FinishedAt),
		Taps:        st.Taps,
		WriteErrors: st.WriteErrors,
		LastError:   st.LastError,
	}
}

func unixMilli(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}
