// Package miosai bridges the MiOS AI Mode app (the Smart Assistant CUA app,
// Flask+SocketIO on the device's loopback) into the NanoKVM server, so the
// base web view reaches it same-origin and behind the NanoKVM login:
//
//	/api/mios/ai/*      -> Upstream/*  (HTTP, socket.io polling, websocket upgrade)
//	/api/mios/ai/session   auth helper (see Session)
//	/api/mios/theme        design tokens of the SSOT-rendered site config
//	/api/mios/theme/public the visual subset of those, without login
//
// Proxy auth bridge: the app (--auth) issues its single-user token only in
// its rendered page. Instead, the server holds a root-only shared secret
// (ProxyKey, created by EnsureProxyKey) and sends it on every proxied
// request as X-Mios-Proxy-Key; the app treats a loopback request carrying
// the right key like its token holder. A client-supplied X-Mios-Proxy-Key is
// always removed first, and the value never appears in a URL, a log line or
// a response. Without the key file the proxy behaves exactly as before.
//
// The proxy never fetches the app's page (GET /) or any video stream itself:
// the only requests it originates are the session probes, GET /mios/health
// and GET /get_status.
package miosai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// Prefix is where the app is mounted in the NanoKVM server.
const Prefix = "/api/mios/ai"

// The NanoKVM login cookie. It authenticates the browser to this server and
// is never forwarded to the app.
const nanoKVMCookie = "nano-kvm-token"

// Options configures a Proxy.
type Options struct {
	Enabled               bool
	Upstream              string
	DialTimeout           time.Duration
	ResponseHeaderTimeout time.Duration
	// ProbeTimeout bounds each session probe (GET /mios/health, GET /get_status).
	ProbeTimeout time.Duration
	// Key is the proxy auth bridge secret; nil (or a missing file) disables
	// the bridge.
	Key *ProxyKey
	// Site gives the session helper the AI Mode title and terminal summary.
	Site *Theme
}

// Proxy is the /api/mios/ai/* handler.
type Proxy struct {
	enabled  bool
	upstream *url.URL
	rp       *httputil.ReverseProxy
	probe    *http.Client
	key      *ProxyKey
	site     *Theme
}

// NewProxy validates the upstream and builds the reverse proxy.
func NewProxy(o Options) (*Proxy, error) {
	u, err := url.Parse(o.Upstream)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("mios_ai.upstream %q: want http(s)://host:port", o.Upstream)
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = ""
	if o.DialTimeout <= 0 {
		o.DialTimeout = 2 * time.Second
	}
	if o.ResponseHeaderTimeout <= 0 {
		o.ResponseHeaderTimeout = 120 * time.Second
	}
	if o.ProbeTimeout <= 0 {
		// /mios/health may take one screenshot call when its cached frame is stale.
		o.ProbeTimeout = 6 * time.Second
	}

	transport := &http.Transport{
		Proxy:                 nil, // loopback app: never through an environment proxy
		DialContext:           (&net.Dialer{Timeout: o.DialTimeout, KeepAlive: 30 * time.Second}).DialContext,
		ResponseHeaderTimeout: o.ResponseHeaderTimeout,
		IdleConnTimeout:       90 * time.Second,
		MaxIdleConnsPerHost:   8,
		ForceAttemptHTTP2:     false,
	}

	p := &Proxy{enabled: o.Enabled, upstream: u, key: o.Key, site: o.Site}
	p.rp = &httputil.ReverseProxy{
		Rewrite:        p.rewrite,
		Transport:      transport,
		FlushInterval:  -1, // socket.io long-polls and the app's NDJSON streams pass through unbuffered
		ModifyResponse: p.modifyResponse,
		ErrorHandler:   errorHandler,
	}
	p.probe = &http.Client{
		Transport: transport,
		Timeout:   o.ProbeTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	return p, nil
}

// Handle serves /api/mios/ai/*path. Register it behind the NanoKVM auth
// middleware only.
func (p *Proxy) Handle(c *gin.Context) {
	if !p.enabled {
		c.AbortWithStatusJSON(http.StatusNotFound, gin.H{"code": -1, "msg": "ai mode disabled"})
		return
	}
	if !sameOrigin(c.Request) {
		// The NanoKVM login rides in a cookie, so a foreign page must not be
		// able to drive the app (cross-site websocket or form POST).
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"code": -1, "msg": "cross-origin request refused"})
		return
	}
	if c.Param("path") == "/session" && c.Request.Method == http.MethodGet {
		p.Session(c)
		return
	}
	p.rp.ServeHTTP(c.Writer, c.Request)
}

