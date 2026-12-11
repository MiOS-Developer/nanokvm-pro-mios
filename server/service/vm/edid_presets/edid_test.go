package edidpresets

import (
	"bytes"
	"errors"
	"fmt"
	"strings"
	"testing"
)

func baseBlock(extensions byte) []byte {
	b := bios1080pDVI()
	b[126] = extensions
	b[127] = Checksum(b)
	return b
}

func extensionBlock() []byte {
	b := make([]byte, BlockSize)
	b[0], b[1] = 0x02, 0x03 // CTA-861 rev 3
	b[2] = 4                // no data blocks, DTDs would start at 4
	b[127] = Checksum(b)
	return b
}

func TestNormalizeGood(t *testing.T) {
	t.Run("128 padded to 256", func(t *testing.T) {
		in := baseBlock(0)
		out, err := Normalize(in)
		if err != nil {
			t.Fatalf("valid 128-byte EDID rejected: %v", err)
		}
		if len(out) != DriverSize {
			t.Fatalf("len = %d, want %d", len(out), DriverSize)
		}
		if !bytes.Equal(out[:BlockSize], in) || !isZero(out[BlockSize:]) {
			t.Fatal("padding changed the base block or is not zero")
		}
		in[0] = 0x42
		if out[0] != 0x00 {
			t.Fatal("Normalize aliases its input")
		}
	})

	t.Run("256 with one extension", func(t *testing.T) {
		in := append(baseBlock(1), extensionBlock()...)
		out, err := Normalize(in)
		if err != nil {
			t.Fatalf("valid 256-byte EDID rejected: %v", err)
		}
		if !bytes.Equal(out, in) {
			t.Fatal("256-byte EDID modified")
		}
	})

	t.Run("256 already padded", func(t *testing.T) {
		in := append(baseBlock(0), make([]byte, BlockSize)...)
		if _, err := Normalize(in); err != nil {
			t.Fatalf("padded EDID rejected: %v", err)
		}
	})
}

func TestNormalizeBad(t *testing.T) {
	badHeader := baseBlock(0)
	badHeader[7] = 0xFF
	badHeader[127] = Checksum(badHeader)

	badChecksum := baseBlock(0)
	badChecksum[127]++

	badExtChecksum := append(baseBlock(1), extensionBlock()...)
	badExtChecksum[255]++

	garbagePadding := append(baseBlock(0), make([]byte, BlockSize)...)
	garbagePadding[200] = 1

	cases := []struct {
		name string
		in   []byte
		want error
	}{
		{"empty", nil, ErrLength},
		{"127 bytes", baseBlock(0)[:127], ErrLength},
		{"129 bytes", append(baseBlock(0), 0), ErrLength},
		{"384 bytes", append(append(baseBlock(2), extensionBlock()...), extensionBlock()...), ErrLength},
		{"bad header", badHeader, ErrHeader},
		{"all zero", make([]byte, DriverSize), ErrHeader},
		{"bad base checksum", badChecksum, ErrChecksum},
		{"bad extension checksum", badExtChecksum, ErrChecksum},
		{"128 declares extension", baseBlock(1), ErrExtensionCount},
		{"256 declares two extensions", append(baseBlock(2), extensionBlock()...), ErrExtensionCount},
		{"256 no extension, junk tail", garbagePadding, ErrPadding},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			out, err := Normalize(c.in)
			if !errors.Is(err, c.want) {
				t.Fatalf("err = %v, want %v", err, c.want)
			}
			if out != nil {
				t.Fatal("rejected EDID returned data")
			}
		})
	}
}

func TestVerifyReadback(t *testing.T) {
	written, err := Normalize(baseBlock(0))
	if err != nil {
		t.Fatal(err)
	}

	var spaced, prefixed strings.Builder
	for i, b := range written {
		fmt.Fprintf(&spaced, "%02x ", b)
		if i%16 == 15 {
			spaced.WriteString("\n")
		}
		fmt.Fprintf(&prefixed, "0x%02X,", b)
	}

	good := map[string][]byte{
		"binary":           written,
		"binary base only": written[:BlockSize],
		"binary extra 0s":  append(bytes.Clone(written), 0, 0),
		"hex spaced":       []byte(spaced.String()),
		"hex 0x prefixed":  []byte(prefixed.String()),
	}
	for name, rb := range good {
		if err := VerifyReadback(written, rb); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}

	changed := bytes.Clone(written)
	changed[20] ^= 1
	ext := append(baseBlock(1), extensionBlock()...)
	bad := map[string]struct{ w, rb []byte }{
		"one byte differs":           {written, changed},
		"empty":                      {written, nil},
		"not hex":                    {written, []byte("disappear\n")},
		"base only, extension wrote": {ext, ext[:BlockSize]},
		"short":                      {written, written[:64]},
		"extra non-zero":             {written, append(bytes.Clone(written), 1)},
	}
	for name, c := range bad {
		if err := VerifyReadback(c.w, c.rb); !errors.Is(err, ErrReadbackMismatch) {
			t.Errorf("%s: err = %v, want ErrReadbackMismatch", name, err)
		}
	}
}

