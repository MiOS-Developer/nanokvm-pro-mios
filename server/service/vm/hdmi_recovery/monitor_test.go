package hdmirecovery

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// fakeClock advances only when told to (or when the monitor sleeps).
type fakeClock struct{ t time.Time }

func (c *fakeClock) Now() time.Time        { return c.t }
func (c *fakeClock) Sleep(d time.Duration) { c.t = c.t.Add(d) }

// fakeProc is a temporary stand-in for /proc/lt6911_info that records every
// write to hdmi_power.
type fakeProc struct {
	t   *testing.T
	dir string
}

func newFakeProc(t *testing.T) *fakeProc {
	t.Helper()
	p := &fakeProc{t: t, dir: t.TempDir()}
	p.write(HdmiPowerFile, "1")
	p.write(CapturePowerFile, "on")
	return p
}

func (p *fakeProc) write(name, value string) {
	p.t.Helper()
	if err := os.WriteFile(filepath.Join(p.dir, name), []byte(value), 0644); err != nil {
		p.t.Fatal(err)
	}
}

func (p *fakeProc) remove(name string) {
	p.t.Helper()
	if err := os.Remove(filepath.Join(p.dir, name)); err != nil {
		p.t.Fatal(err)
	}
}

func (p *fakeProc) setRes(w, h int) {
	p.write(WidthFile, strconv.Itoa(w))
	p.write(HeightFile, strconv.Itoa(h))
}

func (p *fakeProc) hdmiPower() string {
	p.t.Helper()
	data, err := os.ReadFile(filepath.Join(p.dir, HdmiPowerFile))
	if err != nil {
		p.t.Fatal(err)
	}
	return strings.TrimSpace(string(data))
}

type harness struct {
	t     *testing.T
	proc  *fakeProc
	clock *fakeClock
	m     *Monitor
	poll  time.Duration
}

func newHarness(t *testing.T, cfg Config) *harness {
	t.Helper()
	proc := newFakeProc(t)
	clock := &fakeClock{t: time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)}
	m := New(cfg, proc.dir, clock)
	return &harness{t: t, proc: proc, clock: clock, m: m, poll: time.Duration(m.cfg.PollMs) * time.Millisecond}
}

// run ticks for d of fake time and returns how many pulses happened.
func (h *harness) run(d time.Duration) int {
	before := h.m.Status().TotalPulses
	end := h.clock.Now().Add(d)
	for h.clock.Now().Before(end) {
		h.clock.t = h.clock.t.Add(h.poll)
		h.m.Tick()
		if got := h.proc.hdmiPower(); got != "1" {
			h.t.Fatalf("hdmi_power left at %q after a tick", got)
		}
	}
	return h.m.Status().TotalPulses - before
}

// pulseTimes ticks for d and returns the fake time of each pulse.
func (h *harness) pulseTimes(d time.Duration) []time.Time {
	var times []time.Time
	end := h.clock.Now().Add(d)
	last := h.m.Status().TotalPulses
	for h.clock.Now().Before(end) {
		h.clock.t = h.clock.t.Add(h.poll)
		h.m.Tick()
		if st := h.m.Status(); st.TotalPulses != last {
			last = st.TotalPulses
			times = append(times, st.LastPulse)
		}
	}
	return times
}

func TestNoPulseWhenStable(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	h.proc.setRes(1920, 1080)

	if n := h.run(2 * time.Minute); n != 0 {
		t.Fatalf("pulsed %d time(s) on a stable signal", n)
	}
	if c := h.m.Status().Classification; c != Stable {
		t.Fatalf("classification = %s, want %s", c, Stable)
	}
}

func TestSingleModeChangeDoesNotPulse(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	h.proc.setRes(640, 480)
	h.run(10 * time.Second)

	// BIOS -> OS mode switch: one change, then stable again.
	h.proc.setRes(1920, 1080)
	if n := h.run(30 * time.Second); n != 0 {
		t.Fatalf("pulsed %d time(s) on a single mode change", n)
	}
}

