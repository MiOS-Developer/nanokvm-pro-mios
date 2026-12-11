package miosai

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

const testToken = "app-token-1"

// fakeAuth stands in for middleware.CheckToken: a request is logged in when
// it carries the NanoKVM cookie with value "ok".
func fakeAuth(c *gin.Context) {
	if v, err := c.Cookie(nanoKVMCookie); err != nil || v != "ok" {
		c.AbortWithStatusJSON(http.StatusUnauthorized, "unauthorized")
		return
	}
	c.Next()
}

type seen struct {
	mu   sync.Mutex
	reqs []*http.Request
}

func (s *seen) add(r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reqs = append(s.reqs, r.Clone(r.Context()))
}

func (s *seen) all() []*http.Request {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]*http.Request(nil), s.reqs...)
}

// fakeApp mimics the CUA app's surface: auth_required routes check
// X-Auth-Token when auth is on; /socket.io/ upgrades to a websocket echo.
func fakeApp(t *testing.T, auth bool, rec *seen) *httptest.Server {
	t.Helper()
	up := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		rec.add(r)
		switch {
		case r.URL.Path == "/" && r.Method == http.MethodGet:
			t.Errorf("the proxy itself must never GET / on the app")
			http.Error(w, "no", http.StatusTeapot)
		case strings.HasPrefix(r.URL.Path, "/socket.io/") && websocket.IsWebSocketUpgrade(r):
			if auth && r.Header.Get("X-Auth-Token") != testToken {
				http.Error(w, "denied", http.StatusForbidden)
				return
			}
			conn, err := up.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close()
			for {
				mt, msg, err := conn.ReadMessage()
				if err != nil {
					return
				}
				_ = conn.WriteMessage(mt, append([]byte("echo:"), msg...))
			}
		case r.URL.Path == "/redirect":
			http.Redirect(w, r, "http://"+r.Host+"/get_status?x=1", http.StatusFound)
		case r.URL.Path == "/cookie":
			http.SetCookie(w, &http.Cookie{Name: "mios-browser", Value: "b", Path: "/", HttpOnly: true})
			w.WriteHeader(http.StatusNoContent)
		default:
			if auth && r.Header.Get("X-Auth-Token") != testToken {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusForbidden)
				_, _ = io.WriteString(w, `{"status":"error","message":"Unauthorized access."}`)
				return
			}
			body, _ := io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{"path": r.URL.RequestURI(), "body": string(body)})
		}
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func newFront(t *testing.T, upstream string, enabled bool, themePath string) *httptest.Server {
	t.Helper()
	gin.SetMode(gin.TestMode)
	p, err := NewProxy(Options{Enabled: enabled, Upstream: upstream, DialTimeout: 500 * time.Millisecond,
		ResponseHeaderTimeout: 5 * time.Second, ProbeTimeout: time.Second})
	if err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	Register(r, fakeAuth, p, NewTheme(themePath))
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

func do(t *testing.T, method, url string, hdr map[string]string, body string) (*http.Response, []byte) {
	t.Helper()
	req, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, b
}

var loggedIn = map[string]string{"Cookie": nanoKVMCookie + "=ok; other=1"}

func withToken(h map[string]string) map[string]string {
	out := map[string]string{"X-Auth-Token": testToken}
	for k, v := range h {
		out[k] = v
	}
	return out
}

func TestProxyRequiresNanoKVMLogin(t *testing.T) {
	rec := &seen{}
	app := fakeApp(t, true, rec)
	front := newFront(t, app.URL, true, filepath.Join(t.TempDir(), "none.json"))

	for _, path := range []string{"/api/mios/ai/get_status", "/api/mios/ai/session", "/api/mios/ai/socket.io/?EIO=4&transport=polling", "/api/mios/theme"} {
		resp, _ := do(t, http.MethodGet, front.URL+path, map[string]string{"X-Auth-Token": testToken}, "")
		if resp.StatusCode != http.StatusUnauthorized {
			t.Errorf("%s without NanoKVM login: status %d, want 401", path, resp.StatusCode)
		}
	}
	if n := len(rec.all()); n != 0 {
		t.Fatalf("unauthenticated requests reached the app %d times", n)
	}
}

func TestProxyStripsPrefixKeepsAppTokenDropsNanoKVMCredentials(t *testing.T) {
	rec := &seen{}
	app := fakeApp(t, true, rec)
	front := newFront(t, app.URL, true, "")

	hdr := withToken(loggedIn)
	hdr["Authorization"] = "Bearer nanokvm-jwt"
	resp, body := do(t, http.MethodPost, front.URL+"/api/mios/ai/start_task?a=b%20c", hdr, `{"task":"x"}`)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d body %s", resp.StatusCode, body)
	}
	var got map[string]string
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatal(err)
	}
	if got["path"] != "/start_task?a=b%20c" || got["body"] != `{"task":"x"}` {
		t.Fatalf("upstream saw %v", got)
	}
	r := rec.all()[0]
	if r.Header.Get("X-Auth-Token") != testToken {
		t.Errorf("X-Auth-Token not preserved: %q", r.Header.Get("X-Auth-Token"))
	}
	if r.Header.Get("Authorization") != "" {
		t.Errorf("NanoKVM Authorization leaked to the app")
	}
	if c := r.Header.Get("Cookie"); strings.Contains(c, nanoKVMCookie) || !strings.Contains(c, "other=1") {
		t.Errorf("cookie header upstream = %q; want NanoKVM cookie dropped, others kept", c)
	}

	// Without the app token the app's own 403 comes back unchanged.
	resp, _ = do(t, http.MethodGet, front.URL+"/api/mios/ai/get_status", loggedIn, "")
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("app 403 not passed through: %d", resp.StatusCode)
	}
}

