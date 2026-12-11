// Package hdmirecovery is the HDMI signal-recovery watchdog.
//
// It polls the LT6911 HDMI receiver's reported input timing and, when the
// signal stays unstable (garbage or flapping timings) or disappears after
// the host had been sending a picture, pulses the receiver's HDMI power
// (an HPD pulse) so the source re-reads the EDID and retrains the link.
// This is the recovery for hosts whose firmware (UEFI/BIOS/GRUB) output is
// not captured until a hot-plug happens.
//
// The package is pure Go (no cgo) so its logic can be built and tested
// without the device's C libraries.
package hdmirecovery

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	log "github.com/sirupsen/logrus"
)

const (
	// DefaultProcDir is where the LT6911 driver exposes its state.
	DefaultProcDir = "/proc/lt6911_info"

	// WidthFile and HeightFile hold the detected input timing (decimal).
	// These are the same files common/screen.go reads.
	WidthFile  = "width"
	HeightFile = "height"
	// HdmiPowerFile power-cycles the HDMI receiver: "0" then "1" is an HPD pulse.
	HdmiPowerFile = "hdmi_power"
	// CapturePowerFile is "on" / "off": capture switched off by the user.
	CapturePowerFile = "power"
	// StatusFile is optional. When present and it reports "disappear", the
	// signal is treated as absent regardless of the width/height files.
	StatusFile = "status"
)

// Plausibility bounds for a real video mode. Anything outside them is a
// garbage timing (e.g. a VTotal of 5, 27, 80 or 289 lines).
const (
	minWidth  = 320
	minHeight = 200
	maxWidth  = 7680
	maxHeight = 4320
)

// Classification of the HDMI input signal.
type Classification string

const (
	// Unknown: the state files are missing/unreadable, or capture is off.
	Unknown Classification = "unknown"
	// Stable: the same plausible resolution for at least stable_s.
	Stable Classification = "stable"
	// Settling: a plausible resolution that has not yet held for stable_s.
	Settling Classification = "settling"
	// Unstable: an implausible timing, or plausible timings flipping
	// within the trigger window.
	Unstable Classification = "unstable"
	// Absent: no signal (0x0).
	Absent Classification = "absent"
)

// Config of the watchdog. Durations are in the units of their names.
type Config struct {
	Enabled             bool
	PollMs              int
	StableS             int
	TriggerS            int
	PulseMs             int
	BackoffInitialS     int
	BackoffMaxS         int
	MaxPulsesPerEpisode int
}

// DefaultConfig returns the safe defaults.
func DefaultConfig() Config {
	return Config{
		Enabled:             true,
		PollMs:              250,
		StableS:             3,
		TriggerS:            4,
		PulseMs:             300,
		BackoffInitialS:     2,
		BackoffMaxS:         30,
		MaxPulsesPerEpisode: 8,
	}
}

// Normalized replaces non-positive values with the defaults.
func (c Config) Normalized() Config {
	d := DefaultConfig()
	if c.PollMs <= 0 {
		c.PollMs = d.PollMs
	}
	if c.StableS <= 0 {
		c.StableS = d.StableS
	}
	if c.TriggerS <= 0 {
		c.TriggerS = d.TriggerS
	}
	if c.PulseMs <= 0 {
		c.PulseMs = d.PulseMs
	}
	if c.BackoffInitialS <= 0 {
		c.BackoffInitialS = d.BackoffInitialS
	}
	if c.BackoffMaxS <= 0 {
		c.BackoffMaxS = d.BackoffMaxS
	}
	if c.BackoffMaxS < c.BackoffInitialS {
		c.BackoffMaxS = c.BackoffInitialS
	}
	if c.MaxPulsesPerEpisode <= 0 {
		c.MaxPulsesPerEpisode = d.MaxPulsesPerEpisode
	}
	return c
}

// Clock is injectable for tests.
type Clock interface {
	Now() time.Time
	Sleep(d time.Duration)
}