// A normal OS mode switch blanks (0x0) for a moment before the new mode comes
// up. The new mode settling must not be pulsed even though the blank plus the
// settle time exceeds trigger_s.
func TestModeChangeWithBlankGapDoesNotPulse(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	h.proc.setRes(1920, 1080)
	h.run(10 * time.Second)

	h.proc.setRes(0, 0)
	n := h.run(1500 * time.Millisecond)
	h.proc.setRes(2560, 1440)
	n += h.run(30 * time.Second)
	if n != 0 {
		t.Fatalf("pulsed %d time(s) on a mode switch with a blank gap", n)
	}
}

func TestPulsesWhenUnstableWithBackoff(t *testing.T) {
	cfg := DefaultConfig()
	h := newHarness(t, cfg)
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)

	// Garbage timings: HTotal fine, VTotal tiny.
	h.proc.setRes(1920, 27)
	start := h.clock.Now()
	times := h.pulseTimes(70 * time.Second)

	if len(times) < 4 {
		t.Fatalf("got %d pulse(s), want at least 4", len(times))
	}

	// First pulse after trigger_s.
	first := times[0].Sub(start)
	trigger := time.Duration(cfg.TriggerS) * time.Second
	if first < trigger || first > trigger+h.poll {
		t.Fatalf("first pulse after %s, want ~%s", first, trigger)
	}

	// Gaps: 2s, 4s, 8s, 16s, 30s (pulse_ms of fake sleep adds at most one poll).
	want := []time.Duration{2, 4, 8, 16, 30}
	for i := 1; i < len(times) && i <= len(want); i++ {
		gap := times[i].Sub(times[i-1])
		w := want[i-1] * time.Second
		if gap < w || gap > w+2*h.poll+time.Duration(cfg.PulseMs)*time.Millisecond {
			t.Fatalf("gap before pulse %d = %s, want ~%s", i+1, gap, w)
		}
	}

	if c := h.m.Status().Classification; c != Unstable {
		t.Fatalf("classification = %s, want %s", c, Unstable)
	}
}

func TestFlappingPlausibleModesPulse(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)

	pulses := 0
	for i := 0; i < 12; i++ {
		if i%2 == 0 {
			h.proc.setRes(1024, 768)
		} else {
			h.proc.setRes(1920, 1080)
		}
		pulses += h.run(time.Second)
	}
	if pulses == 0 {
		t.Fatal("no pulse while the resolution flapped every second")
	}
}

func TestCapPerEpisode(t *testing.T) {
	cfg := DefaultConfig()
	cfg.MaxPulsesPerEpisode = 3
	cfg.BackoffMaxS = 2
	h := newHarness(t, cfg)
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)

	h.proc.setRes(0, 0)
	if n := h.run(5 * time.Minute); n != 3 {
		t.Fatalf("pulsed %d time(s), want cap of 3", n)
	}
	st := h.m.Status()
	if st.EpisodePulses != 3 || st.Classification != Absent {
		t.Fatalf("status = %+v", st)
	}
}

func TestResetAfterStability(t *testing.T) {
	cfg := DefaultConfig()
	cfg.MaxPulsesPerEpisode = 2
	cfg.BackoffMaxS = 2
	h := newHarness(t, cfg)
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)

	h.proc.setRes(0, 0)
	if n := h.run(time.Minute); n != 2 {
		t.Fatalf("first episode pulsed %d time(s), want 2", n)
	}

	// Signal comes back and holds: episode resets.
	h.proc.setRes(1920, 1080)
	if n := h.run(10 * time.Second); n != 0 {
		t.Fatalf("pulsed %d time(s) after recovery", n)
	}
	if st := h.m.Status(); st.EpisodePulses != 0 || st.Classification != Stable {
		t.Fatalf("status after recovery = %+v", st)
	}

	// A new episode gets a fresh budget.
	h.proc.setRes(0, 0)
	if n := h.run(time.Minute); n != 2 {
		t.Fatalf("second episode pulsed %d time(s), want 2", n)
	}
	if total := h.m.Status().TotalPulses; total != 4 {
		t.Fatalf("total pulses = %d, want 4", total)
	}
}