// rewrite strips the mount prefix and the NanoKVM credentials, and replaces
// any client-supplied X-Mios-Proxy-Key with the server's own (or none).
// X-Auth-Token (the app's own token) passes through untouched.
func (p *Proxy) rewrite(r *httputil.ProxyRequest) {
	r.SetURL(p.upstream)
	// SetURL joined the upstream path with the full incoming path; replace it
	// with the incoming path minus the prefix.
	path := stripPrefix(r.In.URL.Path)
	raw := ""
	if r.In.URL.RawPath != "" {
		raw = stripPrefix(r.In.URL.RawPath)
	}
	r.Out.URL.Path = p.upstream.Path + path
	if raw != "" {
		r.Out.URL.RawPath = p.upstream.Path + raw
	} else {
		r.Out.URL.RawPath = ""
	}
	r.Out.Host = p.upstream.Host
	r.SetXForwarded()
	r.Out.Header.Del("Authorization")
	dropCookie(r.Out.Header, nanoKVMCookie)
	dropProxyKey(r.Out.Header)
	if key, ok := p.key.Get(); ok {
		r.Out.Header.Set(ProxyKeyHeader, key)
	}
}

func stripPrefix(p string) string {
	p = strings.TrimPrefix(p, Prefix)
	if p == "" || p[0] != '/' {
		p = "/" + p
	}
	return p
}

// dropCookie removes one cookie from the Cookie header(s), keeping the rest.
// dropProxyKey removes every spelling of X-Mios-Proxy-Key: the canonical
// one and the non-canonical keys Go keeps for names it does not normalise,
// such as X_Mios_Proxy_Key, which a WSGI server may fold into the same
// HTTP_X_MIOS_PROXY_KEY variable as the real header.
func dropProxyKey(h http.Header) {
	for k := range h {
		if strings.EqualFold(strings.ReplaceAll(k, "_", "-"), ProxyKeyHeader) {
			delete(h, k)
		}
	}
}

func dropCookie(h http.Header, name string) {
	lines := h.Values("Cookie")
	if len(lines) == 0 {
		return
	}
	var keep []string
	for _, line := range lines {
		for _, part := range strings.Split(line, ";") {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			if k, _, _ := strings.Cut(part, "="); strings.TrimSpace(k) == name {
				continue
			}
			keep = append(keep, part)
		}
	}
	h.Del("Cookie")
	if len(keep) > 0 {
		h.Set("Cookie", strings.Join(keep, "; "))
	}
}

// modifyResponse keeps the browser on this origin: a Location that points at
// the app is rewritten under the prefix, and the app's cookies are scoped to
// the prefix instead of the whole NanoKVM origin.
func (p *Proxy) modifyResponse(resp *http.Response) error {
	dropProxyKey(resp.Header) // an app that echoes it must not hand it to the browser
	if loc := resp.Header.Get("Location"); loc != "" {
		resp.Header.Set("Location", p.rewriteLocation(loc))
	}
	if cookies := resp.Cookies(); len(cookies) > 0 {
		resp.Header.Del("Set-Cookie")
		for _, ck := range cookies {
			ck.Path = scopeCookiePath(ck.Path)
			ck.Domain = ""
			if v := ck.String(); v != "" {
				resp.Header.Add("Set-Cookie", v)
			}
		}
	}
	return nil
}

func scopeCookiePath(path string) string {
	if path == "" || path == "/" {
		return Prefix + "/"
	}
	if strings.HasPrefix(path, "/") {
		return Prefix + path
	}
	return Prefix + "/"
}

func (p *Proxy) rewriteLocation(loc string) string {
	u, err := url.Parse(loc)
	if err != nil {
		return Prefix + "/"
	}
	if u.IsAbs() || u.Host != "" {
		if !strings.EqualFold(u.Host, p.upstream.Host) {
			return loc // somewhere else entirely; not ours to rewrite
		}
		u.Scheme, u.Host, u.User = "", "", nil
	}
	if strings.HasPrefix(u.Path, "/") {
		rel := strings.TrimPrefix(u.Path, p.upstream.Path)
		if rel == "" || rel[0] != '/' {
			rel = "/" + rel
		}
		u.Path = Prefix + rel
		u.RawPath = ""
	}
	return u.String()
}

// sameOrigin refuses a request whose Origin header names another site.
// Requests without Origin (same-origin GETs from older browsers, curl) pass.
func sameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	return strings.EqualFold(u.Host, r.Host)
}

func errorHandler(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, context.Canceled) {
		// The browser went away (a long-poll closed); nothing to answer.
		return
	}
	log.Debugf("mios ai proxy %s %s: %v", r.Method, r.URL.Path, err)
	writeJSON(w, http.StatusServiceUnavailable, map[string]any{"code": -1, "msg": "ai mode unavailable"})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// SessionInfo is the data of GET /api/mios/ai/session.
