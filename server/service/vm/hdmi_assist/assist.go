// Package hdmiassist is the firmware capture assist.
//
// Some hosts (seen on an MSI B550 board) send no usable picture during
// BIOS/POST: the signal flaps or disappears, although the OS later shows a
// picture fine. Two things make that worse on the NanoKVM Pro: a rich EDID
// (CTA extension, HDMI VSDB, many modes) and, with HDMI loop-out on, the
// splitter merging the downstream monitor's EDID into what the host reads.
//
// While the HDMI recovery watchdog reports a flapping (unstable) signal, or a
// signal lost after one had been seen, the assist saves the current EDID and
// loop-out state, switches to the conservative 1080p60 DVI preset and turns
// loop-out off. Once the signal has been stable for stable_restore_s it puts
// the saved EDID and loop-out back. It also restores when it is disabled,
// when the watchdog is disabled and on server shutdown; a failed restore is
// logged and retried until it succeeds, and the saved state is kept on disk
// so a restart restores it too.
//
// The package is pure Go (no cgo). All hardware access goes through Device.
package hdmiassist

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	log "github.com/sirupsen/logrus"

	hdmirecovery "NanoKVM-Server/service/vm/hdmi_recovery"
)

const (
	// DefaultPreset is the EDID the assist switches to.
	DefaultPreset = "nanokvm-pro-1920x1080-60-dvi"
	// DefaultStatePath keeps the saved state across restarts.
	DefaultStatePath = "/etc/kvm/hdmi_assist_state.json"
	// LogSize bounds the transition log.
	LogSize = 50

	retryInitial = time.Second
	retryMax     = 30 * time.Second

	// shutdownAttempts is how often Shutdown tries a restore before giving up
	// and leaving the state file for the next start.
	shutdownAttempts = 3
)

// EdidSnapshot is a saved EDID selection.
type EdidSnapshot struct {
	// Name is the identified EDID (preset, vendor or custom file name); it
	// is shown to the user and used to restore when Data is empty.
	Name string `json:"name"`
	// Data is the normalized EDID read from the driver; preferred for restore.
	Data []byte `json:"data,omitempty"`
	// Flag is the content of edid_flag (the custom EDID selection marker).
	Flag        string `json:"flag"`
	FlagPresent bool   `json:"flagPresent"`
}

// Device is the hardware. The assist calls every method with Lock held, so
// implementations must not take that lock themselves.
type Device interface {
	ReadEdid() (EdidSnapshot, error)
	// WriteEdid restores a snapshot through the validated write path
	// (including edid_flag).
	WriteEdid(EdidSnapshot) error
	// ApplyPreset writes a built-in preset through the validated write path.
	// It must not change edid_flag.
	ApplyPreset(name string) error
	ReadLoopout() (bool, error)
	// SetLoopout switches loop-out with the passthrough sequence.
	SetLoopout(on bool) error
}

// Clock is injectable for tests.
type Clock interface {
	Now() time.Time
	Sleep(d time.Duration)
}

type realClock struct{}

func (realClock) Now() time.Time        { return time.Now() }
func (realClock) Sleep(d time.Duration) { time.Sleep(d) }

// Config of the assist.
type Config struct {
	Enabled        bool
	StableRestoreS int
	TriggerS       int
	RearmS         int
	Preset         string
	StatePath      string // "" disables persistence
}

// DefaultConfig returns the defaults (disabled).
func DefaultConfig() Config {
	return Config{
		Enabled:        false,
		StableRestoreS: 10,
		TriggerS:       3,
		RearmS:         60,
		Preset:         DefaultPreset,
		StatePath:      DefaultStatePath,
	}
}

// Normalized replaces non-positive values with the defaults.
func (c Config) Normalized() Config {
	d := DefaultConfig()
	if c.StableRestoreS <= 0 {
		c.StableRestoreS = d.StableRestoreS
	}
	if c.TriggerS <= 0 {
		c.TriggerS = d.TriggerS
	}
	if c.RearmS <= 0 {
		c.RearmS = d.RearmS
	}
	if c.Preset == "" {
		c.Preset = d.Preset
	}
	return c
}

// LogEntry is one transition.
type LogEntry struct {
	At     time.Time `json:"-"`
	AtMs   int64     `json:"at"` // unix milliseconds
	Event  string    `json:"event"`
	Reason string    `json:"reason"`
	OK     bool      `json:"ok"`
	Error  string    `json:"error,omitempty"`
}

// Events in the transition log.
const (
	EventEngage        = "engage"
	EventRestore       = "restore"
	EventEnable        = "enable"
	EventDisable       = "disable"
	EventUserOverride  = "user-override"
	EventStateFile     = "state-file"
	EventRestoreGiveUp = "restore-deferred"
)

