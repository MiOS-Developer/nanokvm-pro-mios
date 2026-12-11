package macro

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

// fakeClock advances on Sleep. onSleep (optional) runs before each sleep.
type fakeClock struct {
	mu      sync.Mutex
	t       time.Time
	sleeps  int
	onSleep func(n int)
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *fakeClock) Sleep(ctx context.Context, d time.Duration) error {
	c.mu.Lock()
	c.sleeps++
	n, hook := c.sleeps, c.onSleep
	c.mu.Unlock()
	if hook != nil {
		hook(n)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
	return nil
}

type report struct {
	at   time.Time
	data []byte
}

type fakeKeyboard struct {
	mu      sync.Mutex
	clock   *fakeClock
	reports []report
	failN   int
}

func (k *fakeKeyboard) WriteKeyboardReport(b []byte) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.reports = append(k.reports, report{at: k.clock.Now(), data: append([]byte(nil), b...)})
	if k.failN > 0 {
		k.failN--
		return errors.New("write deadline exceeded")
	}
	return nil
}

func (k *fakeKeyboard) downs(code byte) int {
	k.mu.Lock()
	defer k.mu.Unlock()
	n := 0
	for _, r := range k.reports {
		if r.data[2] == code {
			n++
		}
	}
	return n
}

func (k *fakeKeyboard) last() []byte {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.reports[len(k.reports)-1].data
}

func newTest() (*fakeClock, *fakeKeyboard) {
	c := &fakeClock{t: time.Unix(5000, 0)}
	return c, &fakeKeyboard{clock: c}
}

func TestValidate(t *testing.T) {
	p, err := Request{Key: "del"}.Validate()
	if err != nil {
		t.Fatal(err)
	}
	if p.Code != 0x4C || p.Hold != 8*time.Second || p.Interval != 200*time.Millisecond || p.Reset != ResetNone {
		t.Fatalf("defaults: %+v", p)
	}
	codes := map[string]byte{"f2": 0x3B, "f11": 0x44, "f12": 0x45, "esc": 0x29}
	for k, want := range codes {
		if p, err := (Request{Key: k}).Validate(); err != nil || p.Code != want {
			t.Fatalf("%s: %+v %v", k, p, err)
		}
	}
	bad := []Request{
		{Key: "enter"},
		{Key: "DEL"},
		{Key: "del", HoldS: 31},
		{Key: "del", HoldS: -1},
		{Key: "del", IntervalMs: 99},
		{Key: "del", IntervalMs: 1001},
		{Key: "del", Reset: "cycle"},
	}
	for _, r := range bad {
		if _, err := r.Validate(); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%+v: want ErrInvalid, got %v", r, err)
		}
	}
	if _, err := (Request{Key: "f2", HoldS: 30, IntervalMs: 1000, Reset: "power"}).Validate(); err != nil {
		t.Fatalf("upper bounds rejected: %v", err)
	}
	if _, err := (Request{Key: "f2", HoldS: 1, IntervalMs: 100, Reset: "reset"}).Validate(); err != nil {
		t.Fatalf("lower bounds rejected: %v", err)
	}
}

func TestTapsForHoldAtInterval(t *testing.T) {
	clock, kb := newTest()
	r := NewRunner(kb, nil, clock)

	if _, err := r.Start(Request{Key: "f2", HoldS: 2, IntervalMs: 250}); err != nil {
		t.Fatal(err)
	}
	r.Wait()

	st := r.State()
	if st.Running || st.Result != ResultDone {
		t.Fatalf("state %+v", st)
	}
	if st.Taps != 8 || kb.downs(0x3B) != 8 {
		t.Fatalf("taps %d downs %d, want 8 (2s / 250ms)", st.Taps, kb.downs(0x3B))
	}
	// down / up alternate, each down is released 40ms later, taps 250ms apart.
	kb.mu.Lock()
	reps := kb.reports
	kb.mu.Unlock()
	for i := 0; i < 16; i += 2 {
		if reps[i].data[2] != 0x3B || reps[i+1].data[2] != 0 {
			t.Fatalf("report %d/%d not a down/up pair: %v %v", i, i+1, reps[i].data, reps[i+1].data)
		}
		if d := reps[i+1].at.Sub(reps[i].at); d != 40*time.Millisecond {
			t.Fatalf("press held %s", d)
		}
		if i > 0 {
			if d := reps[i].at.Sub(reps[i-2].at); d != 250*time.Millisecond {
				t.Fatalf("tap interval %s", d)
			}
		}
	}
	if b := kb.last(); b[2] != 0 {
		t.Fatal("final report is not a release")
	}
}