type realClock struct{}

func (realClock) Now() time.Time        { return time.Now() }
func (realClock) Sleep(d time.Duration) { time.Sleep(d) }

// Status is a snapshot of the watchdog state.
type Status struct {
	Enabled             bool
	Running             bool
	Classification      Classification
	Width               int
	Height              int
	HadSignal           bool
	EpisodePulses       int
	MaxPulsesPerEpisode int
	TotalPulses         int
	LastPulse           time.Time
	NextPulse           time.Time
}

// Observation is what the monitor reports to its observers after every
// sample. Enabled false is sent once when the watchdog is disabled; no
// further observations follow until it is enabled again.
type Observation struct {
	At             time.Time
	Enabled        bool
	Classification Classification
	HadSignal      bool
	Width          int
	Height         int
}

// Observer is notified after every tick (outside the monitor's lock and after
// any HPD pulse of that tick). Implementations must not call back into the
// monitor's SetEnabled/Stop from ObserveHdmi.
type Observer interface {
	ObserveHdmi(Observation)
}

// sample is one reading of the driver state.
type sample struct {
	ok         bool // width and height were readable
	captureOff bool
	statusGone bool
	width      int
	height     int
	hostState  string // "" when unknown
}

// Monitor is the watchdog. Tick is the unit of work; Start runs it on a ticker.
type Monitor struct {
	mu      sync.Mutex
	cfg     Config
	procDir string
	clock   Clock
	enabled bool

	// PulseLock, when set, is held for the duration of an HPD pulse so that
	// other writers of the LT6911 power files (passthrough, EDID) can be
	// serialized with it.
	PulseLock sync.Locker

	// HostState, when set, reports the USB device controller state toward
	// the host ("configured" while a running OS holds the KVM's USB, see
	// UDCState). It gates pulses for an absent signal: a host whose USB
	// stayed configured through the whole absent stretch is a running OS
	// that blanked or reconfigured its display (DPMS, a compositor mode
	// set), not a host rebooting into firmware, and an HPD pulse there
	// only unplugs its monitor. Nil or "" means unknown: no gate.
	HostState func() string

	// hostLeft is set when, during the current bad stretch, HostState
	// reported anything other than "configured" (the host reset or
	// rebooted). hostGateLogged avoids repeating the skip message.
	hostLeft       bool
	hostGateLogged bool
	absentSince    time.Time // start of the current absent stretch with a configured host

	class     Classification
	width     int
	height    int
	hadSignal bool

	lastW, lastH int
	resSince     time.Time // when the current plausible resolution was first seen
	flapping     bool      // a resolution change happened within the trigger window of the previous one

	badSince      time.Time // start of the current non-stable stretch (zero when none)
	episodePulses int
	totalPulses   int
	lastPulse     time.Time
	nextPulse     time.Time
	capLogged     bool

	observers []Observer

	running bool
	stop    chan struct{}
	done    chan struct{}
}

// AddObserver registers o for every subsequent observation.
func (m *Monitor) AddObserver(o Observer) {
	if o == nil {
		return
	}
	m.mu.Lock()
	m.observers = append(m.observers, o)
	m.mu.Unlock()
}

func (m *Monitor) notify(obs Observation, observers []Observer) {
	for _, o := range observers {
		o.ObserveHdmi(obs)
	}
}

// New creates a monitor reading procDir ("" for DefaultProcDir). A nil clock
// uses the wall clock.
func New(cfg Config, procDir string, clock Clock) *Monitor {
	if procDir == "" {
		procDir = DefaultProcDir
	}
	if clock == nil {
		clock = realClock{}
	}
	return &Monitor{
		cfg:     cfg.Normalized(),
		procDir: procDir,
		clock:   clock,
		enabled: cfg.Enabled,
		class:   Unknown,
	}
}

