package edidpresets

import (
	"strings"
)

// BIOS1080pDVI is the ID of the firmware-safe 1080p60 preset.
//
// Host firmware (UEFI GOP / VBIOS / GRUB) often fails to bring up output on
// EDIDs with a CTA-861 extension, HDMI VSDB, or many modes. This preset is
// the most conservative EDID that still yields 1080p: EDID 1.3, base block
// only (so the source drives DVI-style TMDS), one preferred CEA-861 1080p60
// timing at 148.5 MHz, a few legacy fallbacks, and a range-limits descriptor.
const BIOS1080pDVI = "nanokvm-pro-1920x1080-60-dvi"

// biosProductName is the monitor name descriptor text. A display descriptor
// holds at most 13 characters, so "BIOS 1080p DVI" (14) is written without
// its first space.
const biosProductName = "BIOS1080p DVI"

// SerialTag is byte 12 of every preset generated here; it does not collide
// with the serial bytes of the built-in vendor presets in /kvmcomm/edid.
const SerialTag = 0x44

type preset struct {
	id    string
	build func() []byte
}

var presets = []preset{
	{id: BIOS1080pDVI, build: bios1080pDVI},
}

// Names returns the IDs of the presets generated in code.
func Names() []string {
	names := make([]string, 0, len(presets))
	for _, p := range presets {
		names = append(names, p.id)
	}
	return names
}

// Lookup returns the 256-byte driver image of a code-generated preset. The
// "nanokvm-pro-" prefix is optional, so "1920x1080-60-dvi" also matches.
func Lookup(name string) ([]byte, bool) {
	for _, p := range presets {
		if name == p.id || "nanokvm-pro-"+name == p.id {
			data, err := Normalize(p.build())
			if err != nil {
				// A generated preset is covered by tests; never write a broken one.
				return nil, false
			}
			return data, true
		}
	}
	return nil, false
}

// Identify returns the preset ID whose EDID equals data (binary, 128 or 256
// bytes), or "" when none does.
func Identify(data []byte) string {
	for _, p := range presets {
		want, ok := Lookup(p.id)
		if ok && VerifyReadback(want, data) == nil {
			return p.id
		}
	}
	return ""
}

func bios1080pDVI() []byte {
	e := make([]byte, BlockSize)

	copy(e[0:8], Header)

	// Manufacturer "SIP" (5-bit letters, big-endian), product code 0x1080.
	e[8], e[9] = 0x4D, 0x30
	e[10], e[11] = 0x80, 0x10
	e[12] = SerialTag
	e[16] = 1  // week
	e[17] = 35 // 2025
	e[18] = 1  // EDID 1.3
	e[19] = 3
	e[20] = 0x80 // digital input
	e[21] = 53   // 53 x 30 cm
	e[22] = 30
	e[23] = 120  // gamma 2.2
	e[24] = 0x0E // RGB colour, sRGB default, preferred timing in DTD 1

	// sRGB chromaticity.
	copy(e[25:35], []byte{0xEE, 0x91, 0xA3, 0x54, 0x4C, 0x99, 0x26, 0x0F, 0x50, 0x54})

	// Established timings: 640x480@60, 800x600@60, 1024x768@60.
	e[35] = 0x20 | 0x01
	e[36] = 0x08
	e[37] = 0x00

	// Standard timings: 1280x720@60 (16:9), the rest unused.
	for i := 38; i < 54; i += 2 {
		e[i], e[i+1] = 0x01, 0x01
	}
	e[38], e[39] = 1280/8-31, 0xC0

	// DTD 1: CEA-861 VIC 16, 1920x1080p60, 148.5 MHz,
	// H 1920+88+44+148 (2200), V 1080+4+5+36 (1125), +H +V, 531 x 298 mm.
	copy(e[54:72], []byte{
		0x02, 0x3A, 0x80, 0x18, 0x71, 0x38, 0x2D, 0x40,
		0x58, 0x2C, 0x45, 0x00, 0x13, 0x2A, 0x21, 0x00, 0x00, 0x1E,
	})

	// Display range limits: 50-75 Hz, 30-70 kHz, 150 MHz, no secondary timing.
	copy(e[72:90], []byte{
		0x00, 0x00, 0x00, 0xFD, 0x00,
		50, 75, 30, 70, 150 / 10, 0x00,
		0x0A, 0x20, 0x20, 0x20, 0x20, 0x20, 0x20,
	})

	// Monitor name.
	copy(e[90:108], textDescriptor(0xFC, biosProductName))

	// Dummy descriptor.
	copy(e[108:126], []byte{0x00, 0x00, 0x00, 0x10, 0x00})

	e[126] = 0 // no extension blocks
	e[127] = Checksum(e)
	return e
}

// textDescriptor builds an 18-byte display descriptor carrying up to 13
// characters, terminated by LF and padded with spaces.
func textDescriptor(tag byte, text string) []byte {
	d := []byte{0x00, 0x00, 0x00, tag, 0x00}
	if len(text) > 13 {
		text = text[:13]
	}
	if len(text) < 13 {
		text += "\n" + strings.Repeat(" ", 12-len(text))
	}
	return append(d, text...)
}
