package miosai

// Independent verification of the proxy auth bridge (negative cases): a
// client can never put its own X-Mios-Proxy-Key in front of the app under any
// spelling, the server's key never leaves the device in a response or a log
// line, and the public theme carries visual tokens only.

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// headerApp records every request header the app receives, by the spelling
// a WSGI server would fold it into (upper case, '-' and '_' alike), so any
// smuggled variant of the key header is visible. It can also echo the key
// back under several spellings.
type headerApp struct {
	srv *httptest.Server
	mu  sync.Mutex
	got map[string][]string // path -> values of every *MIOS*PROXY*KEY* header
}

func wsgiName(k string) string { return strings.ToUpper(strings.ReplaceAll(k, "-", "_")) }

func newHeaderApp(t *testing.T) *headerApp {
	t.Helper()
	a := &headerApp{got: map[string][]string{}}
	a.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			t.Errorf("the proxy must never GET / on the app")
		}
		a.mu.Lock()
		if _, ok := a.got[r.URL.Path]; !ok {
			a.got[r.URL.Path] = []string{}
		}
		for k, vs := range r.Header {
			if wsgiName(k) == "X_MIOS_PROXY_KEY" {
				for _, v := range vs {
					a.got[r.URL.Path] = append(a.got[r.URL.Path], k+"="+v)
				}
			}
		}
		a.mu.Unlock()
		if r.URL.Path == "/mios/health" {
			_, _ = io.WriteString(w, `{"ok":true}`)
			return
		}
		if r.URL.Path == "/echo" {
			v := r.Header.Get(ProxyKeyHeader)
			w.Header()["X_Mios_Proxy_Key"] = []string{v}
			w.Header()["x-mios-proxy-key"] = []string{v}
			w.Header().Set(ProxyKeyHeader, v)
		}
		_, _ = io.WriteString(w, `{"status":"ok"}`)
	}))
	t.Cleanup(a.srv.Close)
	return a
}

func (a *headerApp) values(path string) ([]string, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	v, ok := a.got[path]
	return append([]string(nil), v...), ok
}

// rawDo sends header names exactly as given (no canonicalisation by the client).
func rawDo(t *testing.T, method, url string, hdr map[string][]string) (*http.Response, []byte) {
	t.Helper()
	req, err := http.NewRequest(method, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range hdr {
		req.Header[k] = v
	}
	resp, err := http.DefaultTransport.RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, b
}

func spoofHeaders() map[string][]string {
	return map[string][]string{
		"Cookie":           {nanoKVMCookie + "=ok"},
		"X-Mios-Proxy-Key": {"forged-1", "forged-2"},
		"x-mios-proxy-key": {"forged-lower"},
		"X_Mios_Proxy_Key": {"forged-underscore"},
		"X-MIOS-PROXY_KEY": {"forged-mixed"},
		// Listing the header as hop-by-hop must not make the proxy drop its own.
		"Connection": {"X-Mios-Proxy-Key"},
	}
}

func TestVerifySpoofedKeySpellingsNeverReachApp(t *testing.T) {
	for _, withKey := range []bool{true, false} {
		app := newHeaderApp(t)
		var path, key string
		if withKey {
			path, key = makeKey(t)
		} else {
			path = filepath.Join(t.TempDir(), "absent.key")
		}
		front := newBridgeFront(t, app.srv.URL, path, "")
		resp, _ := rawDo(t, http.MethodPost, front.URL+"/api/mios/ai/run_task", spoofHeaders())
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("withKey=%v: proxied call %d", withKey, resp.StatusCode)
		}
		got, ok := app.values("/run_task")
		if !ok {
			t.Fatalf("withKey=%v: request never reached the app", withKey)
		}
		want := []string{}
		if withKey {
			want = []string{ProxyKeyHeader + "=" + key}
		}
		if strings.Join(got, "|") != strings.Join(want, "|") {
			t.Fatalf("withKey=%v: app saw %d key headers (%d want); a client spelling got through",
				withKey, len(got), len(want))
		}
		for _, v := range got {
			if strings.Contains(v, "forged") {
				t.Fatalf("withKey=%v: client-supplied key reached the app", withKey)
			}
		}
	}
}

