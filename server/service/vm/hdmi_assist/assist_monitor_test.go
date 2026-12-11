package hdmiassist

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	hdmirecovery "NanoKVM-Server/service/vm/hdmi_recovery"
)

// monitorRig drives the assist through a real recovery watchdog reading a
// fake /proc/lt6911_info, so the Observation wiring (classification,
// HadSignal, disable notification) is what the assist acts on.
type monitorRig struct {
	t     *testing.T
	dir   string
	clock *fakeClock
	m     *hdmirecovery.Monitor
	a     *Assist
	dev   *fakeDevice
}

func newMonitorRig(t *testing.T) *monitorRig {
	t.Helper()
	dir := t.TempDir()
	r := &monitorRig{t: t, dir: dir, clock: &fakeClock{t: time.Unix(20_000, 0)}}
	r.write(hdmirecovery.HdmiPowerFile, "1")
	r.write(hdmirecovery.CapturePowerFile, "on")
	r.setRes(0, 0)

	lock := &checkLock{}
	r.dev = &fakeDevice{
		edid:    EdidSnapshot{Name: "merged-monitor", Data: []byte{9}, Flag: "", FlagPresent: false},
		loopout: true,
		locked:  lock,
	}
	cfg := DefaultConfig()
	cfg.Enabled = true
	cfg.StatePath = filepath.Join(dir, "state.json")
	r.a = New(cfg, r.dev, lock, r.clock)
	r.m = hdmirecovery.New(hdmirecovery.DefaultConfig(), dir, r.clock)
	r.m.PulseLock = lock
	r.m.AddObserver(r.a)
	return r
}

func (r *monitorRig) write(name, v string) {
	r.t.Helper()
	if err := os.WriteFile(filepath.Join(r.dir, name), []byte(v), 0o644); err != nil {
		r.t.Fatal(err)
	}
}

func (r *monitorRig) setRes(w, h int) {
	r.write(hdmirecovery.WidthFile, strconv.Itoa(w))
	r.write(hdmirecovery.HeightFile, strconv.Itoa(h))
}

// tick advances 250ms (one poll) and samples.
func (r *monitorRig) tick() {
	r.clock.Sleep(250 * time.Millisecond)
	r.m.Tick()
}

// flap is the B550 POST pattern: the picture appears and drops every poll.
func (r *monitorRig) flap(d time.Duration) {
	for end := r.clock.t.Add(d); r.clock.t.Before(end); {
		r.setRes(1920, 1080)
		r.tick()
		r.setRes(0, 0)
		r.tick()
	}
}

func (r *monitorRig) steady(w, h int, d time.Duration) {
	r.setRes(w, h)
	for end := r.clock.t.Add(d); r.clock.t.Before(end); {
		r.tick()
	}
}

func (r *monitorRig) engage() {
	r.t.Helper()
	r.steady(1920, 1080, 4*time.Second) // a picture was seen (OS before reboot)
	r.flap(4 * time.Second)
	if !r.a.Active() || r.dev.loopout || r.dev.edid.Name != DefaultPreset {
		r.t.Fatalf("flapping did not engage: active %t loopout %t edid %q ops %v",
			r.a.Active(), r.dev.loopout, r.dev.edid.Name, r.dev.ops)
	}
}

// Loop-out stays off while the signal keeps flapping and comes back on, after
// the EDID, once flapping ends and the picture has been stable long enough.
func TestMonitorFlappingEndsRestoresLoopout(t *testing.T) {
	r := newMonitorRig(t)
	r.engage()

	r.flap(30 * time.Second)
	if !r.a.Active() || r.dev.loopout || countOps(r.dev.ops, "loopout=on") != 0 {
		t.Fatalf("restored while still flapping: ops %v", r.dev.ops)
	}

	// Stable classification needs stable_s (3s); the assist then needs
	// stable_restore_s (10s) of it.
	r.steady(1920, 1080, 12*time.Second)
	if !r.a.Active() || r.dev.loopout {
		t.Fatalf("restored before stable_restore_s of stable signal: ops %v", r.dev.ops)
	}
	r.steady(1920, 1080, 2*time.Second)
	if r.a.Active() || !r.dev.loopout || r.dev.edid.Name != "merged-monitor" {
		t.Fatalf("not restored after flapping ended: active %t loopout %t edid %q ops %v",
			r.a.Active(), r.dev.loopout, r.dev.edid.Name, r.dev.ops)
	}
	ops := strings.Join(r.dev.ops, ",")
	if !strings.HasSuffix(ops, "edid=merged-monitor,loopout=on") {
		t.Fatalf("restore order wrong (EDID must precede loop-out): %s", ops)
	}
}

// Disabling the watchdog (the assist's only input) restores at once.
func TestMonitorWatchdogDisableRestoresLoopout(t *testing.T) {
	r := newMonitorRig(t)
	r.engage()
	r.m.SetEnabled(false)
	if r.a.Active() || !r.dev.loopout || r.dev.edid.Name != "merged-monitor" {
		t.Fatalf("watchdog disable did not restore: ops %v", r.dev.ops)
	}
}

// Disabling the assist while turning loop-out back on fails keeps the
// restore pending (and says so), and the retry loop finishes it.
func TestDisableWithFailingLoopoutKeepsRetrying(t *testing.T) {
	r := newMonitorRig(t)
	r.engage()
	r.dev.failLoopOn = 1
	r.a.SetEnabled(false)
	st := r.a.Status()
	if !st.Active || !st.RestorePending || r.dev.loopout {
		t.Fatalf("failed loop-out restore not pending: %+v", st)
	}
	if last := st.Log[len(st.Log)-1]; last.OK || !strings.Contains(last.Reason, "loop-out is still OFF") {
		t.Fatalf("failure not logged: %+v", last)
	}
	// The disabled assist must not re-engage, and stable ticks while pending
	// must not bypass the retry backoff.
	r.flap(10 * time.Second)
	if countOps(r.dev.ops, "preset="+DefaultPreset) != 1 {
		t.Fatalf("disabled assist re-engaged: %v", r.dev.ops)
	}
	r.a.RetryPending()
	if r.a.Active() || !r.dev.loopout {
		t.Fatalf("retry did not restore loop-out: %+v", r.a.Status())
	}
	if n := countOps(r.dev.ops, "edid=merged-monitor"); n != 1 {
		t.Fatalf("EDID rewritten %d times on a loop-out-only retry", n)
	}
}
