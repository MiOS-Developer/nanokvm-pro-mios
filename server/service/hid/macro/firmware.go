// Package macro runs the firmware (BIOS/UEFI) key macro: optionally press
// the ATX reset or power button, then tap a setup/boot-menu key repeatedly
// for a while so the keypress lands inside the firmware's short polling
// window, even when the screen is not captured yet.
//
// The package is pure Go (no cgo); the HID keyboard and the ATX buttons are
// injected.
package macro

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"

	log "github.com/sirupsen/logrus"
)

// USB HID usage IDs (keyboard page) of the supported keys.
var keyCodes = map[string]byte{
	"esc": 0x29,
	"f2":  0x3B,
	"f11": 0x44,
	"f12": 0x45,
	"del": 0x4C,
}

// Keys returns the supported key names, sorted.
func Keys() []string {
	keys := make([]string, 0, len(keyCodes))
	for k := range keyCodes {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

const (
	ResetNone  = "none"
	ResetPower = "power"
	ResetReset = "reset"

	DefaultHoldS      = 8
	MinHoldS          = 1
	MaxHoldS          = 30
	DefaultIntervalMs = 200
	MinIntervalMs     = 100
	MaxIntervalMs     = 1000

	// maxPress is how long each tap holds the key down.
	maxPress = 40 * time.Millisecond

	// releaseAttempts and releaseRetry bound the final all-zero report. A
	// key-up that the host never reads (USB not polling during a reset, 8ms
	// write deadline) leaves the last key-down as the host's view of the
	// keyboard: the key would stay held in the firmware or the OS. So the
	// release is retried for up to about a second.
	releaseAttempts = 10
	releaseRetry    = 100 * time.Millisecond
)

// Results of a run.
const (
	ResultRunning   = "running"
	ResultDone      = "done"
	ResultCancelled = "cancelled"
	ResultFailed    = "failed"
)

var (
	// ErrBusy is returned by Start while a macro is running.
	ErrBusy = errors.New("a firmware key macro is already running")
	// ErrInvalid wraps request validation errors.
	ErrInvalid = errors.New("invalid firmware macro request")
)

// Request is the API request. Zero numbers and an empty reset take the defaults.
type Request struct {
	Key        string
	HoldS      int
	IntervalMs int
	Reset      string
}

// Plan is a validated request.
type Plan struct {
	Key      string
	Code     byte
	Hold     time.Duration
	Interval time.Duration
	Reset    string
}

// Validate applies the defaults and checks the ranges.
func (r Request) Validate() (Plan, error) {
	code, ok := keyCodes[r.Key]
	if !ok {
		return Plan{}, fmt.Errorf("%w: key %q is not one of %v", ErrInvalid, r.Key, Keys())
	}
	if r.HoldS == 0 {
		r.HoldS = DefaultHoldS
	}
	if r.HoldS < MinHoldS || r.HoldS > MaxHoldS {
		return Plan{}, fmt.Errorf("%w: hold_s %d out of range %d-%d", ErrInvalid, r.HoldS, MinHoldS, MaxHoldS)
	}
	if r.IntervalMs == 0 {
		r.IntervalMs = DefaultIntervalMs
	}
	if r.IntervalMs < MinIntervalMs || r.IntervalMs > MaxIntervalMs {
		return Plan{}, fmt.Errorf("%w: interval_ms %d out of range %d-%d", ErrInvalid, r.IntervalMs, MinIntervalMs, MaxIntervalMs)
	}
	if r.Reset == "" {
		r.Reset = ResetNone
	}
	switch r.Reset {
	case ResetNone, ResetPower, ResetReset:
	default:
		return Plan{}, fmt.Errorf("%w: reset %q is not none, power or reset", ErrInvalid, r.Reset)
	}
	return Plan{
		Key:      r.Key,
		Code:     code,
		Hold:     time.Duration(r.HoldS) * time.Second,
		Interval: time.Duration(r.IntervalMs) * time.Millisecond,
		Reset:    r.Reset,
	}, nil
}

// KeyboardWriter writes one 8-byte boot-protocol keyboard report.
type KeyboardWriter interface {
	WriteKeyboardReport(report []byte) error
}

// KeyboardWriterFunc adapts a function to KeyboardWriter.
type KeyboardWriterFunc func(report []byte) error

func (f KeyboardWriterFunc) WriteKeyboardReport(report []byte) error { return f(report) }

// ButtonPresser presses the ATX power or reset button.
type ButtonPresser func(kind string) error

// Clock is injectable for tests. Sleep returns early with ctx.Err() when ctx
// is cancelled.
type Clock interface {
	Now() time.Time
	Sleep(ctx context.Context, d time.Duration) error
}

type realClock struct{}

func (realClock) Now() time.Time { return time.Now() }

func (realClock) Sleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// State is the macro state.
type State struct {
	Running     bool
	Result      string // "" before the first run
	Key         string
	HoldS       int
	IntervalMs  int
	Reset       string
	StartedAt   time.Time
	EndsAt      time.Time // end of the tapping window, set once tapping starts
	FinishedAt  time.Time
	Taps        int
	WriteErrors int
	LastError   string
}

// Runner runs one macro at a time.
type Runner struct {
	mu     sync.Mutex
	kb     KeyboardWriter
	button ButtonPresser
	clock  Clock

	state  State
	cancel context.CancelFunc
	done   chan struct{}
}

// NewRunner creates a runner. A nil clock uses the wall clock.
func NewRunner(kb KeyboardWriter, button ButtonPresser, clock Clock) *Runner {
	if clock == nil {
		clock = realClock{}
	}
	return &Runner{kb: kb, button: button, clock: clock}
}

// Start validates req and starts the macro in the background.
func (r *Runner) Start(req Request) (State, error) {
	plan, err := req.Validate()
	if err != nil {
		return r.State(), err
	}

	r.mu.Lock()
	defer r.mu.Unlock()

	if r.state.Running {
		return r.state, ErrBusy
	}

	ctx, cancel := context.WithCancel(context.Background())
	r.cancel = cancel
	r.done = make(chan struct{})
	r.state = State{
		Running:    true,
		Result:     ResultRunning,
		Key:        plan.Key,
		HoldS:      int(plan.Hold / time.Second),
		IntervalMs: int(plan.Interval / time.Millisecond),
		Reset:      plan.Reset,
		StartedAt:  r.clock.Now(),
	}

	go r.run(ctx, plan, r.done)

	log.Infof("firmware macro: started key %s for %s every %s, reset %s",
		plan.Key, plan.Hold, plan.Interval, plan.Reset)
	return r.state, nil
}

// Cancel stops a running macro and waits for it to release the key. It
// reports whether a macro was running.
func (r *Runner) Cancel() (State, bool) {
	r.mu.Lock()
	running := r.state.Running
	cancel, done := r.cancel, r.done
	r.mu.Unlock()

	if !running {
		return r.State(), false
	}
	cancel()
	<-done
	return r.State(), true
}

// Wait blocks until the current macro (if any) has finished.
func (r *Runner) Wait() {
	r.mu.Lock()
	done := r.done
	r.mu.Unlock()
	if done != nil {
		<-done
	}
}

// State returns a snapshot.
func (r *Runner) State() State {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.state
}

func (r *Runner) run(ctx context.Context, plan Plan, done chan struct{}) {
	defer close(done)

	result := ResultDone
	var runErr error

	defer func() {
		// Never leave a key held down: retry the release until it is
		// accepted (bounded; not cancellable, so Cancel also waits for it).
		release := make([]byte, 8)
		for i := 0; i < releaseAttempts; i++ {
			if i > 0 {
				_ = r.clock.Sleep(context.Background(), releaseRetry)
			}
			err := r.kb.WriteKeyboardReport(release)
			if err == nil {
				break
			}
			r.noteWriteError(err)
			if i == releaseAttempts-1 {
				log.Errorf("firmware macro: key release not accepted after %d attempts: %s", releaseAttempts, err)
			}
		}

		r.mu.Lock()
		r.state.Running = false
		r.state.Result = result
		r.state.FinishedAt = r.clock.Now()
		if runErr != nil {
			r.state.LastError = runErr.Error()
		}
		st := r.state
		r.mu.Unlock()

		log.Infof("firmware macro: %s after %d tap(s), %d write error(s)", st.Result, st.Taps, st.WriteErrors)
	}()

	if plan.Reset != ResetNone {
		if r.button == nil {
			result, runErr = ResultFailed, errors.New("ATX buttons unavailable")
			return
		}
		if err := r.button(plan.Reset); err != nil {
			result, runErr = ResultFailed, fmt.Errorf("press %s: %w", plan.Reset, err)
			return
		}
		if ctx.Err() != nil {
			result = ResultCancelled
			return
		}
	}

	press := plan.Interval / 2
	if press > maxPress {
		press = maxPress
	}
	down := []byte{0x00, 0x00, plan.Code, 0x00, 0x00, 0x00, 0x00, 0x00}
	up := make([]byte, 8)

	end := r.clock.Now().Add(plan.Hold)
	r.mu.Lock()
	r.state.EndsAt = end
	r.mu.Unlock()

	for r.clock.Now().Before(end) {
		// Write failures are expected while the host resets and its USB
		// stack is not polling; keep tapping.
		if err := r.kb.WriteKeyboardReport(down); err != nil {
			r.noteWriteError(err)
		}
		if err := r.clock.Sleep(ctx, press); err != nil {
			result = ResultCancelled
			return
		}
		if err := r.kb.WriteKeyboardReport(up); err != nil {
			r.noteWriteError(err)
		}

		r.mu.Lock()
		r.state.Taps++
		r.mu.Unlock()

		if err := r.clock.Sleep(ctx, plan.Interval-press); err != nil {
			result = ResultCancelled
			return
		}
	}
}

func (r *Runner) noteWriteError(err error) {
	r.mu.Lock()
	r.state.WriteErrors++
	r.state.LastError = err.Error()
	r.mu.Unlock()
}