func TestNoPulseWhenAbsentFromStart(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	h.proc.setRes(0, 0)
	if n := h.run(time.Minute); n != 0 {
		t.Fatalf("pulsed %d time(s) with no signal ever seen", n)
	}
	if c := h.m.Status().Classification; c != Absent {
		t.Fatalf("classification = %s, want %s", c, Absent)
	}
}

func TestStatusFileDisappear(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)

	h.proc.write(StatusFile, "disappear\n")
	if n := h.run(10 * time.Second); n == 0 {
		t.Fatal("no pulse while status reported disappear")
	}
	if c := h.m.Status().Classification; c != Absent {
		t.Fatalf("classification = %s, want %s", c, Absent)
	}
}

func TestMissingFiles(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	// No width/height files at all.
	if n := h.run(time.Minute); n != 0 {
		t.Fatalf("pulsed %d time(s) with no state files", n)
	}
	if c := h.m.Status().Classification; c != Unknown {
		t.Fatalf("classification = %s, want %s", c, Unknown)
	}

	// Signal seen, then the files vanish mid-episode: never act blind.
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)
	h.proc.setRes(1920, 27)
	h.run(2 * time.Second)
	h.proc.remove(HeightFile)
	if n := h.run(time.Minute); n != 0 {
		t.Fatalf("pulsed %d time(s) with the height file missing", n)
	}

	// Missing optional files (power, status) do not matter.
	h.proc.remove(CapturePowerFile)
	h.proc.setRes(1920, 1080)
	if n := h.run(10 * time.Second); n != 0 {
		t.Fatalf("pulsed %d time(s) on a stable signal", n)
	}
	if c := h.m.Status().Classification; c != Stable {
		t.Fatalf("classification = %s, want %s", c, Stable)
	}
}

func TestUnwritableHdmiPowerDoesNotPanic(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)

	// Replace hdmi_power with a directory: every write fails, even as root.
	h.proc.remove(HdmiPowerFile)
	if err := os.Mkdir(filepath.Join(h.proc.dir, HdmiPowerFile), 0755); err != nil {
		t.Fatal(err)
	}

	h.proc.setRes(1920, 27)
	for i := 0; i < 100; i++ {
		h.clock.t = h.clock.t.Add(h.poll)
		h.m.Tick()
	}
	// Attempts are still counted and bounded by the backoff.
	if st := h.m.Status(); st.EpisodePulses == 0 || st.EpisodePulses > 4 {
		t.Fatalf("episode pulses = %d, want 1..4 within 25s", st.EpisodePulses)
	}
}

func TestCaptureOffIsUnknown(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)

	h.proc.write(CapturePowerFile, "off")
	h.proc.setRes(0, 0)
	if n := h.run(time.Minute); n != 0 {
		t.Fatalf("pulsed %d time(s) with capture switched off", n)
	}
}

func TestDisabledNeverPulses(t *testing.T) {
	cfg := DefaultConfig()
	cfg.Enabled = false
	h := newHarness(t, cfg)
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)
	h.proc.setRes(1920, 27)
	if n := h.run(time.Minute); n != 0 {
		t.Fatalf("pulsed %d time(s) while disabled", n)
	}
}

func TestBackoffSequence(t *testing.T) {
	m := New(DefaultConfig(), t.TempDir(), &fakeClock{})
	want := []int{2, 4, 8, 16, 30, 30, 30, 30}
	for i, w := range want {
		if got := m.backoffLocked(i + 1); got != time.Duration(w)*time.Second {
			t.Fatalf("backoff(%d) = %s, want %ds", i+1, got, w)
		}
	}
}

func TestNormalizedDefaults(t *testing.T) {
	got := Config{Enabled: true}.Normalized()
	if got != DefaultConfig() {
		t.Fatalf("Normalized() = %+v, want %+v", got, DefaultConfig())
	}
}

type recordingObserver struct{ got []Observation }

func (r *recordingObserver) ObserveHdmi(o Observation) { r.got = append(r.got, o) }