func TestProxySocketIOPolling(t *testing.T) {
	rec := &seen{}
	app := fakeApp(t, true, rec)
	front := newFront(t, app.URL, true, "")
	resp, body := do(t, http.MethodGet, front.URL+"/api/mios/ai/socket.io/?EIO=4&transport=polling&t=x", withToken(loggedIn), "")
	var got map[string]string
	_ = json.Unmarshal(body, &got)
	if resp.StatusCode != http.StatusOK || got["path"] != "/socket.io/?EIO=4&transport=polling&t=x" {
		t.Fatalf("polling: %d %s", resp.StatusCode, body)
	}
	// A long-poll POST (client packets) passes its body through.
	resp, body = do(t, http.MethodPost, front.URL+"/api/mios/ai/socket.io/?EIO=4&transport=polling&sid=s", withToken(loggedIn), "42[\"mios_term_in\",\"ls\"]")
	got = nil
	_ = json.Unmarshal(body, &got)
	if resp.StatusCode != http.StatusOK || got["body"] != `42["mios_term_in","ls"]` {
		t.Fatalf("polling POST: %d %s", resp.StatusCode, body)
	}
}

func TestProxyWebsocketUpgrade(t *testing.T) {
	rec := &seen{}
	app := fakeApp(t, true, rec)
	front := newFront(t, app.URL, true, "")

	wsURL := "ws" + strings.TrimPrefix(front.URL, "http") + "/api/mios/ai/socket.io/?EIO=4&transport=websocket"
	h := http.Header{}
	h.Set("Cookie", nanoKVMCookie+"=ok")
	h.Set("X-Auth-Token", testToken)
	conn, resp, err := websocket.DefaultDialer.Dial(wsURL, h)
	if err != nil {
		status := 0
		if resp != nil {
			status = resp.StatusCode
		}
		t.Fatalf("dial: %v (status %d)", err, status)
	}
	defer conn.Close()
	if err := conn.WriteMessage(websocket.TextMessage, []byte("40")); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	_, msg, err := conn.ReadMessage()
	if err != nil || string(msg) != "echo:40" {
		t.Fatalf("echo: %q %v", msg, err)
	}
	r := rec.all()[0]
	if r.URL.Path != "/socket.io/" || r.Header.Get("X-Auth-Token") != testToken {
		t.Fatalf("upstream upgrade saw path %q token %q", r.URL.Path, r.Header.Get("X-Auth-Token"))
	}

	// Without the NanoKVM login the upgrade never reaches the app.
	h.Del("Cookie")
	before := len(rec.all())
	if _, resp, err := websocket.DefaultDialer.Dial(wsURL, h); err == nil || resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated upgrade: err %v resp %v", err, resp)
	}
	if len(rec.all()) != before {
		t.Fatal("unauthenticated upgrade reached the app")
	}
}