// Start runs the poll loop in the background if the monitor is enabled and
// not already running.
func (m *Monitor) Start() {
	m.mu.Lock()
	defer m.mu.Unlock()

	if !m.enabled || m.running {
		return
	}

	m.running = true
	m.stop = make(chan struct{})
	m.done = make(chan struct{})
	go m.loop(m.stop, m.done, time.Duration(m.cfg.PollMs)*time.Millisecond)

	log.Infof("hdmi recovery: watchdog started (poll %dms, stable %ds, trigger %ds, pulse %dms, backoff %d..%ds, max %d pulses/episode)",
		m.cfg.PollMs, m.cfg.StableS, m.cfg.TriggerS, m.cfg.PulseMs,
		m.cfg.BackoffInitialS, m.cfg.BackoffMaxS, m.cfg.MaxPulsesPerEpisode)
}

// Stop ends the poll loop and waits for it.
func (m *Monitor) Stop() {
	m.mu.Lock()
	if !m.running {
		m.mu.Unlock()
		return
	}
	stop, done := m.stop, m.done
	m.running = false
	m.mu.Unlock()

	close(stop)
	<-done
	log.Info("hdmi recovery: watchdog stopped")
}

func (m *Monitor) loop(stop, done chan struct{}, poll time.Duration) {
	defer close(done)

	ticker := time.NewTicker(poll)
	defer ticker.Stop()

	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			m.Tick()
		}
	}
}

// SetEnabled toggles the watchdog at runtime. Disabling clears the episode;
// enabling starts the poll loop if needed.
func (m *Monitor) SetEnabled(enabled bool) {
	m.mu.Lock()
	changed := m.enabled != enabled
	m.enabled = enabled
	if !enabled {
		m.resetEpisodeLocked()
		m.class = Unknown
	}
	observers := append([]Observer(nil), m.observers...)
	at := m.clock.Now()
	m.mu.Unlock()

	if !enabled {
		m.notify(Observation{At: at, Enabled: false, Classification: Unknown}, observers)
	}

	if changed {
		log.Infof("hdmi recovery: enabled set to %t", enabled)
	}
	if enabled {
		m.Start()
	} else {
		m.Stop()
	}
}

// Status returns a snapshot.
func (m *Monitor) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()

	return Status{
		Enabled:             m.enabled,
		Running:             m.running,
		Classification:      m.class,
		Width:               m.width,
		Height:              m.height,
		HadSignal:           m.hadSignal,
		EpisodePulses:       m.episodePulses,
		MaxPulsesPerEpisode: m.cfg.MaxPulsesPerEpisode,
		TotalPulses:         m.totalPulses,
		LastPulse:           m.lastPulse,
		NextPulse:           m.nextPulse,
	}
}

// Tick takes one sample, classifies it and pulses HPD if recovery is due.
func (m *Monitor) Tick() {
	s := m.readSample()
	if m.HostState != nil {
		s.hostState = strings.TrimSpace(m.HostState())
	}
	now := m.clock.Now()

	m.mu.Lock()
	if !m.enabled {
		m.mu.Unlock()
		return
	}
	m.class = m.classifyLocked(s, now)
	if s.hostState != "" && s.hostState != HostConfigured {
		m.hostLeft = true
	}
	pulse := m.evaluateLocked(now, s.hostState)
	obs := Observation{
		At:             now,
		Enabled:        true,
		Classification: m.class,
		HadSignal:      m.hadSignal,
		Width:          m.width,
		Height:         m.height,
	}
	observers := append([]Observer(nil), m.observers...)
	m.mu.Unlock()

	if pulse {
		m.pulse()
	}

	m.notify(obs, observers)
}

