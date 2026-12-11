package macro

import (
	"errors"
	"sync"
	"testing"
	"time"
)

// A refused second Start must not disturb the running macro: no reports of
// its key, the running plan unchanged, and the first macro still finishing
// with its own key. An out-of-range hold_s is refused even while idle.
func TestSecondStartRefusedAndHoldBounded(t *testing.T) {
	clock, kb := newTest()
	started := make(chan struct{})
	release := make(chan struct{})
	clock.onSleep = func(n int) {
		if n == 1 {
			close(started)
			<-release
		}
	}
	r := NewRunner(kb, nil, clock)

	if _, err := r.Start(Request{Key: "del", HoldS: 1, IntervalMs: 250}); err != nil {
		t.Fatal(err)
	}
	<-started

	for _, req := range []Request{{Key: "f2"}, {Key: "f12", HoldS: 30}, {Key: "esc", Reset: "power"}} {
		st, err := r.Start(req)
		if !errors.Is(err, ErrBusy) {
			t.Fatalf("second start %+v: err %v, want ErrBusy", req, err)
		}
		if !st.Running || st.Key != "del" || st.HoldS != 1 || st.IntervalMs != 250 {
			t.Fatalf("refused start changed the running state: %+v", st)
		}
	}
	close(release)
	r.Wait()

	for _, code := range []byte{0x3B, 0x45, 0x29} {
		if n := kb.downs(code); n != 0 {
			t.Fatalf("refused macro tapped key 0x%02x %d time(s)", code, n)
		}
	}
	if st := r.State(); st.Key != "del" || st.Result != ResultDone || st.Taps != 4 {
		t.Fatalf("first macro did not finish as planned: %+v", st)
	}

	// hold_s bounds, refused before anything runs.
	for _, hold := range []int{31, 3600, -1} {
		n := len(kb.reports)
		if _, err := r.Start(Request{Key: "del", HoldS: hold}); !errors.Is(err, ErrInvalid) {
			t.Fatalf("hold_s %d: err %v, want ErrInvalid", hold, err)
		}
		if r.State().Running || len(kb.reports) != n {
			t.Fatalf("hold_s %d: invalid macro ran", hold)
		}
	}

	// The maximum hold stops at 30s: no key-down at or after the window end.
	clock.onSleep = nil
	st, err := r.Start(Request{Key: "f11", HoldS: 30, IntervalMs: 1000})
	if err != nil {
		t.Fatal(err)
	}
	r.Wait()
	end := st.StartedAt.Add(30 * time.Second)
	kb.mu.Lock()
	for _, rep := range kb.reports {
		if rep.data[2] == 0x44 && !rep.at.Before(end) {
			kb.mu.Unlock()
			t.Fatalf("key-down at %s, after the 30s window", rep.at.Sub(st.StartedAt))
		}
	}
	kb.mu.Unlock()
	if got := r.State(); got.Taps != 30 {
		t.Fatalf("taps %d, want 30", got.Taps)
	}
}

// If the last key-up and the final release are not accepted (host USB not
// polling during reset, 8ms write deadline), the last report the host reads
// is a key-down and the key stays held in the firmware or the OS. The
// release must be retried until it is accepted.
func TestFinalReleaseRetriedUntilAccepted(t *testing.T) {
	clock, _ := newTest()
	var mu sync.Mutex
	var accepted [][]byte
	failUps := 3 // the last tap's key-up and the first two release attempts
	var from time.Time
	kb := KeyboardWriterFunc(func(b []byte) error {
		mu.Lock()
		defer mu.Unlock()
		if b[2] == 0 && !from.IsZero() && !clock.Now().Before(from) && failUps > 0 {
			failUps--
			return errors.New("write deadline exceeded")
		}
		accepted = append(accepted, append([]byte(nil), b...))
		return nil
	})
	r := NewRunner(kb, nil, clock)
	// Hold the runner until "from" is set: taps at 0 and 500ms.
	gate := make(chan struct{})
	clock.onSleep = func(n int) {
		if n == 1 {
			<-gate
		}
	}
	st, err := r.Start(Request{Key: "del", HoldS: 1, IntervalMs: 500})
	if err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	from = st.StartedAt.Add(500 * time.Millisecond)
	mu.Unlock()
	close(gate)
	r.Wait()

	mu.Lock()
	defer mu.Unlock()
	if failUps != 0 {
		t.Fatalf("release not retried: %d failing key-up(s) never attempted", failUps)
	}
	if len(accepted) == 0 || accepted[len(accepted)-1][2] != 0 {
		t.Fatalf("last accepted report is a key-down, key left held: %v", accepted)
	}
	if got := r.State(); got.WriteErrors != 3 || got.Result != ResultDone {
		t.Fatalf("state %+v", got)
	}
}
