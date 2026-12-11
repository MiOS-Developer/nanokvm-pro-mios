package config

import (
	"bytes"
	"testing"

	"github.com/spf13/viper"
	"gopkg.in/yaml.v3"
)

func loadFirmwareAssist(t *testing.T, doc string) FirmwareAssist {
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
	checkFirmwareAssistDefault()
	return instance.FirmwareAssist
}

func TestFirmwareAssistMissingBlockTakesDefaults(t *testing.T) {
	got := loadFirmwareAssist(t, "proto: https\n")
	if got != defaultFirmwareAssist {
		t.Fatalf("got %+v, want %+v", got, defaultFirmwareAssist)
	}
	if got.Enabled {
		t.Fatal("firmware assist must default to disabled")
	}
}

func TestFirmwareAssistExplicitValues(t *testing.T) {
	got := loadFirmwareAssist(t, "firmware_assist:\n  enabled: true\n  stable_restore_s: 20\n")
	want := defaultFirmwareAssist
	want.Enabled = true
	want.StableRestoreS = 20
	if got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}

func TestFirmwareAssistDefaultFileRoundTrip(t *testing.T) {
	data, err := yaml.Marshal(defaultConfig)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(data, []byte("firmware_assist:")) || !bytes.Contains(data, []byte("stable_restore_s: 10")) {
		t.Fatalf("default config file lacks the firmware_assist block:\n%s", data)
	}
	if got := loadFirmwareAssist(t, string(data)); got != defaultFirmwareAssist {
		t.Fatalf("got %+v, want %+v", got, defaultFirmwareAssist)
	}
}
