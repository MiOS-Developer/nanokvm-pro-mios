package atx

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPressWritesOneThenZero(t *testing.T) {
	dev := filepath.Join(t.TempDir(), "value")
	var slept time.Duration
	var during string
	sleep = func(d time.Duration) {
		slept = d
		b, _ := os.ReadFile(dev)
		during = string(b)
	}
	defer func() { sleep = time.Sleep }()

	if err := Press(dev, 0); err != nil {
		t.Fatal(err)
	}
	after, _ := os.ReadFile(dev)
	if during != "1" || string(after) != "0" || slept != DefaultPress {
		t.Fatalf("during %q after %q slept %s", during, after, slept)
	}
}

func TestPressMissingDevice(t *testing.T) {
	if err := Press(filepath.Join(t.TempDir(), "no", "value"), time.Millisecond); err == nil {
		t.Fatal("expected an error")
	}
}

func TestDeviceRejectsUnknownKind(t *testing.T) {
	if _, err := Device("hdd"); err == nil {
		t.Fatal("expected an error")
	}
}
