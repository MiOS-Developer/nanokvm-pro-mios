package config

import (
	"bytes"
	"testing"

	"github.com/spf13/viper"
	"gopkg.in/yaml.v3"
)

func loadHdmiRecovery(t *testing.T, doc string) HdmiRecovery {
	t.Helper()
	viper.Reset()
	defer viper.Reset()
	viper.SetConfigType("yaml")
	if err := viper.ReadConfig(bytes.NewBufferString(doc)); err != nil {
		t.Fatal(err)
	}
	instance = Config{}
	if err := viper.Unmarshal(&instance); err != nil {
		t.Fatal(err)
	}
	checkHdmiRecoveryDefault()
	return instance.HdmiRecovery
}

func TestHdmiRecoveryMissingBlockTakesDefaults(t *testing.T) {
	got := loadHdmiRecovery(t, "proto: https\nport:\n  http: 80\n  https: 443\n")
	if got != defaultHdmiRecovery {
		t.Fatalf("got %+v, want %+v", got, defaultHdmiRecovery)
	}
}

func TestHdmiRecoveryExplicitValues(t *testing.T) {
	got := loadHdmiRecovery(t, "hdmi_recovery:\n  enabled: false\n  poll_ms: 500\n  max_pulses_per_episode: 3\n")
	want := defaultHdmiRecovery
	want.Enabled = false
	want.PollMs = 500
	want.MaxPulsesPerEpisode = 3
	if got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}

func TestHdmiRecoveryDefaultFileRoundTrip(t *testing.T) {
	data, err := yaml.Marshal(defaultConfig)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(data, []byte("hdmi_recovery:")) || !bytes.Contains(data, []byte("max_pulses_per_episode: 8")) {
		t.Fatalf("default config file lacks the hdmi_recovery block:\n%s", data)
	}
	if got := loadHdmiRecovery(t, string(data)); got != defaultHdmiRecovery {
		t.Fatalf("got %+v, want %+v", got, defaultHdmiRecovery)
	}
}