func TestShortIntervalPressIsHalf(t *testing.T) {
	clock, kb := newTest()
	r := NewRunner(kb, nil, clock)
	if _, err := r.Start(Request{Key: "esc", HoldS: 1, IntervalMs: 100}); err != nil {
		t.Fatal(err)
	}
	r.Wait()
	if st := r.State(); st.Taps != 10 {
		t.Fatalf("taps %d, want 10", st.Taps)
	}
}

func TestResetPressedBeforeTapping(t *testing.T) {
	clock, kb := newTest()
	var pressed []string
	button := func(kind string) error {
		pressed = append(pressed, kind)
		if len(kb.reports) != 0 {
			t.Error("keys tapped before the reset button")
		}
		return nil
	}
	r := NewRunner(kb, button, clock)
	if _, err := r.Start(Request{Key: "del", HoldS: 1, Reset: "reset"}); err != nil {
		t.Fatal(err)
	}
	r.Wait()
	if len(pressed) != 1 || pressed[0] != "reset" {
		t.Fatalf("pressed %v", pressed)
	}
	if st := r.State(); st.Result != ResultDone || st.Taps != 5 {
		t.Fatalf("state %+v", st)
	}
}

func TestNoButtonForResetNone(t *testing.T) {
	clock, kb := newTest()
	called := false
	r := NewRunner(kb, func(string) error { called = true; return nil }, clock)
	_, _ = r.Start(Request{Key: "del", HoldS: 1})
	r.Wait()
	if called {
		t.Fatal("button pressed for reset none")
	}
}

func TestButtonFailureFails(t *testing.T) {
	clock, kb := newTest()
	r := NewRunner(kb, func(string) error { return errors.New("gpio busy") }, clock)
	_, _ = r.Start(Request{Key: "del", Reset: "power"})
	r.Wait()
	st := r.State()
	if st.Result != ResultFailed || st.Taps != 0 || st.LastError == "" {
		t.Fatalf("state %+v", st)
	}
	if b := kb.last(); b[2] != 0 {
		t.Fatal("no release after failure")
	}
}

func TestWriteErrorsDoNotStop(t *testing.T) {
	clock, kb := newTest()
	kb.failN = 6
	r := NewRunner(kb, nil, clock)
	_, _ = r.Start(Request{Key: "f12", HoldS: 1})
	r.Wait()
	st := r.State()
	if st.Result != ResultDone || st.Taps != 5 || st.WriteErrors != 6 || st.LastError == "" {
		t.Fatalf("state %+v", st)
	}
}

func TestBusyAndCancel(t *testing.T) {
	clock, kb := newTest()
	started := make(chan struct{})
	release := make(chan struct{})
	clock.onSleep = func(n int) {
		if n == 3 {
			close(started)
			<-release
		}
	}
	r := NewRunner(kb, nil, clock)

	if _, err := r.Start(Request{Key: "del", HoldS: 30}); err != nil {
		t.Fatal(err)
	}
	<-started

	st, err := r.Start(Request{Key: "f2"})
	if !errors.Is(err, ErrBusy) || st.Key != "del" {
		t.Fatalf("second start: %v %+v", err, st)
	}

	go func() {
		// Let Cancel reach cancel() before the blocked sleep resumes.
		time.Sleep(10 * time.Millisecond)
		close(release)
	}()
	st, was := r.Cancel()
	if !was || st.Running || st.Result != ResultCancelled {
		t.Fatalf("cancel: %t %+v", was, st)
	}
	if b := kb.last(); b[2] != 0 {
		t.Fatal("key left down after cancel")
	}
	if _, was := r.Cancel(); was {
		t.Fatal("cancel reported a running macro after it ended")
	}

	// A new macro may start after the previous one ended.
	clock.onSleep = nil
	if _, err := r.Start(Request{Key: "f2", HoldS: 1}); err != nil {
		t.Fatal(err)
	}
	r.Wait()
}

func TestInvalidDoesNotStart(t *testing.T) {
	clock, kb := newTest()
	r := NewRunner(kb, nil, clock)
	if _, err := r.Start(Request{Key: "f13"}); !errors.Is(err, ErrInvalid) {
		t.Fatal(err)
	}
	if r.State().Running || len(kb.reports) != 0 {
		t.Fatal("invalid request ran")
	}
}
