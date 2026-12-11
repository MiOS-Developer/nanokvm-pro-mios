package hdmiassist

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	hdmirecovery "NanoKVM-Server/service/vm/hdmi_recovery"
)

type fakeClock struct{ t time.Time }

func (c *fakeClock) Now() time.Time        { return c.t }
func (c *fakeClock) Sleep(d time.Duration) { c.t = c.t.Add(d) }

// fakeDevice models the receiver: the current EDID, edid_flag and loop-out.
type fakeDevice struct {
	edid    EdidSnapshot
	loopout bool
	ops     []string

	failWriteEdid int // number of WriteEdid calls to fail
	failLoopOn    int // number of SetLoopout(true) calls to fail
	failPreset    bool
	locked        *checkLock
}

func (d *fakeDevice) assertLocked(op string) {
	if d.locked != nil && !d.locked.held {
		panic(op + " called without the pulse lock")
	}
}

func (d *fakeDevice) ReadEdid() (EdidSnapshot, error) {
	d.assertLocked("ReadEdid")
	return d.edid, nil
}

func (d *fakeDevice) WriteEdid(s EdidSnapshot) error {
	d.assertLocked("WriteEdid")
	d.ops = append(d.ops, "edid="+s.Name)
	if d.failWriteEdid > 0 {
		d.failWriteEdid--
		return errors.New("readback mismatch")
	}
	d.edid = s
	return nil
}

func (d *fakeDevice) ApplyPreset(name string) error {
	d.assertLocked("ApplyPreset")
	d.ops = append(d.ops, "preset="+name)
	if d.failPreset {
		return errors.New("write failed")
	}
	d.edid = EdidSnapshot{Name: name, Data: []byte{1}, Flag: d.edid.Flag, FlagPresent: d.edid.FlagPresent}
	return nil
}

func (d *fakeDevice) ReadLoopout() (bool, error) {
	d.assertLocked("ReadLoopout")
	return d.loopout, nil
}

func (d *fakeDevice) SetLoopout(on bool) error {
	d.assertLocked("SetLoopout")
	d.ops = append(d.ops, "loopout="+onOff(on))
	if on && d.failLoopOn > 0 {
		d.failLoopOn--
		return errors.New("EIO")
	}
	d.loopout = on
	return nil
}

type checkLock struct {
	mu   sync.Mutex
	held bool
}

func (l *checkLock) Lock()   { l.mu.Lock(); l.held = true }
func (l *checkLock) Unlock() { l.held = false; l.mu.Unlock() }

type rig struct {
	t     *testing.T
	a     *Assist
	dev   *fakeDevice
	clock *fakeClock
	state string
}

func newRig(t *testing.T) *rig {
	t.Helper()
	lock := &checkLock{}
	dev := &fakeDevice{
		edid:    EdidSnapshot{Name: "my-monitor.bin", Data: []byte{9, 9}, Flag: "my-monitor.bin", FlagPresent: true},
		loopout: true,
		locked:  lock,
	}
	clock := &fakeClock{t: time.Unix(10_000, 0)}
	state := filepath.Join(t.TempDir(), "state.json")
	cfg := DefaultConfig()
	cfg.Enabled = true
	cfg.StatePath = state
	return &rig{t: t, a: New(cfg, dev, lock, clock), dev: dev, clock: clock, state: state}
}

// feed sends one observation per 250ms for d.
func (r *rig) feed(class hdmirecovery.Classification, d time.Duration) {
	for end := r.clock.t.Add(d); r.clock.t.Before(end); r.clock.t = r.clock.t.Add(250 * time.Millisecond) {
		r.a.ObserveHdmi(hdmirecovery.Observation{
			At: r.clock.t, Enabled: true, Classification: class, HadSignal: true, Width: 1920, Height: 1080,
		})
	}
}

func (r *rig) stateExists() bool {
	_, err := os.Stat(r.state)
	return err == nil
}