type SessionInfo struct {
	// Auth reports whether the app runs with --auth (single-user token).
	Auth bool `json:"auth"`
	// Bridged reports that the proxy auth bridge is live: the server
	// authenticates every proxied request, so the page sends no token.
	Bridged bool `json:"bridged,omitempty"`
	// Token is the app's X-Auth-Token for this user, or null when the
	// server cannot obtain one (always null when Bridged).
	Token *string `json:"token"`
	// Reason explains a null token when Auth is true and Bridged is false.
	Reason string `json:"reason,omitempty"`
	// UI is set when Bridged: the AI Mode title and the terminal summary
	// (node names only; null when the terminal is not configured).
	UI *SessionUI `json:"ui,omitempty"`
}

// SessionUI is the part of the app's /mios/ui payload the page needs before
// it can call the app.
type SessionUI struct {
	Title    string        `json:"title"`
	Terminal *TerminalInfo `json:"terminal"`
}

// ReasonTokenOnlyInPage explains why no token is returned for an app started
// with --auth. Exported so the web view and the tests share the wording.
const ReasonTokenOnlyInPage = "the AI Mode app (--auth) issues its single-user X-Auth-Token only inside its rendered page " +
	"(GET /), which this server does not fetch or scrape; run the app bound to loopback without --auth " +
	"(MIOS_CUA_HOST=127.0.0.1, NanoKVM login is then the gate) or give the app a loopback token-issue endpoint"

// ReasonBridgeRefused explains a null token when the server holds the proxy
// key but the app (an older build) does not accept it.
const ReasonBridgeRefused = "the AI Mode app (--auth) did not accept the NanoKVM proxy key (X-Mios-Proxy-Key); " +
	"update the app to a build that reads the proxy key file, or run it bound to loopback without --auth"

// Session reports how the base web view authenticates to the app.
//
// Bridged: when the proxy key file is usable, the server probes
// GET /mios/health (unauthenticated liveness) and then GET /get_status
// carrying the key. 200 means the app honours the bridge: the answer is
// {auth:true, bridged:true, token:null, ui:{title, terminal}}, and the page
// calls the app through the proxy with no token at all.
//
// Otherwise (no key file, or an app without /mios/health) the server probes
// GET /get_status without a token (read-only, no session slot taken, no frame
// fetched): 200 means --auth is off and no token is needed; 403 means --auth
// is on and the token cannot be obtained without scraping the page, so token
// is null with a reason.
func (p *Proxy) Session(c *gin.Context) {
	ctx := c.Request.Context()
	if key, ok := p.key.Get(); ok {
		switch p.probeStatus(ctx, "/mios/health", "") {
		case http.StatusOK:
			switch p.probeStatus(ctx, "/get_status", key) {
			case http.StatusOK:
				title, term := p.site.site()
				p.sessionAnswer(c, SessionInfo{Auth: true, Bridged: true, Token: nil,
					UI: &SessionUI{Title: title, Terminal: term}})
			case http.StatusForbidden, http.StatusUnauthorized:
				p.sessionAnswer(c, SessionInfo{Auth: true, Token: nil, Reason: ReasonBridgeRefused})
			default:
				p.sessionUnavailable(c)
			}
			return
		case 0:
			p.sessionUnavailable(c)
			return
		}
		// An app without /mios/health predates the bridge: legacy probe.
	}

	switch p.probeStatus(ctx, "/get_status", "") {
	case http.StatusOK:
		p.sessionAnswer(c, SessionInfo{Auth: false})
	case http.StatusForbidden, http.StatusUnauthorized:
		p.sessionAnswer(c, SessionInfo{Auth: true, Token: nil, Reason: ReasonTokenOnlyInPage})
	default:
		p.sessionUnavailable(c)
	}
}

func (p *Proxy) sessionAnswer(c *gin.Context, info SessionInfo) {
	writeJSON(c.Writer, http.StatusOK, map[string]any{"code": 0, "msg": "success", "data": info})
}

func (p *Proxy) sessionUnavailable(c *gin.Context) {
	writeJSON(c.Writer, http.StatusServiceUnavailable, map[string]any{"code": -1, "msg": "ai mode unavailable"})
}

// probeStatus GETs path on the app and returns the status code, or 0 when
// the app cannot be reached. A non-empty key is sent as X-Mios-Proxy-Key.
// The body is discarded; /mios/health must also say {"ok": true}.
func (p *Proxy) probeStatus(ctx context.Context, path, key string) int {
	target := *p.upstream
	target.Path = p.upstream.Path + path
	target.RawPath = ""
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return 0
	}
	req.Header.Set("Accept", "application/json")
	if key != "" {
		req.Header.Set(ProxyKeyHeader, key)
	}
	resp, err := p.probe.Do(req)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	if path == "/mios/health" && resp.StatusCode == http.StatusOK {
		var h struct {
			OK bool `json:"ok"`
		}
		if json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&h) != nil || !h.OK {
			return http.StatusBadGateway
		}
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	return resp.StatusCode
}
