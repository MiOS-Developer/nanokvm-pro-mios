package ai

import "testing"

func TestWrittenKeyNamesBecomeCodes(t *testing.T) {
	cases := map[string][]string{
		"Ctrl+A":    {"ControlLeft", "KeyA"},
		"PAGE_DOWN": {"PageDown"},
		"page down": {"PageDown"},
		"win":       {"MetaLeft"},
		"esc":       {"Escape"},
		"f5":        {"F5"},
		"7":         {"Digit7"},
		"KeyB":      {"KeyB"},
		"enter":     {"Enter"},
		"+":         {"+"},
	}
	for in, want := range cases {
		got := normalizeKeys([]string{in})
		if len(got) != len(want) {
			t.Fatalf("%q -> %v, want %v", in, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("%q -> %v, want %v", in, got, want)
			}
		}
	}
	report, err := buildKeyComboReport([]string{"ctrl", "a"})
	if err != nil || report[0] != 1 || report[2] != 0x04 {
		t.Fatalf("ctrl a -> %v %v", report, err)
	}
	if _, err := buildKeyComboReport([]string{"nosuchkey"}); err == nil {
		t.Fatal("an unknown key must still fail")
	}
}

func TestCoordinateSpaceAliases(t *testing.T) {
	x, y := 0.5, 0.25
	if _, _, err := absolutePoint(&x, &y, "screenshot"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := absolutePoint(&x, &y, "pixels"); err == nil {
		t.Fatal("pixels must still fail")
	}
}