// Status is a snapshot of the assist.
type Status struct {
	Enabled        bool
	Active         bool
	RestorePending bool
	SavedEdid      string
	SavedLoopout   bool
	EngagedAt      time.Time
	NextRetry      time.Time
	StableRestoreS int
	TriggerS       int
	RearmS         int
	Log            []LogEntry
}

type saved struct {
	Edid         EdidSnapshot `json:"edid"`
	Loopout      bool         `json:"loopout"`
	EngagedAt    time.Time    `json:"engagedAt"`
	EdidRestored bool         `json:"edidRestored"`
}

// Assist is the capture assist. It implements hdmirecovery.Observer.
type Assist struct {
	mu    sync.Mutex
	cfg   Config
	dev   Device
	lock  sync.Locker
	clock Clock

	enabled bool
	active  bool
	saved   *saved

	badSince    time.Time
	stableSince time.Time
	lastRestore time.Time

	restorePending bool
	retryDelay     time.Duration
	nextRetry      time.Time

	log []LogEntry

	running bool
	stop    chan struct{}
	done    chan struct{}
}

type nopLocker struct{}

func (nopLocker) Lock()   {}
func (nopLocker) Unlock() {}

// New creates an assist. lock is the shared LT6911 pulse lock (nil for none);
// a nil clock uses the wall clock.
func New(cfg Config, dev Device, lock sync.Locker, clock Clock) *Assist {
	if lock == nil {
		lock = nopLocker{}
	}
	if clock == nil {
		clock = realClock{}
	}
	cfg = cfg.Normalized()
	return &Assist{cfg: cfg, dev: dev, lock: lock, clock: clock, enabled: cfg.Enabled}
}

// Start restores a state left by a previous run (crash or failed restore)
// and starts the retry loop.
func (a *Assist) Start() {
	a.mu.Lock()
	if a.running {
		a.mu.Unlock()
		return
	}
	a.running = true
	a.stop = make(chan struct{})
	a.done = make(chan struct{})
	stop, done := a.stop, a.done

	if s, err := a.loadStateLocked(); err != nil {
		a.appendLocked(EventStateFile, "read saved state", err)
	} else if s != nil {
		a.saved = s
		a.active = true
		a.restoreLocked(a.clock.Now(), "saved state from a previous run")
	}
	a.mu.Unlock()

	go a.loop(stop, done)
}

func (a *Assist) loop(stop, done chan struct{}) {
	defer close(done)
	ticker := time.NewTicker(retryInitial)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			a.RetryPending()
		}
	}
}

// RetryPending retries a failed restore when it is due.
func (a *Assist) RetryPending() {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.clock.Now()
	if a.restorePending && !now.Before(a.nextRetry) {
		a.restoreLocked(now, "retry")
	}
}

// Shutdown stops the retry loop and restores the saved state. If the restore
// still fails after a few attempts the state file is kept for the next start.
func (a *Assist) Shutdown() {
	a.mu.Lock()
	stop, done := a.stop, a.done
	wasRunning := a.running
	a.running = false
	a.mu.Unlock()

	if wasRunning {
		close(stop)
		<-done
	}

	a.mu.Lock()
	defer a.mu.Unlock()
	for i := 0; i < shutdownAttempts && a.active; i++ {
		if i > 0 {
			a.clock.Sleep(200 * time.Millisecond)
		}
		a.restoreLocked(a.clock.Now(), "server shutdown")
	}
	if a.active {
		a.appendLocked(EventRestoreGiveUp, "server shutdown: restore failed, state kept for next start",
			errors.New("restore failed"))
	}
}

// SetEnabled toggles the assist. Disabling restores the saved state.
func (a *Assist) SetEnabled(enabled bool) {
	a.mu.Lock()
	defer a.mu.Unlock()

	if a.enabled == enabled {
		return
	}
	a.enabled = enabled
	a.badSince = time.Time{}
	a.stableSince = time.Time{}
	if enabled {
		a.appendLocked(EventEnable, "enabled by user", nil)
		return
	}
	a.appendLocked(EventDisable, "disabled by user", nil)
	if a.active {
		a.restoreLocked(a.clock.Now(), "assist disabled")
	}
}

// Status returns a snapshot.
func (a *Assist) Status() Status {
	a.mu.Lock()
	defer a.mu.Unlock()

	st := Status{
		Enabled:        a.enabled,
		Active:         a.active,
		RestorePending: a.restorePending,
		StableRestoreS: a.cfg.StableRestoreS,
		TriggerS:       a.cfg.TriggerS,
		RearmS:         a.cfg.RearmS,
		Log:            append([]LogEntry(nil), a.log...),
	}
	if a.restorePending {
		st.NextRetry = a.nextRetry
	}
	if a.saved != nil {
		st.SavedEdid = a.saved.Edid.Name
		st.SavedLoopout = a.saved.Loopout
		st.EngagedAt = a.saved.EngagedAt
	}
	return st
}