func TestObserverSeesEveryTickAndDisable(t *testing.T) {
	p := newFakeProc(t)
	clock := &fakeClock{t: time.Unix(1000, 0)}
	m := New(DefaultConfig(), p.dir, clock)
	obs := &recordingObserver{}
	m.AddObserver(obs)
	m.AddObserver(nil)

	p.setRes(1920, 1080)
	m.Tick()
	p.setRes(0, 0)
	clock.Sleep(250 * time.Millisecond)
	m.Tick()

	if len(obs.got) != 2 {
		t.Fatalf("got %d observations, want 2", len(obs.got))
	}
	if obs.got[0].Classification != Settling || !obs.got[0].Enabled || obs.got[0].Width != 1920 {
		t.Fatalf("first observation %+v", obs.got[0])
	}
	if obs.got[1].Classification != Absent || !obs.got[1].HadSignal {
		t.Fatalf("second observation %+v", obs.got[1])
	}

	m.SetEnabled(false)
	if len(obs.got) != 3 || obs.got[2].Enabled {
		t.Fatalf("disable must notify once with Enabled=false, got %+v", obs.got)
	}
	m.Tick()
	if len(obs.got) != 3 {
		t.Fatalf("a disabled monitor must not notify, got %d", len(obs.got))
	}
}

// A running OS blanking its display (DPMS) keeps its USB configured: the
// watchdog must not unplug the monitor with HPD pulses.
func TestAbsentWithConfiguredHostDoesNotPulse(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	state := HostConfigured
	h.m.HostState = func() string { return state }
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)

	h.proc.setRes(0, 0)
	if n := h.run(LongAbsent - 5*time.Second); n != 0 {
		t.Fatalf("got %d pulse(s) while the host stayed configured, want 0", n)
	}
}

// A long absence with the host still configured is a stuck link: a few
// pulses, then the watchdog leaves a sleeping display alone.
func TestLongAbsenceWithConfiguredHostPulsesAFewTimes(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	h.m.HostState = func() string { return HostConfigured }
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)

	h.proc.setRes(0, 0)
	if n := h.run(LongAbsent + 2*time.Second); n != 1 {
		t.Fatalf("got %d pulse(s) just after %s absent, want 1", n, LongAbsent)
	}
	if n := h.run(10 * time.Minute); n != LongAbsentPulses-1 {
		t.Fatalf("got %d more pulse(s) over 10 min, want %d", n, LongAbsentPulses-1)
	}
	// the picture returns: the next long absence gets its pulses again
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)
	h.proc.setRes(0, 0)
	if n := h.run(LongAbsent + 2*time.Second); n != 1 {
		t.Fatalf("new episode: got %d pulse(s), want 1", n)
	}
}

// The same absent signal after the host's USB went away (a reboot into
// firmware) is recovered as before.
func TestAbsentAfterHostResetPulses(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	state := HostConfigured
	h.m.HostState = func() string { return state }
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)

	h.proc.setRes(0, 0)
	state = "not attached"
	h.run(time.Second)
	state = HostConfigured // firmware enumerated the KVM's keyboard again
	if n := h.run(10 * time.Second); n == 0 {
		t.Fatal("no pulse after the host reset, want recovery")
	}
}

// Without host information the old behaviour stays.
func TestAbsentWithUnknownHostPulses(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	h.m.HostState = func() string { return "" }
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)
	h.proc.setRes(0, 0)
	if n := h.run(10 * time.Second); n == 0 {
		t.Fatal("no pulse with unknown host state, want recovery")
	}
}

// Garbage timings still pulse with a configured host: that is a bad link.
func TestUnstableWithConfiguredHostStillPulses(t *testing.T) {
	h := newHarness(t, DefaultConfig())
	h.m.HostState = func() string { return HostConfigured }
	h.proc.setRes(1920, 1080)
	h.run(5 * time.Second)
	h.proc.setRes(1920, 27)
	if n := h.run(10 * time.Second); n == 0 {
		t.Fatal("no pulse for garbage timings, want recovery")
	}
}

func TestUDCState(t *testing.T) {
	dir := t.TempDir()
	if got := UDCState(dir); got != "" {
		t.Fatalf("empty dir: %q", got)
	}
	if err := os.MkdirAll(filepath.Join(dir, "8000000.dwc3"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "8000000.dwc3", "state"), []byte("configured\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if got := UDCState(dir); got != HostConfigured {
		t.Fatalf("got %q", got)
	}
}
