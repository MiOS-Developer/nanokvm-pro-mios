package config

import (
	"bytes"
	"reflect"
	"testing"

	"github.com/spf13/viper"
	"gopkg.in/yaml.v3"
)

func loadMiosAi(t *testing.T, doc string) MiosAi {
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
	checkMiosAiDefault()
	return instance.MiosAi
}

func TestMiosAiMissingBlockTakesDefaults(t *testing.T) {
	got := loadMiosAi(t, "proto: https\n")
	if !reflect.DeepEqual(got, defaultMiosAi) {
		t.Fatalf("got %+v, want %+v", got, defaultMiosAi)
	}
	if !got.Enabled {
		t.Fatal("mios_ai must default to enabled")
	}
	if got.ProxyKeyPath != "/etc/mios/nanokvm-ai-proxy.key" {
		t.Fatalf("proxy_key_path default %q", got.ProxyKeyPath)
	}
}

func TestMiosAiExplicitDisable(t *testing.T) {
	got := loadMiosAi(t, "mios_ai:\n  enabled: false\n  upstream: http://127.0.0.1:5001\n")
	want := defaultMiosAi
	want.Enabled = false
	want.Upstream = "http://127.0.0.1:5001"
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}

func TestMiosAiDefaultFileRoundTrip(t *testing.T) {
	data, err := yaml.Marshal(defaultConfig)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(data, []byte("mios_ai:")) || !bytes.Contains(data, []byte("upstream: http://127.0.0.1:5000")) {
		t.Fatalf("default config file lacks the mios_ai block:\n%s", data)
	}
	if got := loadMiosAi(t, string(data)); !reflect.DeepEqual(got, defaultMiosAi) {
		t.Fatalf("got %+v, want %+v", got, defaultMiosAi)
	}
}

func TestMiosAiProxyKeyPathOverride(t *testing.T) {
	got := loadMiosAi(t, "mios_ai:\n  proxy_key_path: /run/mios/k\n")
	if got.ProxyKeyPath != "/run/mios/k" || got.Upstream != defaultMiosAi.Upstream {
		t.Fatalf("got %+v", got)
	}
}
