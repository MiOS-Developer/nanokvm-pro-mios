package miosai

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	log "github.com/sirupsen/logrus"
)

// bridgeApp mimics the CUA app with the proxy auth bridge: auth_required
// passes on X-Auth-Token == testToken, or (when honour) on the right
// X-Mios-Proxy-Key. /mios/health is unauthenticated. The app echoes the key
// header back on /echo-key to prove the proxy strips it from responses.
type bridgeApp struct {
	srv    *httptest.Server
	key    func() string
	honour bool

	mu   sync.Mutex
	keys map[string][]string // path -> X-Mios-Proxy-Key values seen
	hits map[string]int      // path -> requests
}

func newBridgeApp(t *testing.T, honour bool, key func() string) *bridgeApp {
	t.Helper()
	a := &bridgeApp{key: key, honour: honour, keys: map[string][]string{}, hits: map[string]int{}}
	up := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		a.keys[r.URL.Path] = append(a.keys[r.URL.Path], r.Header.Values(ProxyKeyHeader)...)
		a.hits[r.URL.Path]++
		a.mu.Unlock()
		if r.URL.Path == "/" && r.Method == http.MethodGet {
			t.Errorf("the proxy must never GET / on the app")
		}
		if r.URL.Path == "/mios/health" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"ok":true,"service":"mios-ai-mode"}`)
			return
		}
		authed := r.Header.Get("X-Auth-Token") == testToken ||
			(a.honour && a.key() != "" && r.Header.Get(ProxyKeyHeader) == a.key())
		if !authed {
			w.WriteHeader(http.StatusForbidden)
			_, _ = io.WriteString(w, `{"status":"error","message":"Unauthorized access."}`)
			return
		}
		switch {
		case strings.HasPrefix(r.URL.Path, "/socket.io/") && websocket.IsWebSocketUpgrade(r):
			conn, err := up.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close()
			_ = conn.WriteMessage(websocket.TextMessage, []byte("hello"))
		case r.URL.Path == "/echo-key":
			w.Header().Set(ProxyKeyHeader, r.Header.Get(ProxyKeyHeader))
			w.WriteHeader(http.StatusNoContent)
		default:
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"status":"ok"}`)
		}
	})
	a.srv = httptest.NewServer(mux)
	t.Cleanup(a.srv.Close)
	return a
}

func (a *bridgeApp) count(path string) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.hits[path]
}

func (a *bridgeApp) seen(path string) []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]string(nil), a.keys[path]...)
}

func newBridgeFront(t *testing.T, upstream, keyPath, sitePath string) *httptest.Server {
	t.Helper()
	gin.SetMode(gin.TestMode)
	theme := NewTheme(sitePath)
	p, err := NewProxy(Options{Enabled: true, Upstream: upstream, DialTimeout: 500 * time.Millisecond,
		ResponseHeaderTimeout: 5 * time.Second, ProbeTimeout: time.Second,
		Key: NewProxyKey(keyPath), Site: theme})
	if err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	Register(r, fakeAuth, p, theme)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

func makeKey(t *testing.T) (string, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "mios", "nanokvm-ai-proxy.key")
	created, err := EnsureProxyKey(path)
	if err != nil || !created {
		t.Fatalf("EnsureProxyKey: created=%v err=%v", created, err)
	}
	key, ok := NewProxyKey(path).Get()
	if !ok {
		t.Fatal("fresh key not usable")
	}
	return path, key
}

// captureLog sends logrus output to a buffer at debug level for the test.
func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	buf := &bytes.Buffer{}
	out, lvl := log.StandardLogger().Out, log.GetLevel()
	log.SetOutput(buf)
	log.SetLevel(log.DebugLevel)
	t.Cleanup(func() { log.SetOutput(out); log.SetLevel(lvl) })
	return buf
}

func TestEnsureProxyKeyCreatesRootOnlyAndNeverRewrites(t *testing.T) {
	path, key := makeKey(t)
	st, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %04o, want 0600", st.Mode().Perm())
	}
	raw, _ := os.ReadFile(path)
	if !regexp.MustCompile(`^[0-9a-f]{64}\n$`).Match(raw) {
		t.Fatalf("key file is not 64 hex + newline (%d bytes)", len(raw))
	}
	if strings.TrimSpace(string(raw)) != key {
		t.Fatal("Get does not return the trimmed file content")
	}
	if created, err := EnsureProxyKey(path); err != nil || created {
		t.Fatalf("second EnsureProxyKey: created=%v err=%v", created, err)
	}
	if again, _ := os.ReadFile(path); !bytes.Equal(again, raw) {
		t.Fatal("existing key was rewritten")
	}
	left, _ := filepath.Glob(filepath.Join(filepath.Dir(path), ".nanokvm-ai-proxy.key.*"))
	if len(left) != 0 {
		t.Fatalf("temporary files left behind: %v", left)
	}
}

