// Package edidpresets holds the EDID logic that does not touch the device:
// validation and normalisation of every EDID written to the LT6911 receiver,
// read-back comparison, and the presets generated in code.
//
// It has no cgo dependencies so it can be built and tested on any host
// (CGO_ENABLED=0 go test ./service/vm/edid_presets/).
package edidpresets

import (
	"bytes"
	"errors"
	"fmt"
)

const (
	// BlockSize is the size of one EDID block (base block or extension).
	BlockSize = 128
	// DriverSize is the only length the lt6911 driver accepts for a write.
	DriverSize = 2 * BlockSize

	extensionCountOffset = 126
)

var Header = []byte{0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00}

var (
	ErrLength         = errors.New("invalid EDID length")
	ErrHeader         = errors.New("invalid EDID header")
	ErrChecksum       = errors.New("invalid EDID checksum")
	ErrExtensionCount = errors.New("EDID extension count does not match length")
	ErrPadding        = errors.New("EDID has no extension but the second block is not zero padding")
)

// Normalize validates an EDID and returns the exact 256 bytes to write to the
// lt6911 driver.
//
// Accepted inputs:
//   - 128 bytes, extension count 0: padded with zeros to 256 bytes, because the
//     driver rejects 128-byte writes;
//   - 256 bytes, extension count 1: base block plus one extension, both with a
//     valid checksum;
//   - 256 bytes, extension count 0, second block all zeros: an already padded
//     base block (e.g. a previous Normalize result or a read-back).
//
// Anything else is rejected with an error wrapping one of the Err* values.
func Normalize(data []byte) ([]byte, error) {
	if len(data) != BlockSize && len(data) != DriverSize {
		return nil, fmt.Errorf("%w: %d bytes, want %d or %d", ErrLength, len(data), BlockSize, DriverSize)
	}

	if !bytes.Equal(data[:len(Header)], Header) {
		return nil, fmt.Errorf("%w: got % X, want % X", ErrHeader, data[:len(Header)], Header)
	}

	if sum := blockSum(data[:BlockSize]); sum != 0 {
		return nil, fmt.Errorf("%w: base block sums to 0x%02X, want 0x00", ErrChecksum, sum)
	}

	extensions := int(data[extensionCountOffset])
	switch {
	case len(data) == BlockSize && extensions == 0:
		out := make([]byte, DriverSize)
		copy(out, data)
		return out, nil

	case len(data) == BlockSize:
		return nil, fmt.Errorf("%w: %d extension block(s) declared but only the base block is present", ErrExtensionCount, extensions)

	case extensions == 0:
		if !isZero(data[BlockSize:]) {
			return nil, ErrPadding
		}
		return bytes.Clone(data), nil

	case extensions == 1:
		if sum := blockSum(data[BlockSize:]); sum != 0 {
			return nil, fmt.Errorf("%w: extension block sums to 0x%02X, want 0x00", ErrChecksum, sum)
		}
		return bytes.Clone(data), nil

	default:
		return nil, fmt.Errorf("%w: %d extension blocks declared, at most 1 fits in %d bytes", ErrExtensionCount, extensions, DriverSize)
	}
}

// Checksum returns the byte that makes block (the first 127 bytes of an
// EDID block) sum to zero modulo 256.
func Checksum(block []byte) byte {
	var sum byte
	for _, b := range block[:BlockSize-1] {
		sum += b
	}
	return -sum
}

func blockSum(block []byte) byte {
	var sum byte
	for _, b := range block {
		sum += b
	}
	return sum
}

func isZero(b []byte) bool {
	for _, v := range b {
		if v != 0 {
			return false
		}
	}
	return true
}