func TestBIOS1080pDVIPreset(t *testing.T) {
	raw := bios1080pDVI()
	if len(raw) != BlockSize {
		t.Fatalf("preset is %d bytes, want one base block", len(raw))
	}

	data, ok := Lookup(BIOS1080pDVI)
	if !ok {
		t.Fatal("preset not found")
	}
	if _, ok := Lookup("1920x1080-60-dvi"); !ok {
		t.Fatal("short preset name not accepted")
	}
	if _, ok := Lookup("nanokvm-pro-1920x1080-60"); ok {
		t.Fatal("vendor preset name resolved to a code preset")
	}
	if len(data) != DriverSize || !isZero(data[BlockSize:]) {
		t.Fatal("preset not padded to the driver size")
	}
	if _, err := Normalize(data); err != nil {
		t.Fatalf("preset fails validation: %v", err)
	}

	e := data
	if e[18] != 1 || e[19] != 3 {
		t.Errorf("EDID version %d.%d, want 1.3", e[18], e[19])
	}
	if e[126] != 0 {
		t.Errorf("extension count %d, want 0 (no CTA extension)", e[126])
	}
	if e[20]&0x80 == 0 {
		t.Error("not a digital input")
	}
	if e[24]&0x02 == 0 {
		t.Error("preferred timing bit not set")
	}
	if e[35] != 0x21 || e[36] != 0x08 || e[37] != 0 {
		t.Errorf("established timings % X, want 21 08 00", e[35:38])
	}
	if e[38] != 0x81 || e[39] != 0xC0 {
		t.Errorf("standard timing 1 % X, want 1280x720@60 (81 C0)", e[38:40])
	}
	for i := 40; i < 54; i += 2 {
		if e[i] != 0x01 || e[i+1] != 0x01 {
			t.Errorf("standard timing at %d not unused", i)
		}
	}

	// Preferred detailed timing: decode it rather than trusting the literal.
	d := e[54:72]
	clockKHz := (int(d[0]) | int(d[1])<<8) * 10
	hActive := int(d[2]) | int(d[4]>>4)<<8
	hBlank := int(d[3]) | int(d[4]&0x0F)<<8
	vActive := int(d[5]) | int(d[7]>>4)<<8
	vBlank := int(d[6]) | int(d[7]&0x0F)<<8
	hSyncOff := int(d[8]) | int(d[11]>>6)<<8
	hSyncW := int(d[9]) | int(d[11]>>4&3)<<8
	vSyncOff := int(d[10]>>4) | int(d[11]>>2&3)<<4
	vSyncW := int(d[10]&0x0F) | int(d[11]&3)<<4
	got := [9]int{clockKHz, hActive, hBlank, vActive, vBlank, hSyncOff, hSyncW, vSyncOff, vSyncW}
	want := [9]int{148500, 1920, 280, 1080, 45, 88, 44, 4, 5}
	if got != want {
		t.Errorf("DTD = %v, want CEA-861 1080p60 %v", got, want)
	}
	if hz := float64(clockKHz*1000) / float64((hActive+hBlank)*(vActive+vBlank)); hz < 59.99 || hz > 60.01 {
		t.Errorf("refresh %.3f Hz, want 60", hz)
	}
	if d[17] != 0x1E {
		t.Errorf("sync flags 0x%02X, want digital separate +H +V (0x1E)", d[17])
	}

	r := e[72:90]
	if !bytes.Equal(r[:5], []byte{0, 0, 0, 0xFD, 0}) {
		t.Fatalf("descriptor 2 is not range limits: % X", r[:5])
	}
	if r[5] != 50 || r[6] != 75 || r[7] != 30 || r[8] != 70 || r[9] != 15 {
		t.Errorf("range limits % d, want 50-75 Hz 30-70 kHz 150 MHz", r[5:10])
	}

	n := e[90:108]
	if !bytes.Equal(n[:5], []byte{0, 0, 0, 0xFC, 0}) {
		t.Fatalf("descriptor 3 is not a monitor name: % X", n[:5])
	}
	if name := string(n[5:]); name != "BIOS1080p DVI" {
		t.Errorf("product name %q", name)
	}

	if e[12] != SerialTag {
		t.Errorf("serial tag 0x%02X", e[12])
	}
	for _, vendor := range []byte{0x12, 0x30, 0x36, 0x39, 0x3f} {
		if e[12] == vendor {
			t.Errorf("serial tag collides with vendor preset 0x%02X", vendor)
		}
	}

	if Identify(data) != BIOS1080pDVI || Identify(data[:BlockSize]) != BIOS1080pDVI {
		t.Error("Identify does not recognise the preset")
	}
	other := bytes.Clone(data)
	other[21]++
	if Identify(other) != "" {
		t.Error("Identify matched a different EDID")
	}
}

func TestNames(t *testing.T) {
	names := Names()
	if len(names) != 1 || names[0] != BIOS1080pDVI {
		t.Fatalf("Names() = %v", names)
	}
}

func TestDecodeReadbackRoundTrip(t *testing.T) {
	want, ok := Lookup(BIOS1080pDVI)
	if !ok {
		t.Fatal("preset missing")
	}

	got, err := DecodeReadback(want)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("binary: %v", err)
	}

	var hexText strings.Builder
	for i, b := range want {
		if i > 0 && i%16 == 0 {
			hexText.WriteString("\n")
		}
		fmt.Fprintf(&hexText, "%02x ", b)
	}
	got, err = DecodeReadback([]byte(hexText.String()))
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("hex text: %v", err)
	}

	if _, err := DecodeReadback([]byte("not an edid")); err == nil {
		t.Fatal("garbage decoded")
	}
}