func (m *Monitor) classifyLocked(s sample, now time.Time) Classification {
	if !s.ok || s.captureOff {
		return Unknown
	}

	m.width, m.height = s.width, s.height

	if s.statusGone || (s.width == 0 && s.height == 0) {
		m.lastW, m.lastH = 0, 0
		m.resSince = time.Time{}
		return Absent
	}

	m.hadSignal = true

	if !plausible(s.width, s.height) {
		m.lastW, m.lastH = s.width, s.height
		m.resSince = time.Time{}
		return Unstable
	}

	if s.width != m.lastW || s.height != m.lastH || m.resSince.IsZero() {
		trigger := time.Duration(m.cfg.TriggerS) * time.Second
		if !m.resSince.IsZero() && now.Sub(m.resSince) < trigger {
			m.flapping = true
		}
		m.lastW, m.lastH = s.width, s.height
		m.resSince = now
	}

	if now.Sub(m.resSince) >= time.Duration(m.cfg.StableS)*time.Second {
		m.flapping = false
		return Stable
	}
	if m.flapping {
		return Unstable
	}
	return Settling
}

// evaluateLocked decides whether to pulse now and updates the episode state.
func (m *Monitor) evaluateLocked(now time.Time, hostState string) bool {
	switch m.class {
	case Stable:
		if m.episodePulses > 0 || !m.badSince.IsZero() {
			log.Infof("hdmi recovery: signal stable at %dx%d, episode reset (%d pulse(s))",
				m.width, m.height, m.episodePulses)
		}
		m.resetEpisodeLocked()
		return false
	case Unknown:
		// Cannot judge the signal: never act on it.
		m.badSince = time.Time{}
		return false
	case Absent:
		if !m.hadSignal {
			// Nothing has been seen since start: the host is probably off.
			m.badSince = time.Time{}
			return false
		}
		if hostState == HostConfigured && !m.hostLeft {
			// The host's USB never left "configured": a running OS turned
			// its output off or is re-setting the mode. Leave it alone,
			// unless the absence lasts LongAbsent (a stuck link).
			if m.absentSince.IsZero() {
				m.absentSince = now
			}
			long := now.Sub(m.absentSince) >= LongAbsent && m.episodePulses < LongAbsentPulses
			if !long {
				if !m.hostGateLogged {
					m.hostGateLogged = true
					log.Infof("hdmi recovery: signal absent but the host's USB stays configured (running OS blanked its output); not pulsing")
				}
				return false
			}
			if m.badSince.IsZero() || m.badSince.After(m.absentSince) {
				m.badSince = m.absentSince
			}
		}
	case Settling:
		// A plausible mode that is holding (e.g. the new mode after a normal
		// mode switch, or the picture coming back after a pulse): it becomes
		// stable within stable_s unless it changes again, which classifies as
		// unstable. Never pulse it, but keep any running bad stretch so that
		// absent/garbage ticks around it still count toward trigger_s.
		return false
	}

	if m.badSince.IsZero() {
		m.badSince = now
		log.Infof("hdmi recovery: signal %s (%dx%d), watching", m.class, m.width, m.height)
	}

	if now.Sub(m.badSince) < time.Duration(m.cfg.TriggerS)*time.Second {
		return false
	}

	if m.episodePulses >= m.cfg.MaxPulsesPerEpisode {
		if !m.capLogged {
			m.capLogged = true
			log.Warnf("hdmi recovery: %d pulse(s) this episode, cap reached; waiting for a stable signal",
				m.episodePulses)
		}
		return false
	}

	if !m.nextPulse.IsZero() && now.Before(m.nextPulse) {
		return false
	}

	m.episodePulses++
	m.totalPulses++
	m.lastPulse = now
	m.nextPulse = now.Add(m.backoffLocked(m.episodePulses))

	log.Warnf("hdmi recovery: signal %s (%dx%d) for %s, HPD pulse %d/%d, next no earlier than %s",
		m.class, m.width, m.height, now.Sub(m.badSince).Round(time.Millisecond),
		m.episodePulses, m.cfg.MaxPulsesPerEpisode, m.nextPulse.Sub(now))

	return true
}