func TestProxyKeyFollowsChangesAndRefusesLooseFiles(t *testing.T) {
	logs := captureLog(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "k")
	k := NewProxyKey(path)
	if _, ok := k.Get(); ok {
		t.Fatal("missing file must mean no bridge")
	}
	one := strings.Repeat("a", 64)
	if err := os.WriteFile(path, []byte(one+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, ok := k.Get(); !ok || got != one {
		t.Fatal("key not read")
	}
	two := strings.Repeat("b", 64)
	if err := os.WriteFile(path, []byte(two+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(2 * time.Second)
	_ = os.Chtimes(path, later, later)
	if got, ok := k.Get(); !ok || got != two {
		t.Fatal("changed key not re-read")
	}
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, ok := k.Get(); ok {
		t.Fatal("group/world-readable key must be refused")
	}
	_ = os.Chmod(path, 0o600)
	if err := os.WriteFile(path, []byte("short\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, ok := k.Get(); ok {
		t.Fatal("malformed key must be refused")
	}
	link := filepath.Join(dir, "link")
	_ = os.WriteFile(path, []byte(two+"\n"), 0o600)
	_ = os.Symlink(path, link)
	if _, ok := NewProxyKey(link).Get(); ok {
		t.Fatal("a symlinked key must be refused")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, ok := k.Get(); ok {
		t.Fatal("removed key must disable the bridge")
	}
	for _, secret := range []string{one, two} {
		if strings.Contains(logs.String(), secret) {
			t.Fatal("key content in log")
		}
	}
	if !strings.Contains(logs.String(), "0644") {
		t.Fatalf("loose mode not reported: %s", logs.String())
	}
}

func TestBridgeInjectsKeyAndStripsClientKey(t *testing.T) {
	path, key := makeKey(t)
	app := newBridgeApp(t, true, func() string { return key })
	front := newBridgeFront(t, app.srv.URL, path, "")

	// No app token at all: the proxy key alone authorizes the call.
	hdr := map[string]string{"Cookie": nanoKVMCookie + "=ok", ProxyKeyHeader: "forged-by-client"}
	resp, body := do(t, http.MethodPost, front.URL+"/api/mios/ai/run_task", hdr, `{}`)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("bridged call: %d %s", resp.StatusCode, body)
	}
	if got := app.seen("/run_task"); !reflect.DeepEqual(got, []string{key}) {
		t.Fatalf("upstream saw %d X-Mios-Proxy-Key values, want exactly the server's key", len(got))
	}

	// socket.io polling and the websocket upgrade carry it too.
	resp, _ = do(t, http.MethodGet, front.URL+"/api/mios/ai/socket.io/?EIO=4&transport=polling", hdr, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("polling: %d", resp.StatusCode)
	}
	wsURL := "ws" + strings.TrimPrefix(front.URL, "http") + "/api/mios/ai/socket.io/?EIO=4&transport=websocket"
	wh := http.Header{}
	wh.Set("Cookie", nanoKVMCookie+"=ok")
	wh.Set(ProxyKeyHeader, "forged-by-client")
	conn, wresp, err := websocket.DefaultDialer.Dial(wsURL, wh)
	if err != nil {
		t.Fatalf("websocket through the bridge: %v", err)
	}
	if v := wresp.Header.Get(ProxyKeyHeader); v != "" {
		t.Fatal("key in the upgrade response")
	}
	_, msg, err := conn.ReadMessage()
	_ = conn.Close()
	if err != nil || string(msg) != "hello" {
		t.Fatalf("websocket read %q %v", msg, err)
	}
	for _, v := range app.seen("/socket.io/") {
		if v != key {
			t.Fatal("socket.io request carried a client-supplied key")
		}
	}

	// An app echoing the header never hands it to the browser.
	resp, body = do(t, http.MethodGet, front.URL+"/api/mios/ai/echo-key", hdr, "")
	if resp.StatusCode != http.StatusNoContent || resp.Header.Get(ProxyKeyHeader) != "" ||
		strings.Contains(string(body), key) {
		t.Fatalf("echoed key reached the client: %d", resp.StatusCode)
	}
}

func TestNoKeyFileStripsClientKeyAndBehavesAsBefore(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "absent.key")
	app := newBridgeApp(t, true, func() string { return "forged-by-client" })
	front := newBridgeFront(t, app.srv.URL, missing, "")
	hdr := map[string]string{"Cookie": nanoKVMCookie + "=ok", ProxyKeyHeader: "forged-by-client"}
	resp, _ := do(t, http.MethodGet, front.URL+"/api/mios/ai/get_status", hdr, "")
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("a client-supplied key must never authorize: %d", resp.StatusCode)
	}
	if got := app.seen("/get_status"); len(got) != 0 {
		t.Fatalf("upstream saw a client key: %d values", len(got))
	}
	// Session falls back to the legacy answer.
	resp, body := do(t, http.MethodGet, front.URL+"/api/mios/ai/session", loggedIn, "")
	var got struct{ Data SessionInfo }
	_ = json.Unmarshal(body, &got)
	if resp.StatusCode != http.StatusOK || got.Data.Bridged || got.Data.Reason != ReasonTokenOnlyInPage ||
		got.Data.UI != nil || strings.Contains(string(body), "bridged") {
		t.Fatalf("legacy session: %d %s", resp.StatusCode, body)
	}
	if app.count("/mios/health") != 0 {
		t.Fatal("without a key the session must not probe /mios/health")
	}
}

const bridgeSite = `{
 "title": "MiOS AI Mode (desk)",
 "api_key": "sk-secret",
 "endpoints": ["http://100.1.1.1:8700/v1"],
 "theme": {"bg": "#282262"},
 "ui": {"design": {"radius_px": 28}},
 "terminal": {
  "enabled": true,
  "nodes": [{"host": "mios-b550", "address": "100.118.113.43"}, {"host": "bad host", "address": "1.2.3.4"},
            {"host": "mios-nuc", "address": "-oProxyCommand=x"}, {"host": "mios-w", "address": "mios-w.mesh"}],
  "user": "mios-editor",
  "port": 8100,
  "command": ["/usr/libexec/mios/mios-terminal"],
  "identity": "/etc/mios/nanokvm-term/id_ed25519",
  "known_hosts": "/etc/mios/nanokvm-term/known_hosts",
  "host_key_policy": "accept-new",
  "connect_timeout_s": 5
 }
}`

func TestSessionBridged(t *testing.T) {
	logs := captureLog(t)
	path, key := makeKey(t)
	site := filepath.Join(t.TempDir(), "nanokvm-ai.json")
	if err := os.WriteFile(site, []byte(bridgeSite), 0o644); err != nil {
		t.Fatal(err)
	}
	app := newBridgeApp(t, true, func() string { return key })
	front := newBridgeFront(t, app.srv.URL, path, site)

	resp, body := do(t, http.MethodGet, front.URL+"/api/mios/ai/session", loggedIn, "")
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d cache %q", resp.StatusCode, resp.Header.Get("Cache-Control"))
	}
	want := `{"code":0,"data":{"auth":true,"bridged":true,"token":null,"ui":{"title":"MiOS AI Mode (desk)",` +
		`"terminal":{"transport":"socket","nodes":["mios-b550","mios-w"]}}},"msg":"success"}` + "\n"
	if string(body) != want {
		t.Fatalf("body\n got %s\nwant %s", body, want)
	}
	for _, leak := range []string{key, "sk-secret", "100.118.113.43", "mios-editor", "8100", "id_ed25519",
		"known_hosts", "mios-terminal", "nanokvm-ai-proxy", "100.1.1.1"} {
		if strings.Contains(string(body), leak) {
			t.Fatalf("session leaked %q", leak)
		}
	}
	if app.count("/mios/health") != 1 || len(app.seen("/mios/health")) != 0 {
		t.Fatal("health probe must be one key-less GET /mios/health")
	}
	if got := app.seen("/get_status"); !reflect.DeepEqual(got, []string{key}) {
		t.Fatal("bridge probe must carry exactly the server's key")
	}
	if strings.Contains(logs.String(), key) {
		t.Fatal("key in log")
	}

	// No site config: default title, no terminal.
	front = newBridgeFront(t, app.srv.URL, path, filepath.Join(t.TempDir(), "absent.json"))
	_, body = do(t, http.MethodGet, front.URL+"/api/mios/ai/session", loggedIn, "")
	if !strings.Contains(string(body), `"ui":{"title":"MiOS AI Mode","terminal":null}`) {
		t.Fatalf("no site config: %s", body)
	}
}

func TestSessionBridgeRefusedByOldApp(t *testing.T) {
	path, key := makeKey(t)
	app := newBridgeApp(t, false, func() string { return key })
	front := newBridgeFront(t, app.srv.URL, path, "")
	_, body := do(t, http.MethodGet, front.URL+"/api/mios/ai/session", loggedIn, "")
	var got struct {
		Code int
		Data SessionInfo
	}
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatal(err)
	}
	if got.Code != 0 || !got.Data.Auth || got.Data.Bridged || got.Data.Token != nil ||
		got.Data.Reason != ReasonBridgeRefused || strings.Contains(string(body), key) {
		t.Fatalf("body %s", body)
	}
}

func TestSessionBridgeAppDownAndUpstreamErrorsNeverLogKey(t *testing.T) {
	logs := captureLog(t)
	path, key := makeKey(t)
	ln := httptest.NewServer(http.NotFoundHandler())
	dead := ln.URL
	ln.Close()
	front := newBridgeFront(t, dead, path, "")
	resp, body := do(t, http.MethodGet, front.URL+"/api/mios/ai/session", loggedIn, "")
	if resp.StatusCode != http.StatusServiceUnavailable || strings.Contains(string(body), key) {
		t.Fatalf("down: %d %s", resp.StatusCode, body)
	}
	resp, body = do(t, http.MethodPost, front.URL+"/api/mios/ai/run_task", loggedIn, `{}`)
	if resp.StatusCode != http.StatusServiceUnavailable || strings.Contains(string(body), key) {
		t.Fatalf("proxy down: %d %s", resp.StatusCode, body)
	}
	if !strings.Contains(logs.String(), "mios ai proxy") {
		t.Fatalf("expected the proxy error to be logged at debug: %q", logs.String())
	}
	if strings.Contains(logs.String(), key) {
		t.Fatal("key in log")
	}
}

const publicSite = `{
 "_generated_by": "mios-nanokvm-render",
 "title": "Secret Desk Name",
 "api_key": "sk-secret",
 "endpoints": ["http://100.1.1.1:8700/v1"],
 "terminal": {"identity": "/etc/mios/nanokvm-term/id_ed25519"},
 "portal": [{"host": "h", "url": "http://10.0.0.1/"}],
 "theme": {"bg": "#282262", "fg": "#E7DFD3", "wallpaper": "/usr/share/x.png", "api_key": "#ABCDEF"},
 "ui": {
  "design": {"radius_px": 28, "corner_power": 2.0},
  "glass": {"blur_px": 20, "states": {"focused_pct": 22}},
  "panel_glass": {"tint_color": "#282262", "shadow_color": "#0A0A0A33", "token": "t", "texture_path": "/etc/x"},
  "font": {"family": "GeistMono Nerd Font Mono", "size_px": 12, "url": "http://cdn/x.woff", "src": "https://cdn/x.woff"},
  "motion": {"open": {"ms": 450, "bezier": [0.0, 0.75, 0.15, 1.0], "style": "popin"}},
  "placement": {"x": 1},
  "layout": {"y": 2}
 }
}`

func TestPublicThemeVisualOnlyWithoutLogin(t *testing.T) {
	site := filepath.Join(t.TempDir(), "nanokvm-ai.json")
	if err := os.WriteFile(site, []byte(publicSite), 0o644); err != nil {
		t.Fatal(err)
	}
	front := newFront(t, "http://127.0.0.1:1", true, site)

	// The logged-in theme still requires login and is unchanged.
	if resp, _ := do(t, http.MethodGet, front.URL+"/api/mios/theme", nil, ""); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("/api/mios/theme without login: %d", resp.StatusCode)
	}

	resp, body := do(t, http.MethodGet, front.URL+"/api/mios/theme/public", nil, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("public theme: %d %s", resp.StatusCode, body)
	}
	for _, leak := range []string{"sk-secret", "api_key", "100.1.1.1", "id_ed25519", "Secret Desk Name",
		"mios-nanokvm-render", "source", site, "/usr/share", "/etc/x", "cdn", "10.0.0.1", "placement",
		"layout", "token", "#ABCDEF"} {
		if strings.Contains(string(body), leak) {
			t.Fatalf("public theme leaked %q: %s", leak, body)
		}
	}
	var got struct {
		Code int
		Data map[string]map[string]any
	}
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatal(err)
	}
	keys := func(m map[string]any) []string {
		var out []string
		for k := range m {
			out = append(out, k)
		}
		sort.Strings(out)
		return out
	}
	if len(got.Data) != 2 || got.Data["theme"] == nil || got.Data["ui"] == nil {
		t.Fatalf("data keys: %s", body)
	}
	if k := keys(got.Data["theme"]); !reflect.DeepEqual(k, []string{"bg", "fg"}) {
		t.Fatalf("theme keys %v", k)
	}
	if k := keys(got.Data["ui"]); !reflect.DeepEqual(k, []string{"design", "font", "glass", "motion", "panel_glass"}) {
		t.Fatalf("ui keys %v", k)
	}
	font := got.Data["ui"]["font"].(map[string]any)
	if font["family"] != "GeistMono Nerd Font Mono" || font["size_px"] != 12.0 || len(font) != 2 {
		t.Fatalf("font %v", font)
	}
	pg := got.Data["ui"]["panel_glass"].(map[string]any)
	if pg["shadow_color"] != "#0A0A0A33" || len(pg) != 2 {
		t.Fatalf("panel_glass %v", pg)
	}
	open := got.Data["ui"]["motion"].(map[string]any)["open"].(map[string]any)
	if !reflect.DeepEqual(open["bezier"], []any{0.0, 0.75, 0.15, 1.0}) || open["style"] != "popin" {
		t.Fatalf("motion %v", open)
	}

	// Absent file: 404, no login needed to learn only that.
	front = newFront(t, "http://127.0.0.1:1", true, filepath.Join(t.TempDir(), "absent.json"))
	if resp, _ := do(t, http.MethodGet, front.URL+"/api/mios/theme/public", nil, ""); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("absent: %d", resp.StatusCode)
	}
}

