package miosai

// Independent verification tests (negative and boundary cases) for the AI Mode
// bridge: no request reaches the app without the NanoKVM login, a dead or hung
// app answers 503 JSON instead of hanging, the target host can never be
// changed by the request, streaming bodies are not buffered, and the theme
// endpoint only ever reads the configured file.

import (
	"bufio"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestVerifyUnauthenticatedWritesNeverReachApp(t *testing.T) {
	rec := &seen{}
	app := fakeApp(t, true, rec)
	front := newFront(t, app.URL, true, "")

	cases := []struct{ method, path string }{
		{http.MethodPost, "/api/mios/ai/start_task"},
		{http.MethodPost, "/api/mios/ai/reset_task"},
		{http.MethodPost, "/api/mios/ai/mios/ask_stream"},
		{http.MethodPost, "/api/mios/ai/socket.io/?EIO=4&transport=polling&sid=s"},
		{http.MethodPut, "/api/mios/ai/settings"},
		{http.MethodDelete, "/api/mios/ai/anything"},
		{http.MethodGet, "/api/mios/ai/mios/frame"},
	}
	// The app token alone, a wrong NanoKVM cookie, and a Bearer that the
	// stand-in middleware does not accept: none of them is a NanoKVM login.
	for _, hdr := range []map[string]string{
		{"X-Auth-Token": testToken},
		{"X-Auth-Token": testToken, "Cookie": nanoKVMCookie + "=forged"},
		{"Authorization": "Bearer x"},
	} {
		for _, tc := range cases {
			resp, _ := do(t, tc.method, front.URL+tc.path, hdr, `{"task":"rm -rf"}`)
			if resp.StatusCode != http.StatusUnauthorized {
				t.Errorf("%s %s %v: status %d, want 401", tc.method, tc.path, hdr, resp.StatusCode)
			}
		}
	}
	if n := len(rec.all()); n != 0 {
		t.Fatalf("unauthenticated requests reached the app %d times", n)
	}
}

func TestVerifyCrossOriginWritesRefused(t *testing.T) {
	rec := &seen{}
	app := fakeApp(t, false, rec)
	front := newFront(t, app.URL, true, "")
	for _, origin := range []string{"https://evil.example", "null", "http://" + strings.TrimPrefix(front.URL, "http://") + ".evil.example"} {
		hdr := map[string]string{"Cookie": nanoKVMCookie + "=ok", "Origin": origin}
		resp, body := do(t, http.MethodPost, front.URL+"/api/mios/ai/start_task", hdr, `{"task":"x"}`)
		if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(body), `"code":-1`) {
			t.Errorf("Origin %q: status %d body %s, want 403 JSON", origin, resp.StatusCode, body)
		}
	}
	if n := len(rec.all()); n != 0 {
		t.Fatalf("cross-origin requests reached the app %d times", n)
	}
	// Same origin is allowed.
	resp, _ := do(t, http.MethodPost, front.URL+"/api/mios/ai/start_task",
		map[string]string{"Cookie": nanoKVMCookie + "=ok", "Origin": front.URL}, `{}`)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("same-origin POST: %d", resp.StatusCode)
	}
}

// The request path, a spoofed Host header and an absolute-looking path can
// never move the proxy off the configured upstream.
func TestVerifyTargetHostCannotBeChanged(t *testing.T) {
	rec := &seen{}
	// A bare handler (no ServeMux path cleaning) records every request.
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec.add(r)
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(app.Close)
	front := newFront(t, app.URL, true, "")

	paths := []string{
		"/api/mios/ai//evil.example/x",
		"/api/mios/ai/http://evil.example/x",
		"/api/mios/ai/%2F%2Fevil.example/x",
		"/api/mios/ai/..%2F..%2Fapi%2Fvm%2Finfo",
	}
	for _, p := range paths {
		hdr := map[string]string{"Cookie": nanoKVMCookie + "=ok"}
		resp, body := do(t, http.MethodGet, front.URL+p, hdr, "")
		if resp.StatusCode != http.StatusOK {
			t.Errorf("%s: status %d body %s (want the fake app's 200)", p, resp.StatusCode, body)
		}
	}
	upHost := strings.TrimPrefix(app.URL, "http://")
	got := rec.all()
	if len(got) != len(paths) {
		t.Fatalf("app saw %d requests, want %d", len(got), len(paths))
	}
	for _, r := range got {
		if r.Host != upHost {
			t.Errorf("upstream request Host = %q, want %q (path %q)", r.Host, upHost, r.URL.Path)
		}
	}

	// A spoofed Host header on the incoming request does not retarget either.
	req, _ := http.NewRequest(http.MethodGet, front.URL+"/api/mios/ai/get_status", nil)
	req.Host = "evil.example"
	req.Header.Set("Cookie", nanoKVMCookie+"=ok")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("spoofed Host: %d", resp.StatusCode)
	}
	if last := rec.all()[len(rec.all())-1]; last.Host != upHost {
		t.Fatalf("spoofed Host leaked upstream: %q", last.Host)
	}
}