// backoffLocked is the wait after the n-th pulse (n >= 1):
// backoff_initial_s * 2^(n-1), capped at backoff_max_s.
func (m *Monitor) backoffLocked(n int) time.Duration {
	initial := time.Duration(m.cfg.BackoffInitialS) * time.Second
	max := time.Duration(m.cfg.BackoffMaxS) * time.Second

	d := initial
	for i := 1; i < n && d < max; i++ {
		d *= 2
	}
	if d > max {
		d = max
	}
	return d
}

func (m *Monitor) resetEpisodeLocked() {
	m.badSince = time.Time{}
	m.episodePulses = 0
	m.nextPulse = time.Time{}
	m.capLogged = false
	m.flapping = false
	m.hostLeft = false
	m.hostGateLogged = false
	m.absentSince = time.Time{}
}

// pulse power-cycles the HDMI receiver: hdmi_power 0 -> pulse_ms -> 1.
// The loop-out power is left untouched, so passthrough keeps the order the
// passthrough helpers establish (loop-out is only changed while hdmi_power
// is 0, and hdmi_power comes back to 1 last).
func (m *Monitor) pulse() {
	if m.PulseLock != nil {
		m.PulseLock.Lock()
		defer m.PulseLock.Unlock()
	}

	path := filepath.Join(m.procDir, HdmiPowerFile)

	if err := os.WriteFile(path, []byte("0"), 0644); err != nil {
		log.Errorf("hdmi recovery: HPD pulse failed writing 0 to %s: %s", path, err)
		return
	}

	m.clock.Sleep(time.Duration(m.cfg.PulseMs) * time.Millisecond)

	if err := os.WriteFile(path, []byte("1"), 0644); err != nil {
		log.Errorf("hdmi recovery: writing 1 to %s failed: %s; retrying", path, err)
		m.clock.Sleep(10 * time.Millisecond)
		if err = os.WriteFile(path, []byte("1"), 0644); err != nil {
			log.Errorf("hdmi recovery: HDMI receiver left powered off, writing 1 to %s failed: %s", path, err)
			return
		}
	}

	log.Infof("hdmi recovery: HPD pulse done (%dms)", m.cfg.PulseMs)
}

func (m *Monitor) readSample() sample {
	var s sample

	w, wok := readInt(filepath.Join(m.procDir, WidthFile))
	h, hok := readInt(filepath.Join(m.procDir, HeightFile))
	s.ok = wok && hok
	s.width, s.height = w, h

	if power, err := os.ReadFile(filepath.Join(m.procDir, CapturePowerFile)); err == nil {
		s.captureOff = strings.TrimSpace(string(power)) == "off"
	}

	if status, err := os.ReadFile(filepath.Join(m.procDir, StatusFile)); err == nil {
		s.statusGone = strings.Contains(strings.ToLower(string(status)), "disappear")
	}

	return s
}

// A running host (USB configured) whose signal stays absent this long is not
// blanking for a moment: the link is stuck (seen on b550: 6.5 min dark with
// its output enabled and DPMS on). It gets LongAbsentPulses pulses per
// episode, so a host that really sleeps its display sees at most that many
// re-plugs before the watchdog leaves it alone until the picture returns.
const (
	LongAbsent       = 60 * time.Second
	LongAbsentPulses = 2
)

// HostConfigured is the UDC state of a host that has enumerated the KVM.
const HostConfigured = "configured"

// DefaultUDCDir lists the USB device controllers.
const DefaultUDCDir = "/sys/class/udc"

// UDCState returns the state of the first USB device controller under dir
// ("configured", "suspended", "not attached", ...), or "" when unknown.
func UDCState(dir string) string {
	if dir == "" {
		dir = DefaultUDCDir
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) == 0 {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(dir, entries[0].Name(), "state"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func readInt(path string) (int, bool) {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}

	v, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil || v < 0 {
		return 0, false
	}

	return v, true
}

func plausible(width, height int) bool {
	return width >= minWidth && height >= minHeight && width <= maxWidth && height <= maxHeight
}
