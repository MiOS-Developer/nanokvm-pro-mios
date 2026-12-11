package config

import "github.com/spf13/viper"

// MiosAi configures the same-origin bridge to the MiOS AI Mode app
// (service/miosai): /api/mios/ai/* is reverse-proxied to Upstream behind the
// NanoKVM login, and /api/mios/theme serves the design tokens of the
// SSOT-rendered site config at ThemePath. Missing keys take the defaults;
// enabled defaults to true when the key is absent.
type MiosAi struct {
	Enabled bool `yaml:"enabled" mapstructure:"enabled"`
	// Upstream is the AI Mode app's base URL (Flask+SocketIO, loopback).
	Upstream string `yaml:"upstream" mapstructure:"upstream"`
	// ThemePath is the site config rendered by MiOS mios-nanokvm-render.
	ThemePath string `yaml:"theme_path" mapstructure:"theme_path"`
	// DialTimeoutMs bounds connecting to Upstream (a down app answers 503 fast).
	DialTimeoutMs int `yaml:"dial_timeout_ms" mapstructure:"dial_timeout_ms"`
	// ResponseHeaderTimeoutS bounds waiting for Upstream's response headers.
	// It does not cut streaming bodies or upgraded websockets. The app's
	// non-streaming /mios/ask waits on a model call, hence the generous default.
	ResponseHeaderTimeoutS int `yaml:"response_header_timeout_s" mapstructure:"response_header_timeout_s"`
	// ProxyKeyPath is the root-only (0600) shared secret of the proxy auth
	// bridge. The server creates it at startup when missing and sends it to
	// the app as X-Mios-Proxy-Key on every proxied request; the app reads it
	// and treats a loopback request carrying it like its token holder.
	ProxyKeyPath string `yaml:"proxy_key_path" mapstructure:"proxy_key_path"`
	// FrameAncestors are extra https origins that may show the KVM page in a
	// frame, beyond itself and (reached by its tailnet name) its own tailnet.
	FrameAncestors []string `yaml:"frame_ancestors,omitempty" mapstructure:"frame_ancestors"`
}

var defaultMiosAi = MiosAi{
	Enabled:                true,
	Upstream:               "http://127.0.0.1:5000",
	ThemePath:              "/etc/mios/nanokvm-ai.json",
	DialTimeoutMs:          2000,
	ResponseHeaderTimeoutS: 120,
	ProxyKeyPath:           "/etc/mios/nanokvm-ai-proxy.key",
}

// checkMiosAiDefault fills the mios_ai block for configuration files written
// before it existed. A bool cannot tell "absent" from "false", so enabled is
// read through viper.IsSet: absent means the default (true).
func checkMiosAiDefault() {
	a := &instance.MiosAi
	d := defaultMiosAi

	if !viper.IsSet("mios_ai.enabled") {
		a.Enabled = d.Enabled
	}
	if a.Upstream == "" {
		a.Upstream = d.Upstream
	}
	if a.ThemePath == "" {
		a.ThemePath = d.ThemePath
	}
	if a.DialTimeoutMs <= 0 {
		a.DialTimeoutMs = d.DialTimeoutMs
	}
	if a.ResponseHeaderTimeoutS <= 0 {
		a.ResponseHeaderTimeoutS = d.ResponseHeaderTimeoutS
	}
	if a.ProxyKeyPath == "" {
		a.ProxyKeyPath = d.ProxyKeyPath
	}
}
