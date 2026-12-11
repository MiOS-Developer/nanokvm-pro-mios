package config

type Config struct {
	Proto          string         `yaml:"proto"`
	Port           Port           `yaml:"port"`
	Cert           Cert           `yaml:"cert"`
	Logger         Logger         `yaml:"logger"`
	Authentication string         `yaml:"authentication"`
	JWT            JWT            `yaml:"jwt"`
	Stun           string         `yaml:"stun"`
	Turn           Turn           `yaml:"turn"`
	HdmiRecovery   HdmiRecovery   `yaml:"hdmi_recovery" mapstructure:"hdmi_recovery"`
	FirmwareAssist FirmwareAssist `yaml:"firmware_assist" mapstructure:"firmware_assist"`
	MiosAi         MiosAi         `yaml:"mios_ai" mapstructure:"mios_ai"`
	Hardware       Hardware       `yaml:"-"`
}

type Logger struct {
	Level string `yaml:"level"`
	File  string `yaml:"file"`
}

type Port struct {
	Http  int `yaml:"http"`
	Https int `yaml:"https"`
}

type Cert struct {
	Crt string `yaml:"crt"`
	Key string `yaml:"key"`
}

type JWT struct {
	SecretKey            string `yaml:"secretKey"`
	RefreshTokenDuration uint64 `yaml:"refreshTokenDuration"`
	RevokeTokensOnLogout bool   `yaml:"revokeTokensOnLogout"`
}

type Turn struct {
	TurnAddr string `yaml:"turnAddr"`
	TurnUser string `yaml:"turnUser"`
	TurnCred string `yaml:"turnCred"`
}

// HdmiRecovery configures the HDMI signal-recovery watchdog
// (service/vm/hdmi_recovery). Missing keys take the defaults.
type HdmiRecovery struct {
	Enabled             bool `yaml:"enabled" mapstructure:"enabled"`
	PollMs              int  `yaml:"poll_ms" mapstructure:"poll_ms"`
	StableS             int  `yaml:"stable_s" mapstructure:"stable_s"`
	TriggerS            int  `yaml:"trigger_s" mapstructure:"trigger_s"`
	PulseMs             int  `yaml:"pulse_ms" mapstructure:"pulse_ms"`
	BackoffInitialS     int  `yaml:"backoff_initial_s" mapstructure:"backoff_initial_s"`
	BackoffMaxS         int  `yaml:"backoff_max_s" mapstructure:"backoff_max_s"`
	MaxPulsesPerEpisode int  `yaml:"max_pulses_per_episode" mapstructure:"max_pulses_per_episode"`
}

// FirmwareAssist configures the HDMI capture assist
// (service/vm/hdmi_assist): while the recovery watchdog reports a flapping or
// lost signal it switches to the BIOS-safe 1080p DVI EDID with loop-out off,
// and restores both once the signal has been stable for stable_restore_s.
// Disabled by default. Missing keys take the defaults.
type FirmwareAssist struct {
	Enabled        bool `yaml:"enabled" mapstructure:"enabled"`
	StableRestoreS int  `yaml:"stable_restore_s" mapstructure:"stable_restore_s"`
	TriggerS       int  `yaml:"trigger_s" mapstructure:"trigger_s"`
	RearmS         int  `yaml:"rearm_s" mapstructure:"rearm_s"`
}

type Hardware struct {
	Version      HWVersion `yaml:"-"`
	GPIOReset    string    `yaml:"-"`
	GPIOPower    string    `yaml:"-"`
	GPIOPowerLED string    `yaml:"-"`
	GPIOHDDLed   string    `yaml:"-"`
}