// An app that accepts the connection but never answers yields 503 JSON once
// ResponseHeaderTimeout passes, instead of holding the browser forever.
func TestVerifyHungAppAnswers503(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			t.Cleanup(func() { c.Close() }) // read nothing, answer nothing
		}
	}()

	gin.SetMode(gin.TestMode)
	p, err := NewProxy(Options{Enabled: true, Upstream: "http://" + l.Addr().String(),
		DialTimeout: 300 * time.Millisecond, ResponseHeaderTimeout: 300 * time.Millisecond, ProbeTimeout: 300 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	Register(r, fakeAuth, p, NewTheme(""))
	front := httptest.NewServer(r)
	t.Cleanup(front.Close)

	for _, path := range []string{"/api/mios/ai/get_status", "/api/mios/ai/session"} {
		start := time.Now()
		resp, body := do(t, http.MethodGet, front.URL+path, loggedIn, "")
		if resp.StatusCode != http.StatusServiceUnavailable {
			t.Fatalf("%s: status %d, want 503", path, resp.StatusCode)
		}
		var got map[string]any
		if err := json.Unmarshal(body, &got); err != nil || got["msg"] != "ai mode unavailable" {
			t.Fatalf("%s: body %s", path, body)
		}
		if d := time.Since(start); d > 3*time.Second {
			t.Fatalf("%s: took %v", path, d)
		}
	}
}

// The app's NDJSON stream (/mios/ask_stream) and socket.io long-polls must
// reach the browser as they are written, not when the response ends.
func TestVerifyStreamingIsNotBuffered(t *testing.T) {
	release := make(chan struct{})
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		_, _ = w.Write([]byte(`{"t":"delta","text":"first"}` + "\n"))
		w.(http.Flusher).Flush()
		select {
		case <-release:
		case <-time.After(5 * time.Second):
		}
		_, _ = w.Write([]byte(`{"t":"done"}` + "\n"))
	}))
	t.Cleanup(app.Close)
	t.Cleanup(func() {
		select {
		case <-release:
		default:
			close(release)
		}
	})
	front := newFront(t, app.URL, true, "")

	req, _ := http.NewRequest(http.MethodPost, front.URL+"/api/mios/ai/mios/ask_stream", strings.NewReader(`{}`))
	req.Header.Set("Cookie", nanoKVMCookie+"=ok")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	line := make(chan string, 1)
	go func() {
		s, _ := bufio.NewReader(resp.Body).ReadString('\n')
		line <- s
	}()
	select {
	case s := <-line:
		if !strings.Contains(s, "first") {
			t.Fatalf("first line = %q", s)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("first NDJSON line held back by the proxy (buffered)")
	}
	close(release)
}

// The theme file is fixed by configuration: nothing in the request can make
// the handler read another file.
func TestVerifyThemePathTraversalImpossible(t *testing.T) {
	dir := t.TempDir()
	themePath := filepath.Join(dir, "nanokvm-ai.json")
	if err := os.WriteFile(themePath, []byte(`{"title":"configured"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(dir, "secret.json")
	if err := os.WriteFile(secret, []byte(`{"title":"SECRET-FILE","api_key":"sk"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	front := newFront(t, "http://127.0.0.1:1", true, themePath)

	probes := []string{
		"/api/mios/theme?path=" + secret,
		"/api/mios/theme?file=../secret.json",
		"/api/mios/theme/../theme?path=" + secret,
		"/api/mios/theme/..%2Fsecret.json",
		"/api/mios/theme/%2e%2e/secret.json",
		"/api/mios/theme/secret.json",
	}
	for _, p := range probes {
		resp, body := do(t, http.MethodGet, front.URL+p, loggedIn, "")
		if strings.Contains(string(body), "SECRET-FILE") || strings.Contains(string(body), `"sk"`) {
			t.Fatalf("%s served another file: %s", p, body)
		}
		if resp.StatusCode == http.StatusOK && !strings.Contains(string(body), `"configured"`) {
			t.Fatalf("%s: 200 without the configured theme: %s", p, body)
		}
	}
}
