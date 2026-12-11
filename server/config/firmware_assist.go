package config

var defaultFirmwareAssist = FirmwareAssist{
	Enabled:        false,
	StableRestoreS: 10,
	TriggerS:       3,
	RearmS:         60,
}

// checkFirmwareAssistDefault fills the firmware_assist block for
// configuration files written before it existed. enabled stays false when
// absent (the zero value); non-positive numbers take the defaults.
func checkFirmwareAssistDefault() {
	a := &instance.FirmwareAssist
	d := defaultFirmwareAssist

	if a.StableRestoreS <= 0 {
		a.StableRestoreS = d.StableRestoreS
	}
	if a.TriggerS <= 0 {
		a.TriggerS = d.TriggerS
	}
	if a.RearmS <= 0 {
		a.RearmS = d.RearmS
	}
}