// NoteUserLoopout records a loop-out change made by the user while the assist
// is active, so the restore puts back the user's latest choice.
func (a *Assist) NoteUserLoopout(on bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.saved == nil {
		return
	}
	a.saved.Loopout = on
	a.appendLocked(EventUserOverride, fmt.Sprintf("user set loop-out %s while active", onOff(on)), nil)
	a.saveStateLocked()
}

// NoteUserEdid records an EDID switch made by the user while the assist is
// active, so the restore puts back the user's latest choice.
func (a *Assist) NoteUserEdid(snap EdidSnapshot) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.saved == nil {
		return
	}
	a.saved.Edid = snap
	a.saved.EdidRestored = false
	a.appendLocked(EventUserOverride, fmt.Sprintf("user switched EDID to %q while active", snap.Name), nil)
	a.saveStateLocked()
}

// Active reports whether the assist currently holds the saved state.
func (a *Assist) Active() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.active
}

// ObserveHdmi implements hdmirecovery.Observer.
func (a *Assist) ObserveHdmi(obs hdmirecovery.Observation) {
	a.mu.Lock()
	defer a.mu.Unlock()

	now := obs.At

	if !obs.Enabled {
		a.badSince = time.Time{}
		a.stableSince = time.Time{}
		if a.active && !a.restorePending {
			a.restoreLocked(now, "recovery watchdog disabled")
		}
		return
	}

	if a.active {
		if a.restorePending {
			return // the retry loop owns it
		}
		if obs.Classification != hdmirecovery.Stable {
			a.stableSince = time.Time{}
			return
		}
		if a.stableSince.IsZero() {
			a.stableSince = now
		}
		held := now.Sub(a.stableSince)
		if held >= time.Duration(a.cfg.StableRestoreS)*time.Second {
			a.restoreLocked(now, fmt.Sprintf("signal stable at %dx%d for %s",
				obs.Width, obs.Height, held.Round(time.Second)))
		}
		return
	}

	if !a.enabled {
		return
	}

	bad := obs.Classification == hdmirecovery.Unstable ||
		(obs.Classification == hdmirecovery.Absent && obs.HadSignal)

	switch {
	case bad:
		if a.badSince.IsZero() {
			a.badSince = now
		}
	case obs.Classification == hdmirecovery.Settling:
		// Keep a running bad stretch: a plausible mode between garbage
		// timings is part of the flapping.
		return
	default:
		a.badSince = time.Time{}
		return
	}

	if now.Sub(a.badSince) < time.Duration(a.cfg.TriggerS)*time.Second {
		return
	}
	if !a.lastRestore.IsZero() && now.Sub(a.lastRestore) < time.Duration(a.cfg.RearmS)*time.Second {
		return
	}

	a.engageLocked(now, fmt.Sprintf("signal %s (%dx%d) for %s",
		obs.Classification, obs.Width, obs.Height, now.Sub(a.badSince).Round(time.Millisecond)))
}

func (a *Assist) engageLocked(now time.Time, reason string) {
	a.lock.Lock()
	defer a.lock.Unlock()

	a.badSince = time.Time{}
	a.stableSince = time.Time{}

	snap, err := a.dev.ReadEdid()
	if err != nil {
		a.lastRestore = now // rearm delay before the next attempt
		a.appendAtLocked(now, EventEngage, reason+": cannot save the current EDID, nothing changed", err)
		return
	}
	loopout, err := a.dev.ReadLoopout()
	if err != nil {
		a.lastRestore = now
		a.appendAtLocked(now, EventEngage, reason+": cannot read loop-out, nothing changed", err)
		return
	}

	a.saved = &saved{Edid: snap, Loopout: loopout, EngagedAt: now}
	a.saveStateLocked()

	if err := a.dev.ApplyPreset(a.cfg.Preset); err != nil {
		// The validated write failed: put the saved EDID back right away.
		a.appendAtLocked(now, EventEngage, reason+": switching to "+a.cfg.Preset+" failed", err)
		a.active = true
		a.restoreNoLock(now, "engage failed")
		return
	}

	a.active = true
	if loopout {
		if err := a.dev.SetLoopout(false); err != nil {
			a.appendAtLocked(now, EventEngage, reason+": EDID switched, loop-out off failed", err)
			return
		}
	}
	a.appendAtLocked(now, EventEngage, fmt.Sprintf("%s: saved EDID %q, loop-out %s; now %s, loop-out off",
		reason, snap.Name, onOff(loopout), a.cfg.Preset), nil)
}

