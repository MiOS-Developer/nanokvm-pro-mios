package vm

import (
	"NanoKVM-Server/proto"
	edidpresets "NanoKVM-Server/service/vm/edid_presets"
	hdmiassist "NanoKVM-Server/service/vm/hdmi_assist"
	"NanoKVM-Server/utils"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

const (
	EdidDir            = "/kvmcomm/edid"
	LT6911Edid         = "/proc/lt6911_info/edid"
	LT6911EdidSnapshot = "/proc/lt6911_info/edid_snapshot"

	CustomEdidDir  = "/etc/kvm/edid"
	CustomEdidFlag = "/etc/kvm/edid/edid_flag"

	// maxEdidUpload bounds an uploaded EDID file; a valid one is 128 or 256 bytes.
	maxEdidUpload = 4 * 1024

	edidReadbackAttempts = 3
	edidReadbackDelay    = 100 * time.Millisecond

	LoopoutEdidNote = "HDMI loop-out is on: the HDMI splitter may merge the downstream monitor's EDID " +
		"into what the host sees, so the host may not use the selected EDID. " +
		"Turn loop-out off to guarantee the selected EDID."
)

var EDIDMap = map[byte]string{
	0x12: "nanokvm-pro-3840x2160-30",
	0x30: "nanokvm-pro-3840x2160-39",
	0x36: "nanokvm-pro-1920x1080-60",
	0x39: "nanokvm-pro-2560x1440-60",
	0x3f: "nanokvm-pro-3440x1440-60",
}

func (s *Service) GetEdid(ctx *gin.Context) {
	var resp proto.Response

	edid, err := currentEdidName()
	if err != nil {
		log.Errorf("get edid failed: %s", err)
		resp.ErrRsp(ctx, -1, "get edid failed")
		return
	}

	data := &proto.GetEdidRsp{
		Edid: edid,
	}

	loopout, err := isHdmiEnabled(LT6911LoopoutPower)
	if err != nil {
		log.Debugf("read HDMI loop-out status failed: %s", err)
	}
	if loopout {
		data.LoopoutOn = true
		data.Note = LoopoutEdidNote
	}

	resp.OkRspWithData(ctx, data)
}

// currentEdidName identifies the EDID the receiver presents: a code preset,
// a vendor preset (by serial byte) or the custom file named in edid_flag.
func currentEdidName() (string, error) {
	content, err := os.ReadFile(LT6911EdidSnapshot)
	if err != nil {
		return "", err
	}

	if len(content) <= 12 {
		return "", fmt.Errorf("invalid EDID snapshot length: %d", len(content))
	}

	edid := edidpresets.Identify(content)
	if edid == "" {
		var ok bool
		edid, ok = EDIDMap[content[12]]
		if !ok {
			// custom EDID
			if flag, err := os.ReadFile(CustomEdidFlag); err == nil {
				edid = strings.TrimSpace(string(flag))
			}
		}
	}

	return edid, nil
}

func (s *Service) SwitchEdid(c *gin.Context) {
	var req proto.SwitchEdidReq
	var rsp proto.Response

	if err := proto.ParseFormRequest(c, &req); err != nil {
		rsp.ErrRsp(c, -1, "invalid arguments")
		return
	}

	if !isSafeEdidName(req.Edid) {
		rsp.ErrRsp(c, -2, "invalid EDID")
		return
	}

	data, isCustom, err := loadEdidByName(req.Edid)
	if err != nil {
		if errors.Is(err, errUnknownEdid) {
			log.Debugf("unknown edid: %s", req.Edid)
			rsp.ErrRsp(c, -3, "invalid EDID")
		} else {
			log.Errorf("failed to read EDID %s: %s", req.Edid, err)
			rsp.ErrRsp(c, -4, "failed to switch EDID")
		}
		return
	}

	// Serialized with HDMI recovery pulses, the capture assist and the
	// passthrough handlers (all writers of the LT6911 power/EDID files).
	PulseLock.Lock()
	err = writeEdid(data)
	if err == nil && isCustom {
		_ = os.WriteFile(CustomEdidFlag, []byte(req.Edid), 0644)
	}
	var snap hdmiassist.EdidSnapshot
	if err == nil {
		snap = userEdidSnapshot(req.Edid, data)
	}
	PulseLock.Unlock()

	if err != nil {
		log.Errorf("failed to switch EDID %s: %s", req.Edid, err)
		var invalid *invalidEdidError
		if errors.As(err, &invalid) {
			rsp.ErrRsp(c, -5, err.Error())
		} else {
			rsp.ErrRsp(c, -4, "failed to switch EDID: "+err.Error())
		}
		return
	}

	// While the capture assist holds a saved EDID, its restore must put
	// back this choice rather than the one saved before.
	getFirmwareAssist().NoteUserEdid(snap)

	rsp.OkRsp(c)
	log.Debugf("switch edid %s", req.Edid)
}

func (s *Service) GetCustomEdidList(c *gin.Context) {
	var rsp proto.Response

	var files []string

	err := filepath.Walk(CustomEdidDir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}

		if !info.IsDir() && isBin(info.Name()) {
			files = append(files, info.Name())
		}

		return nil
	})
	if err != nil {
		rsp.ErrRsp(c, -1, "get EDID failed")
		return
	}

	rsp.OkRspWithData(c, &proto.GetCustomEdidListRsp{
		EdidList: files,
	})
}