func TestTerminalInfoMirrorsAppValidation(t *testing.T) {
	base := map[string]any{
		"nodes":       []any{map[string]any{"host": "n1", "address": "10.0.0.1"}},
		"user":        "mios-editor",
		"port":        8100,
		"command":     []any{"/usr/libexec/mios/mios-terminal"},
		"identity":    "/etc/k",
		"known_hosts": "/etc/kh",
	}
	with := func(k string, v any) map[string]json.RawMessage {
		term := map[string]any{}
		for kk, vv := range base {
			term[kk] = vv
		}
		if v == nil {
			delete(term, k)
		} else if k != "" {
			term[k] = v
		}
		raw, _ := json.Marshal(term)
		return map[string]json.RawMessage{"terminal": raw}
	}
	if ti := terminalInfo(with("", nil)); ti == nil || !reflect.DeepEqual(ti.Nodes, []string{"n1"}) {
		t.Fatalf("valid block: %+v", ti)
	}
	if ti := terminalInfo(with("enabled", "no")); ti == nil {
		t.Fatal("enabled must only disable on false (the app: `is False`)")
	}
	bad := []struct {
		k string
		v any
	}{
		{"enabled", false}, {"port", nil}, {"port", 0}, {"port", 70000}, {"port", 22.5}, {"port", true},
		{"user", "Root"}, {"command", []any{"relative"}}, {"command", []any{}}, {"identity", nil},
		{"known_hosts", "rel"}, {"host_key_policy", "no"}, {"connect_timeout_s", 0}, {"connect_timeout_s", 61},
		{"nodes", []any{map[string]any{"host": "n1"}}}, {"nodes", "n1"},
	}
	for _, b := range bad {
		if ti := terminalInfo(with(b.k, b.v)); ti != nil {
			t.Errorf("%s=%v accepted: %+v", b.k, b.v, ti)
		}
	}
	if terminalInfo(map[string]json.RawMessage{}) != nil || terminalInfo(map[string]json.RawMessage{"terminal": []byte(`"x"`)}) != nil {
		t.Fatal("absent or non-object terminal must be nil")
	}
	many := make([]any, 20)
	for i := range many {
		many[i] = map[string]any{"host": "n" + string(rune('a'+i)), "address": "10.0.0.1"}
	}
	if ti := terminalInfo(with("nodes", many)); ti == nil || len(ti.Nodes) != termMaxNodes {
		t.Fatalf("nodes not capped at %d", termMaxNodes)
	}
}