func TestEngageOnFlappingAndRestoreAfterStable(t *testing.T) {
	r := newRig(t)

	r.feed(hdmirecovery.Unstable, 2*time.Second)
	if r.a.Active() {
		t.Fatal("engaged before trigger_s")
	}
	r.feed(hdmirecovery.Unstable, 1500*time.Millisecond)
	st := r.a.Status()
	if !st.Active || st.SavedEdid != "my-monitor.bin" || !st.SavedLoopout {
		t.Fatalf("not engaged as expected: %+v", st)
	}
	if r.dev.edid.Name != DefaultPreset || r.dev.loopout {
		t.Fatalf("device not switched: edid %q loopout %t", r.dev.edid.Name, r.dev.loopout)
	}
	if !r.stateExists() {
		t.Fatal("saved state not persisted while active")
	}

	// Stable, then a flap resets the stable stretch.
	r.feed(hdmirecovery.Stable, 8*time.Second)
	r.feed(hdmirecovery.Settling, 500*time.Millisecond)
	r.feed(hdmirecovery.Stable, 9*time.Second)
	if !r.a.Active() {
		t.Fatal("restored before stable_restore_s of uninterrupted stable signal")
	}
	r.feed(hdmirecovery.Stable, 1500*time.Millisecond)
	if r.a.Active() {
		t.Fatal("not restored after stable_restore_s")
	}
	if r.dev.edid.Name != "my-monitor.bin" || !r.dev.edid.FlagPresent || !r.dev.loopout {
		t.Fatalf("not restored: %+v loopout %t", r.dev.edid, r.dev.loopout)
	}
	if r.stateExists() {
		t.Fatal("state file left after a successful restore")
	}
	want := []string{"preset=" + DefaultPreset, "loopout=off", "edid=my-monitor.bin", "loopout=on"}
	if strings.Join(r.dev.ops, ",") != strings.Join(want, ",") {
		t.Fatalf("ops %v, want %v", r.dev.ops, want)
	}
}

func TestAbsentOnlyTriggersAfterSignal(t *testing.T) {
	r := newRig(t)
	for i := 0; i < 40; i++ {
		r.a.ObserveHdmi(hdmirecovery.Observation{At: r.clock.t, Enabled: true, Classification: hdmirecovery.Absent})
		r.clock.Sleep(250 * time.Millisecond)
	}
	if r.a.Active() {
		t.Fatal("engaged on absent without a prior signal")
	}
	r.feed(hdmirecovery.Absent, 3500*time.Millisecond)
	if !r.a.Active() {
		t.Fatal("did not engage on absent-after-signal")
	}
}

func TestStableResetsBadStretch(t *testing.T) {
	r := newRig(t)
	for i := 0; i < 5; i++ {
		r.feed(hdmirecovery.Unstable, 2*time.Second)
		r.feed(hdmirecovery.Stable, 250*time.Millisecond)
	}
	if r.a.Active() {
		t.Fatal("bad stretches separated by stable must not add up")
	}
}

func TestDisabledNeverEngages(t *testing.T) {
	r := newRig(t)
	r.a.SetEnabled(false)
	r.feed(hdmirecovery.Unstable, 10*time.Second)
	if r.a.Active() || len(r.dev.ops) != 0 {
		t.Fatalf("disabled assist acted: %v", r.dev.ops)
	}
}

func TestDisableRestores(t *testing.T) {
	r := newRig(t)
	r.feed(hdmirecovery.Unstable, 4*time.Second)
	r.a.SetEnabled(false)
	if r.a.Active() || !r.dev.loopout || r.dev.edid.Name != "my-monitor.bin" {
		t.Fatalf("disable did not restore: active %t %+v", r.a.Active(), r.dev)
	}
}

func TestWatchdogDisableRestores(t *testing.T) {
	r := newRig(t)
	r.feed(hdmirecovery.Unstable, 4*time.Second)
	r.a.ObserveHdmi(hdmirecovery.Observation{At: r.clock.t, Enabled: false, Classification: hdmirecovery.Unknown})
	if r.a.Active() || !r.dev.loopout {
		t.Fatal("watchdog disable did not restore")
	}
}

func TestShutdownRestores(t *testing.T) {
	r := newRig(t)
	r.a.Start()
	r.feed(hdmirecovery.Unstable, 4*time.Second)
	r.a.Shutdown()
	if r.a.Active() || !r.dev.loopout || r.stateExists() {
		t.Fatalf("shutdown did not restore: %+v", r.dev)
	}
}

func TestShutdownKeepsStateWhenRestoreFails(t *testing.T) {
	r := newRig(t)
	r.feed(hdmirecovery.Unstable, 4*time.Second)
	r.dev.failWriteEdid = 100
	r.a.Shutdown()
	if !r.a.Active() || !r.stateExists() {
		t.Fatal("failed restore must keep the saved state")
	}
	st := r.a.Status()
	last := st.Log[len(st.Log)-1]
	if last.Event != EventRestoreGiveUp || last.OK {
		t.Fatalf("last log entry %+v", last)
	}

	// The next start restores from the state file.
	dev := &fakeDevice{edid: EdidSnapshot{Name: DefaultPreset}, loopout: false}
	cfg := DefaultConfig()
	cfg.StatePath = r.state
	b := New(cfg, dev, nil, r.clock)
	b.Start()
	defer b.Shutdown()
	if b.Active() || dev.edid.Name != "my-monitor.bin" || !dev.loopout {
		t.Fatalf("start did not restore saved state: %+v", dev)
	}
	if r.stateExists() {
		t.Fatal("state file left after restore on start")
	}
}

