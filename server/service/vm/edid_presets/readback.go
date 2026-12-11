package edidpresets

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

var ErrReadbackMismatch = errors.New("EDID read-back does not match the written EDID")

// VerifyReadback compares what the driver reports after a write with the
// bytes that were written (a Normalize result).
//
// The driver's read format is not documented, so both a raw binary dump and a
// hex text dump ("00 ff ff ...", "0x00,0xff,...", one or many lines) are
// accepted. A read-back of only the base block is accepted when the written
// second block was zero padding.
func VerifyReadback(written, readback []byte) error {
	got, err := decodeReadback(readback)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrReadbackMismatch, err)
	}

	if len(got) > len(written) {
		// Trailing zeros past the written length carry no EDID data.
		if !isZero(got[len(written):]) {
			return fmt.Errorf("%w: read back %d bytes, wrote %d", ErrReadbackMismatch, len(got), len(written))
		}
		got = got[:len(written)]
	}

	if len(got) < len(written) {
		if len(got) != BlockSize || !isZero(written[BlockSize:]) {
			return fmt.Errorf("%w: read back %d bytes, wrote %d", ErrReadbackMismatch, len(got), len(written))
		}
		written = written[:BlockSize]
	}

	if i := firstDiff(written, got); i >= 0 {
		return fmt.Errorf("%w: first difference at byte %d (wrote 0x%02X, read 0x%02X)", ErrReadbackMismatch, i, written[i], got[i])
	}

	return nil
}

// DecodeReadback decodes what the driver's edid file returns (raw binary or
// hex text) into EDID bytes.
func DecodeReadback(data []byte) ([]byte, error) {
	return decodeReadback(data)
}

func decodeReadback(data []byte) ([]byte, error) {
	if len(data) >= len(Header) && bytes.Equal(data[:len(Header)], Header) {
		return data, nil
	}

	text := strings.ToLower(string(data))
	text = strings.NewReplacer("0x", " ", ",", " ", ":", " ").Replace(text)
	digits := strings.Join(strings.Fields(text), "")
	if digits == "" {
		return nil, errors.New("empty read-back")
	}

	decoded, err := hex.DecodeString(digits)
	if err != nil {
		return nil, fmt.Errorf("read-back is neither binary EDID nor hex text: %v", err)
	}
	return decoded, nil
}

func firstDiff(a, b []byte) int {
	for i := range a {
		if a[i] != b[i] {
			return i
		}
	}
	return -1
}
