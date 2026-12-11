// Package atx drives the ATX power and reset buttons through the GPIO lines
// configured in config.Hardware. It is the code behind POST /api/vm/gpio,
// split out (cgo-free) so other services (the BIOS key macro) can press the
// same buttons without importing service/vm.
package atx

import (
	"fmt"
	"os"
	"time"

	"NanoKVM-Server/config"

	log "github.com/sirupsen/logrus"
)

const (
	Power = "power"
	Reset = "reset"

	// DefaultPress is the button press used when no duration is given.
	DefaultPress = 800 * time.Millisecond
)

// sleep is replaced in tests.
var sleep = time.Sleep

// Device returns the GPIO value file of the power or reset button.
func Device(kind string) (string, error) {
	conf := config.GetInstance().Hardware
	switch kind {
	case Power:
		return conf.GPIOPower, nil
	case Reset:
		return conf.GPIOReset, nil
	default:
		return "", fmt.Errorf("invalid power event: %s", kind)
	}
}

// Press holds the button on device for d (DefaultPress when d <= 0).
func Press(device string, d time.Duration) error {
	if d <= 0 {
		d = DefaultPress
	}

	if err := os.WriteFile(device, []byte("1"), 0o666); err != nil {
		log.Errorf("write gpio %s failed: %s", device, err)
		return err
	}

	sleep(d)

	if err := os.WriteFile(device, []byte("0"), 0o666); err != nil {
		log.Errorf("write gpio %s failed: %s", device, err)
		return err
	}

	return nil
}

// PressButton presses the power or reset button for DefaultPress.
func PressButton(kind string) error {
	device, err := Device(kind)
	if err != nil {
		return err
	}
	return Press(device, DefaultPress)
}