func TestVerifyKeyNeverInAnyResponseOrLog(t *testing.T) {
	logs := captureLog(t)
	path, key := makeKey(t)
	site := filepath.Join(t.TempDir(), "site.json")
	if err := os.WriteFile(site, []byte(bridgeSite), 0o600); err != nil {
		t.Fatal(err)
	}

	check := func(what string, resp *http.Response, body []byte) {
		t.Helper()
		if strings.Contains(string(body), key) {
			t.Fatalf("%s: key in the response body", what)
		}
		for k, vs := range resp.Header {
			if wsgiName(k) == "X_MIOS_PROXY_KEY" {
				t.Fatalf("%s: response carries a %s header", what, k)
			}
			for _, v := range vs {
				if strings.Contains(v, key) {
					t.Fatalf("%s: key in response header %s", what, k)
				}
			}
		}
		if strings.Contains(resp.Request.URL.String(), key) {
			t.Fatalf("%s: key in a URL", what)
		}
	}

	// Honouring app (bridged session), echoing app, refusing app, down app.
	bridged := newBridgeApp(t, true, func() string { return key })
	refusing := newBridgeApp(t, false, func() string { return key })
	echo := newHeaderApp(t)
	down := httptest.NewServer(http.NotFoundHandler())
	downURL := down.URL
	down.Close()

	for name, up := range map[string]string{"bridged": bridged.srv.URL, "refusing": refusing.srv.URL,
		"echo": echo.srv.URL, "down": downURL} {
		front := newBridgeFront(t, up, path, site)
		for _, u := range []string{"/api/mios/ai/session", "/api/mios/ai/get_status", "/api/mios/ai/echo",
			"/api/mios/ai/socket.io/?EIO=4&transport=polling", "/api/mios/theme", "/api/mios/theme/public"} {
			resp, body := do(t, http.MethodGet, front.URL+u, loggedIn, "")
			check(name+" "+u, resp, body)
		}
		// Not logged in: the login middleware answers; nothing about the key either.
		resp, body := do(t, http.MethodGet, front.URL+"/api/mios/ai/session", nil, "")
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("%s: session without login: %d", name, resp.StatusCode)
		}
		check(name+" unauth", resp, body)
	}
	if strings.Contains(logs.String(), key) {
		t.Fatal("key in a log line")
	}
	// The echo app really did receive the key (so the checks above were live).
	if got, _ := echo.values("/echo"); len(got) != 1 {
		t.Fatalf("echo app saw %d key headers, want 1", len(got))
	}
}

func TestVerifySessionProbeEdges(t *testing.T) {
	path, key := makeKey(t)
	type step struct {
		health   string // body of /mios/health; "" means 404
		statusFn int    // /get_status code when the key is presented
		wantCode int
		bridged  bool
		reason   string
	}
	cases := map[string]step{
		"health ok:false falls back to legacy": {health: `{"ok":false}`, statusFn: 200, wantCode: 200, reason: ReasonTokenOnlyInPage},
		"health not JSON falls back to legacy": {health: `<html>`, statusFn: 200, wantCode: 200, reason: ReasonTokenOnlyInPage},
		"no health endpoint (old app)":         {health: "", statusFn: 200, wantCode: 200, reason: ReasonTokenOnlyInPage},
		"get_status 500 is unavailable":        {health: `{"ok":true}`, statusFn: 500, wantCode: 503},
		"bridge honoured":                      {health: `{"ok":true}`, statusFn: 200, wantCode: 200, bridged: true},
		"bridge refused":                       {health: `{"ok":true}`, statusFn: 403, wantCode: 200, reason: ReasonBridgeRefused},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/":
					t.Errorf("GET / on the app")
				case "/mios/health":
					if r.Header.Get(ProxyKeyHeader) != "" {
						t.Errorf("the health probe must not carry the key")
					}
					if c.health == "" {
						http.NotFound(w, r)
						return
					}
					_, _ = io.WriteString(w, c.health)
				case "/get_status":
					if r.Header.Get(ProxyKeyHeader) == key {
						w.WriteHeader(c.statusFn)
						return
					}
					w.WriteHeader(http.StatusForbidden)
				default:
					t.Errorf("unexpected probe %s", r.URL.Path)
				}
			}))
			defer app.Close()
			front := newBridgeFront(t, app.URL, path, "")
			resp, body := do(t, http.MethodGet, front.URL+"/api/mios/ai/session", loggedIn, "")
			if resp.StatusCode != c.wantCode {
				t.Fatalf("status %d want %d: %s", resp.StatusCode, c.wantCode, body)
			}
			if c.wantCode != 200 {
				return
			}
			var got struct{ Data SessionInfo }
			if err := json.Unmarshal(body, &got); err != nil {
				t.Fatal(err)
			}
			if got.Data.Bridged != c.bridged || got.Data.Reason != c.reason || got.Data.Token != nil {
				t.Fatalf("got %s", body)
			}
			if c.bridged && (got.Data.UI == nil || got.Data.UI.Title != DefaultTitle || got.Data.UI.Terminal != nil) {
				t.Fatalf("bridged ui without a site config: %s", body)
			}
		})
	}
}