func TestProxyRefusesCrossOriginUpgrade(t *testing.T) {
	rec := &seen{}
	app := fakeApp(t, false, rec)
	front := newFront(t, app.URL, true, "")
	wsURL := "ws" + strings.TrimPrefix(front.URL, "http") + "/api/mios/ai/socket.io/?EIO=4&transport=websocket"
	h := http.Header{}
	h.Set("Cookie", nanoKVMCookie+"=ok")
	h.Set("Origin", "https://evil.example")
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, h)
	if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin upgrade: err %v resp %v", err, resp)
	}
	if len(rec.all()) != 0 {
		t.Fatal("cross-origin upgrade reached the app")
	}
	// Same origin passes.
	h.Set("Origin", front.URL)
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, h)
	if err != nil {
		t.Fatalf("same-origin upgrade refused: %v", err)
	}
	conn.Close()
}

func TestProxyUpstreamDown(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	l.Close() // nothing listens there now

	front := newFront(t, "http://"+addr, true, "")
	for _, path := range []string{"/api/mios/ai/get_status", "/api/mios/ai/session"} {
		resp, body := do(t, http.MethodGet, front.URL+path, loggedIn, "")
		if resp.StatusCode != http.StatusServiceUnavailable {
			t.Fatalf("%s: status %d, want 503", path, resp.StatusCode)
		}
		var got map[string]any
		if err := json.Unmarshal(body, &got); err != nil || got["code"] != float64(-1) || got["msg"] != "ai mode unavailable" {
			t.Fatalf("%s: body %s", path, body)
		}
	}
	// Websocket upgrade to a down app: 503 too, no hang.
	wsURL := "ws" + strings.TrimPrefix(front.URL, "http") + "/api/mios/ai/socket.io/?EIO=4&transport=websocket"
	h := http.Header{}
	h.Set("Cookie", nanoKVMCookie+"=ok")
	if _, resp, err := websocket.DefaultDialer.Dial(wsURL, h); err == nil || resp == nil || resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("upgrade to down app: err %v resp %v", err, resp)
	}
}

func TestProxyDisabled(t *testing.T) {
	rec := &seen{}
	app := fakeApp(t, false, rec)
	front := newFront(t, app.URL, false, "")
	resp, _ := do(t, http.MethodGet, front.URL+"/api/mios/ai/get_status", loggedIn, "")
	if resp.StatusCode != http.StatusNotFound || len(rec.all()) != 0 {
		t.Fatalf("disabled: status %d, upstream hits %d", resp.StatusCode, len(rec.all()))
	}
}

func TestProxyKeepsBrowserOnOrigin(t *testing.T) {
	rec := &seen{}
	app := fakeApp(t, false, rec)
	front := newFront(t, app.URL, true, "")

	resp, _ := do(t, http.MethodGet, front.URL+"/api/mios/ai/redirect", loggedIn, "")
	if loc := resp.Header.Get("Location"); loc != "/api/mios/ai/get_status?x=1" {
		t.Fatalf("Location = %q", loc)
	}
	resp, _ = do(t, http.MethodGet, front.URL+"/api/mios/ai/cookie", loggedIn, "")
	if sc := resp.Header.Get("Set-Cookie"); !strings.Contains(sc, "Path=/api/mios/ai/") {
		t.Fatalf("Set-Cookie = %q, want scoped to the prefix", sc)
	}
}

func TestSessionAuthOff(t *testing.T) {
	rec := &seen{}
	app := fakeApp(t, false, rec)
	front := newFront(t, app.URL, true, "")
	resp, body := do(t, http.MethodGet, front.URL+"/api/mios/ai/session", loggedIn, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d", resp.StatusCode)
	}
	if string(body) != `{"code":0,"data":{"auth":false,"token":null},"msg":"success"}`+"\n" {
		t.Fatalf("body %s", body)
	}
	reqs := rec.all()
	if len(reqs) != 1 || reqs[0].URL.Path != "/get_status" || reqs[0].Header.Get("X-Auth-Token") != "" {
		t.Fatalf("session probe must be one token-less GET /get_status, got %+v", reqs)
	}
}

func TestSessionAuthOn(t *testing.T) {
	rec := &seen{}
	app := fakeApp(t, true, rec)
	front := newFront(t, app.URL, true, "")
	resp, body := do(t, http.MethodGet, front.URL+"/api/mios/ai/session", loggedIn, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d", resp.StatusCode)
	}
	var got struct {
		Code int
		Data SessionInfo
	}
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatal(err)
	}
	if got.Code != 0 || !got.Data.Auth || got.Data.Token != nil || got.Data.Reason != ReasonTokenOnlyInPage {
		t.Fatalf("body %s", body)
	}
	if resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatal("session answer must not be cached")
	}
}