func TestFailedRestoreIsLoggedAndRetried(t *testing.T) {
	r := newRig(t)
	r.feed(hdmirecovery.Unstable, 4*time.Second)
	r.dev.failLoopOn = 2
	r.feed(hdmirecovery.Stable, 10500*time.Millisecond)

	st := r.a.Status()
	if !st.Active || !st.RestorePending {
		t.Fatalf("restore failure not pending: %+v", st)
	}
	last := st.Log[len(st.Log)-1]
	if last.OK || !strings.Contains(last.Reason, "loop-out is still OFF") {
		t.Fatalf("failure not logged with loop-out warning: %+v", last)
	}

	r.a.RetryPending() // not due yet
	if n := countOps(r.dev.ops, "edid=my-monitor.bin"); n != 1 {
		t.Fatalf("EDID rewritten %d times; a partial restore must only redo what failed", n)
	}
	r.clock.Sleep(time.Second)
	r.a.RetryPending() // fails again, backoff 2s
	if !r.a.Status().RestorePending {
		t.Fatal("second failure should keep pending")
	}
	r.clock.Sleep(time.Second)
	r.a.RetryPending()
	if !r.a.Status().RestorePending {
		t.Fatal("retried before backoff")
	}
	r.clock.Sleep(time.Second)
	r.a.RetryPending()
	if r.a.Active() || !r.dev.loopout {
		t.Fatalf("retry did not restore: %+v", r.a.Status())
	}
}

func TestRearmDelayAfterRestore(t *testing.T) {
	r := newRig(t)
	r.feed(hdmirecovery.Unstable, 4*time.Second)
	r.feed(hdmirecovery.Stable, 11*time.Second)
	if r.a.Active() {
		t.Fatal("not restored")
	}
	// The restore itself makes the host retrain: no re-engage within rearm_s.
	r.feed(hdmirecovery.Unstable, 30*time.Second)
	if r.a.Active() {
		t.Fatal("re-engaged within rearm_s")
	}
	r.feed(hdmirecovery.Unstable, 31*time.Second)
	if !r.a.Active() {
		t.Fatal("did not re-engage after rearm_s")
	}
}

func TestPresetFailureRestoresImmediately(t *testing.T) {
	r := newRig(t)
	r.dev.failPreset = true
	r.feed(hdmirecovery.Unstable, 4*time.Second)
	if r.a.Active() || !r.dev.loopout || r.dev.edid.Name != "my-monitor.bin" {
		t.Fatalf("preset failure left a changed state: %+v", r.dev)
	}
	for _, op := range r.dev.ops {
		if op == "loopout=off" {
			t.Fatal("loop-out turned off although the EDID switch failed")
		}
	}
}

func TestLoopoutOffIsNotTurnedOn(t *testing.T) {
	r := newRig(t)
	r.dev.loopout = false
	r.feed(hdmirecovery.Unstable, 4*time.Second)
	r.feed(hdmirecovery.Stable, 11*time.Second)
	if r.dev.loopout || countOps(r.dev.ops, "loopout=on")+countOps(r.dev.ops, "loopout=off") != 0 {
		t.Fatalf("loop-out touched although it was off: %v", r.dev.ops)
	}
}

func TestUserOverrideWhileActive(t *testing.T) {
	r := newRig(t)
	r.feed(hdmirecovery.Unstable, 4*time.Second)
	r.a.NoteUserLoopout(false)
	r.a.NoteUserEdid(EdidSnapshot{Name: "nanokvm-pro-2560x1440-60", Data: []byte{7}})
	r.feed(hdmirecovery.Stable, 11*time.Second)
	if r.dev.loopout || r.dev.edid.Name != "nanokvm-pro-2560x1440-60" {
		t.Fatalf("restore ignored the user's change: %+v", r.dev)
	}
}

func TestLogIsBounded(t *testing.T) {
	r := newRig(t)
	for i := 0; i < 40; i++ {
		r.a.SetEnabled(false)
		r.a.SetEnabled(true)
	}
	st := r.a.Status()
	if len(st.Log) != LogSize {
		t.Fatalf("log has %d entries, want %d", len(st.Log), LogSize)
	}
	if st.Log[len(st.Log)-1].Event != EventEnable {
		t.Fatalf("log does not end with the newest entry: %+v", st.Log[len(st.Log)-1])
	}
}

func countOps(ops []string, op string) int {
	n := 0
	for _, o := range ops {
		if o == op {
			n++
		}
	}
	return n
}
