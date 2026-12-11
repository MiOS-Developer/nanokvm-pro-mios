package config

import "github.com/spf13/viper"

var defaultHdmiRecovery = HdmiRecovery{
	Enabled:             true,
	PollMs:              250,
	StableS:             3,
	TriggerS:            4,
	PulseMs:             300,
	BackoffInitialS:     2,
	BackoffMaxS:         30,
	MaxPulsesPerEpisode: 8,
}

// checkHdmiRecoveryDefault fills the hdmi_recovery block for configuration
// files written before it existed: enabled defaults to true when the key is
// absent, and non-positive numbers take the defaults.
func checkHdmiRecoveryDefault() {
	r := &instance.HdmiRecovery
	d := defaultHdmiRecovery

	if !viper.IsSet("hdmi_recovery.enabled") {
		r.Enabled = d.Enabled
	}
	if r.PollMs <= 0 {
		r.PollMs = d.PollMs
	}
	if r.StableS <= 0 {
		r.StableS = d.StableS
	}
	if r.TriggerS <= 0 {
		r.TriggerS = d.TriggerS
	}
	if r.PulseMs <= 0 {
		r.PulseMs = d.PulseMs
	}
	if r.BackoffInitialS <= 0 {
		r.BackoffInitialS = d.BackoffInitialS
	}
	if r.BackoffMaxS <= 0 {
		r.BackoffMaxS = d.BackoffMaxS
	}
	if r.MaxPulsesPerEpisode <= 0 {
		r.MaxPulsesPerEpisode = d.MaxPulsesPerEpisode
	}
}