const siteDoc = `{
 "_generated_by": "mios-nanokvm-render",
 "title": "MiOS AI Mode",
 "auth": true,
 "api_key": "sk-secret",
 "endpoints": ["http://100.1.1.1:8700/v1"],
 "vision_fallback": {"api_key": "vf-secret"},
 "terminal": {"identity": "/etc/mios/nanokvm-term/id_ed25519"},
 "theme": {"bg": "#282262", "fg": "#E7DFD3"},
 "ui": {"panel_glass": {"specular_angle": 0, "blur_px": 1.414214}, "design": {"radius_px": 28}}
}`

func TestThemeServesDesignTokensOnly(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nanokvm-ai.json")
	if err := os.WriteFile(path, []byte(siteDoc), 0o644); err != nil {
		t.Fatal(err)
	}
	front := newFront(t, "http://127.0.0.1:1", true, path)

	resp, body := do(t, http.MethodGet, front.URL+"/api/mios/theme", loggedIn, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d %s", resp.StatusCode, body)
	}
	for _, secret := range []string{"sk-secret", "vf-secret", "api_key", "100.1.1.1", "id_ed25519"} {
		if strings.Contains(string(body), secret) {
			t.Fatalf("theme leaked %q: %s", secret, body)
		}
	}
	var got struct {
		Code int
		Data struct {
			Title  string
			Theme  map[string]string
			UI     map[string]map[string]float64 `json:"ui"`
			Source struct{ Path, Mtime string }
		}
	}
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatal(err)
	}
	if got.Code != 0 || got.Data.Title != "MiOS AI Mode" || got.Data.Theme["bg"] != "#282262" ||
		got.Data.UI["panel_glass"]["blur_px"] != 1.414214 || got.Data.Source.Path != path {
		t.Fatalf("body %s", body)
	}
	if resp.Header.Get("Last-Modified") == "" {
		t.Fatal("no Last-Modified")
	}
}

func TestThemeCacheFollowsMtime(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nanokvm-ai.json")
	if err := os.WriteFile(path, []byte(`{"title":"one"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	th := NewTheme(path)
	b1, _, s1, _ := th.load()
	if s1 != http.StatusOK || !strings.Contains(string(b1), `"one"`) {
		t.Fatalf("first load %d %s", s1, b1)
	}

	// Cached: same mtime and size serve the cached bytes even if the
	// content changed underneath (proves the cache is used).
	st, _ := os.Stat(path)
	if err := os.WriteFile(path, []byte(`{"title":"two"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, st.ModTime(), st.ModTime()); err != nil {
		t.Fatal(err)
	}
	if b, _, _, _ := th.load(); !strings.Contains(string(b), `"one"`) {
		t.Fatalf("cache not used: %s", b)
	}

	// A new mtime re-reads.
	later := st.ModTime().Add(2 * time.Second)
	if err := os.Chtimes(path, later, later); err != nil {
		t.Fatal(err)
	}
	if b, _, _, _ := th.load(); !strings.Contains(string(b), `"two"`) {
		t.Fatalf("mtime change not picked up: %s", b)
	}
}

func TestThemeAbsentAndInvalid(t *testing.T) {
	dir := t.TempDir()
	front := newFront(t, "http://127.0.0.1:1", true, filepath.Join(dir, "absent.json"))
	resp, body := do(t, http.MethodGet, front.URL+"/api/mios/theme", loggedIn, "")
	if resp.StatusCode != http.StatusNotFound || !strings.Contains(string(body), `"code":-1`) {
		t.Fatalf("absent: %d %s", resp.StatusCode, body)
	}

	bad := filepath.Join(dir, "bad.json")
	_ = os.WriteFile(bad, []byte("{nope"), 0o644)
	front = newFront(t, "http://127.0.0.1:1", true, bad)
	resp, _ = do(t, http.MethodGet, front.URL+"/api/mios/theme", loggedIn, "")
	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("invalid: %d", resp.StatusCode)
	}
}

func TestNewProxyRejectsBadUpstream(t *testing.T) {
	for _, u := range []string{"", "127.0.0.1:5000", "ftp://x", "http://"} {
		if _, err := NewProxy(Options{Upstream: u}); err == nil {
			t.Errorf("upstream %q accepted", u)
		}
	}
}