func (s *Service) DeleteEdid(c *gin.Context) {
	var req proto.DeleteEdidReq
	var rsp proto.Response

	if err := proto.ParseFormRequest(c, &req); err != nil {
		rsp.ErrRsp(c, -1, "invalid arguments")
		return
	}

	if !isSafeEdidName(req.Edid) {
		rsp.ErrRsp(c, -1, "invalid arguments")
		return
	}

	file := filepath.Join(CustomEdidDir, req.Edid)

	if err := os.Remove(file); err != nil {
		log.Errorf("delete edid %s failed: %s", req.Edid, err)
		rsp.ErrRsp(c, -2, "delete failed")
		return
	}

	rsp.OkRsp(c)
	log.Debugf("delete edid %s success", req.Edid)
}

func (s *Service) UploadEdid(c *gin.Context) {
	var rsp proto.Response

	file, header, err := c.Request.FormFile("file")
	if err != nil {
		rsp.ErrRsp(c, -1, "bad request")
		return
	}
	defer file.Close()

	name := filepath.Base(header.Filename)
	if !isSafeEdidName(name) || !isBin(name) {
		rsp.ErrRsp(c, -1, "bad request: EDID file name must end with .bin")
		return
	}

	content, err := io.ReadAll(io.LimitReader(file, maxEdidUpload+1))
	if err != nil {
		rsp.ErrRsp(c, -3, "save failed")
		return
	}
	if len(content) > maxEdidUpload {
		rsp.ErrRsp(c, -4, fmt.Sprintf("invalid EDID: file larger than %d bytes", maxEdidUpload))
		return
	}

	data, err := edidpresets.Normalize(content)
	if err != nil {
		rsp.ErrRsp(c, -4, "invalid EDID: "+err.Error())
		return
	}

	if _, err = os.Stat(CustomEdidDir); err != nil {
		_ = os.MkdirAll(CustomEdidDir, 0o755)
	}

	target := filepath.Join(CustomEdidDir, name)
	if err := os.WriteFile(target, data, 0o644); err != nil {
		rsp.ErrRsp(c, -2, "create file failed")
		return
	}

	_ = utils.EnsurePermission(target, 0o644)

	resp := &proto.UploadEdidRsp{
		File: name,
	}
	rsp.OkRspWithData(c, resp)
	log.Debugf("upload edid file: %s", name)
}

var errUnknownEdid = errors.New("unknown EDID")

// loadEdidByName returns the bytes of a code preset, a vendor preset in
// EdidDir or a custom EDID in CustomEdidDir. The name must already have
// passed isSafeEdidName.
func loadEdidByName(name string) (data []byte, isCustom bool, err error) {
	if preset, ok := edidpresets.Lookup(name); ok {
		return preset, false, nil
	}

	srcPath := filepath.Join(EdidDir, name+".bin")
	if _, err := os.Stat(srcPath); os.IsNotExist(err) {
		// custom EDID
		srcPath = filepath.Join(CustomEdidDir, name)
		if _, err := os.Stat(srcPath); os.IsNotExist(err) {
			return nil, false, errUnknownEdid
		}
		isCustom = true
	}

	content, err := os.ReadFile(srcPath)
	if err != nil {
		return nil, false, err
	}
	return content, isCustom, nil
}

type invalidEdidError struct {
	err error
}

func (e *invalidEdidError) Error() string {
	return "invalid EDID: " + e.err.Error()
}

func (e *invalidEdidError) Unwrap() error {
	return e.err
}

// writeEdid is the only path that writes an EDID to the receiver. It
// validates and normalises the data (the driver needs exactly 256 bytes),
// writes it, and reads it back to confirm the driver took it.
func writeEdid(content []byte) error {
	data, err := edidpresets.Normalize(content)
	if err != nil {
		return &invalidEdidError{err: err}
	}

	if err := os.WriteFile(LT6911Edid, data, 0644); err != nil {
		return fmt.Errorf("write %s: %w", LT6911Edid, err)
	}

	var verifyErr error
	for attempt := 0; attempt < edidReadbackAttempts; attempt++ {
		if attempt > 0 {
			time.Sleep(edidReadbackDelay)
		}

		readback, err := os.ReadFile(LT6911Edid)
		if err != nil {
			verifyErr = fmt.Errorf("read back %s: %w", LT6911Edid, err)
			continue
		}

		verifyErr = edidpresets.VerifyReadback(data, readback)
		if verifyErr == nil {
			return nil
		}
	}

	return verifyErr
}

// isSafeEdidName rejects names that could escape the EDID directories.
func isSafeEdidName(name string) bool {
	if name == "" || name == "." || name == ".." {
		return false
	}
	return !strings.ContainsAny(name, `/\`) && name == filepath.Base(name)
}

func isBin(name string) bool {
	nameLower := strings.ToLower(name)
	if strings.HasSuffix(nameLower, ".bin") {
		return true
	}

	return false
}