func TestVerifyPublicThemeLeaksNothing(t *testing.T) {
	site := `{
 "_generated_by": "mios render /usr/share/mios/mios.toml",
 "title": "desk-secret-title",
 "api_key": "sk-LEAK",
 "endpoints": ["http://100.64.0.9:8700/v1"],
 "portal": [{"host": "LEAKHOST", "url": "https://leak.example/"}],
 "terminal": {"nodes": [{"host": "LEAKNODE", "address": "100.64.0.10"}], "user": "LEAKUSER"},
 "theme": {"bg": "#282262", "fg": "#E7DFD3", "accent_token": "#111111", "logo": "url(/LEAK.png)",
           "error": "#DC271B", "bad": "#12345"},
 "ui": {
  "design": {"radius_px": 28, "corner_power": 2.0, "bg_url": "LEAK", "note": "https://leak.example/x"},
  "glass": {"blur_px": 20, "states": {"focused_pct": 22, "vr_passthrough_pct": 22}, "pass": "hunter2", "smtp_pass": "hunter2", "password": "hunter2", "pwd": "hunter2", "pass_word": "hunter2", "a": {"b": {"c": {"d": {"e": "LEAKDEEP"}}}}},
  "panel_glass": {"tint_color": "#282262", "shadow_color": "#0A0A0A33", "edge_pass": 1, "icon": "/etc/LEAK"},
  "font": {"family": "GeistMono Nerd Font Mono", "size_px": 12, "file_path": "/usr/LEAK.ttf"},
  "motion": {"popup_ms": 200, "open": {"ms": 450, "bezier": [0.0, 0.75, 0.15, 1.0], "style": "popin"},
             "list": [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17]},
  "layout": {"background": "LEAKLAYOUT"},
  "web": {"origin": "https://LEAKWEB"}
 }
}`
	sitePath := filepath.Join(t.TempDir(), "nanokvm-ai.json")
	if err := os.WriteFile(sitePath, []byte(site), 0o600); err != nil {
		t.Fatal(err)
	}
	app := newBridgeApp(t, true, func() string { return "" })
	front := newBridgeFront(t, app.srv.URL, filepath.Join(t.TempDir(), "absent"), sitePath)

	// No cookie at all: the login page must get it.
	resp, body := do(t, http.MethodGet, front.URL+"/api/mios/theme/public", nil, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("public theme without login: %d %s", resp.StatusCode, body)
	}
	for _, leak := range []string{"LEAK", "sk-", "100.64", "secret-title", "mios render", "nanokvm-ai.json",
		"http", "/etc", "/usr", "accent_token", "bg_url", "hunter2"} {
		if strings.Contains(string(body), leak) {
			t.Fatalf("public theme leaks %q: %s", leak, body)
		}
	}
	var got struct {
		Code int
		Data struct {
			Theme map[string]string
			UI    map[string]map[string]any
		}
	}
	if err := json.Unmarshal(body, &got); err != nil || got.Code != 0 {
		t.Fatalf("decode: %v %s", err, body)
	}
	if got.Data.Theme["bg"] != "#282262" || got.Data.Theme["error"] != "#DC271B" {
		t.Fatalf("colors missing: %s", body)
	}
	if got.Data.UI["font"]["family"] != "GeistMono Nerd Font Mono" || got.Data.UI["panel_glass"]["shadow_color"] != "#0A0A0A33" {
		t.Fatalf("visual tokens missing: %s", body)
	}
	if bz, _ := got.Data.UI["motion"]["open"].(map[string]any)["bezier"].([]any); len(bz) != 4 {
		t.Fatalf("bezier dropped: %s", body)
	}
	// Render-pass keys are visual, not passwords (the web reads panel_glass.edge_pass).
	if got.Data.UI["panel_glass"]["edge_pass"] != float64(1) {
		t.Fatalf("panel_glass.edge_pass dropped: %s", body)
	}
	if st, _ := got.Data.UI["glass"]["states"].(map[string]any); st["vr_passthrough_pct"] != float64(22) {
		t.Fatalf("glass.states.vr_passthrough_pct dropped: %s", body)
	}
	if _, ok := got.Data.UI["motion"]["list"]; ok {
		t.Fatal("an over-long array passed")
	}
	if _, ok := got.Data.UI["layout"]; ok {
		t.Fatal("a ui subtree outside the public set passed")
	}

	// The full theme still needs the login; the public one is GET only.
	if resp, _ := do(t, http.MethodGet, front.URL+"/api/mios/theme", nil, ""); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("/api/mios/theme without login: %d", resp.StatusCode)
	}
	for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		if resp, _ := do(t, m, front.URL+"/api/mios/theme/public", nil, "{}"); resp.StatusCode == http.StatusOK {
			t.Fatalf("%s /api/mios/theme/public answered 200", m)
		}
	}
	// Nothing on the public route ever reaches the app.
	if app.count("/") != 0 || app.count("/get_status") != 0 {
		t.Fatal("public theme touched the app")
	}
}
