package proto

type GetHidModeRsp struct {
	Mode string `json:"mode"` // normal or hid-only
}

type SetHidModeReq struct {
	Mode string `validate:"required"` // normal or hid-only
}

type ShortcutKey struct {
	Code  string `json:"code"`
	Label string `json:"label"`
}

type Shortcut struct {
	ID   string        `json:"id"`
	Keys []ShortcutKey `json:"keys"`
}

type GetShortcutsRsp struct {
	Shortcuts []Shortcut `json:"shortcuts"`
}

type AddShortcutReq struct {
	Keys []ShortcutKey `validate:"required"`
}

type DeleteShortcutReq struct {
	ID string `validate:"required"`
}

type SetLeaderKeyReq struct {
	Key string `validate:"omitempty"`
}

type GetLeaderKeyRsp struct {
	Key string `json:"key"`
}

// FirmwareMacroReq starts the BIOS/UEFI key macro. Zero values take the
// defaults (hold_s 8, interval_ms 200, reset "none").
type FirmwareMacroReq struct {
	Key        string `form:"key" json:"key" validate:"required"` // del / f2 / f11 / f12 / esc
	HoldS      int    `form:"hold_s" json:"hold_s"`               // 1-30
	IntervalMs int    `form:"interval_ms" json:"interval_ms"`     // 100-1000
	Reset      string `form:"reset" json:"reset"`                 // none / power / reset
}

type FirmwareMacroRsp struct {
	Running     bool   `json:"running"`
	Result      string `json:"result"` // "" (never run) / running / done / cancelled / failed
	Key         string `json:"key"`
	HoldS       int    `json:"holdS"`
	IntervalMs  int    `json:"intervalMs"`
	Reset       string `json:"reset"`
	StartedAt   int64  `json:"startedAt"`  // unix milliseconds, 0 if never
	EndsAt      int64  `json:"endsAt"`     // end of the tapping window, 0 until tapping starts
	FinishedAt  int64  `json:"finishedAt"` // 0 while running
	Taps        int    `json:"taps"`
	WriteErrors int    `json:"writeErrors"`
	LastError   string `json:"lastError"`
}