func (a *Assist) restoreLocked(now time.Time, reason string) {
	a.lock.Lock()
	defer a.lock.Unlock()
	a.restoreNoLock(now, reason)
}

// restoreNoLock puts back the saved EDID and loop-out. Called with a.mu and
// the pulse lock held.
func (a *Assist) restoreNoLock(now time.Time, reason string) {
	if a.saved == nil {
		a.active = false
		a.restorePending = false
		return
	}

	var errs []error
	if !a.saved.EdidRestored {
		if err := a.dev.WriteEdid(a.saved.Edid); err != nil {
			errs = append(errs, fmt.Errorf("EDID %q: %w", a.saved.Edid.Name, err))
		} else {
			a.saved.EdidRestored = true
		}
	}
	// Loop-out last: the EDID is back before the splitter merges again.
	if a.saved.EdidRestored && a.saved.Loopout {
		if cur, err := a.dev.ReadLoopout(); err != nil || !cur {
			if err := a.dev.SetLoopout(true); err != nil {
				errs = append(errs, fmt.Errorf("loop-out on: %w", err))
			}
		}
	}

	if len(errs) > 0 {
		err := errors.Join(errs...)
		if a.retryDelay == 0 {
			a.retryDelay = retryInitial
		} else {
			a.retryDelay *= 2
			if a.retryDelay > retryMax {
				a.retryDelay = retryMax
			}
		}
		a.restorePending = true
		a.nextRetry = now.Add(a.retryDelay)
		a.saveStateLocked()
		msg := fmt.Sprintf("%s: restore failed, retry in %s", reason, a.retryDelay)
		if a.saved.Loopout {
			msg += "; loop-out is still OFF"
		}
		a.appendAtLocked(now, EventRestore, msg, err)
		log.Errorf("hdmi assist: %s: %s", msg, err)
		return
	}

	a.appendAtLocked(now, EventRestore, fmt.Sprintf("%s: restored EDID %q, loop-out %s",
		reason, a.saved.Edid.Name, onOff(a.saved.Loopout)), nil)
	a.saved = nil
	a.active = false
	a.restorePending = false
	a.retryDelay = 0
	a.nextRetry = time.Time{}
	a.lastRestore = now
	a.stableSince = time.Time{}
	a.badSince = time.Time{}
	a.removeStateLocked()
}

func (a *Assist) appendLocked(event, reason string, err error) {
	a.appendAtLocked(a.clock.Now(), event, reason, err)
}

func (a *Assist) appendAtLocked(at time.Time, event, reason string, err error) {
	e := LogEntry{At: at, AtMs: at.UnixMilli(), Event: event, Reason: reason, OK: err == nil}
	if err != nil {
		e.Error = err.Error()
		log.Warnf("hdmi assist: %s: %s: %s", event, reason, err)
	} else {
		log.Infof("hdmi assist: %s: %s", event, reason)
	}
	a.log = append(a.log, e)
	if len(a.log) > LogSize {
		a.log = append([]LogEntry(nil), a.log[len(a.log)-LogSize:]...)
	}
}

func (a *Assist) saveStateLocked() {
	if a.cfg.StatePath == "" || a.saved == nil {
		return
	}
	data, err := json.Marshal(a.saved)
	if err == nil {
		tmp := a.cfg.StatePath + ".tmp"
		if err = os.MkdirAll(filepath.Dir(a.cfg.StatePath), 0o755); err == nil {
			if err = os.WriteFile(tmp, data, 0o644); err == nil {
				err = os.Rename(tmp, a.cfg.StatePath)
			}
		}
	}
	if err != nil {
		a.appendLocked(EventStateFile, "write saved state "+a.cfg.StatePath, err)
	}
}

func (a *Assist) removeStateLocked() {
	if a.cfg.StatePath == "" {
		return
	}
	if err := os.Remove(a.cfg.StatePath); err != nil && !os.IsNotExist(err) {
		a.appendLocked(EventStateFile, "remove saved state "+a.cfg.StatePath, err)
	}
}

func (a *Assist) loadStateLocked() (*saved, error) {
	if a.cfg.StatePath == "" {
		return nil, nil
	}
	data, err := os.ReadFile(a.cfg.StatePath)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var s saved
	if err := json.Unmarshal(data, &s); err != nil {
		return nil, fmt.Errorf("parse %s: %w", a.cfg.StatePath, err)
	}
	return &s, nil
}

func onOff(on bool) string {
	if on {
		return "on"
	}
	return "off"
}
