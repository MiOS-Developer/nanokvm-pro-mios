package miosai

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// themeKeys are the top-level keys of the rendered site config that reach the
// browser. The file also carries the model api_key, the vision fallback, the
// endpoint list and the terminal's key paths; none of those are design tokens
// and none leave the device through this handler. ("ui" is the design
// language: geometry, glass, panel_glass, motion, font, placement, layout;
// "theme" is the [colors] palette.)
var themeKeys = []string{"_generated_by", "title", "theme", "ui"}

// publicUIKeys are the ui subtrees served without login by
// GET /api/mios/theme/public, so the login page can wear the same glass.
var publicUIKeys = []string{"design", "glass", "panel_glass", "font", "motion"}

// DefaultTitle is the AI Mode title when the site config names none (the
// app's own default).
const DefaultTitle = "MiOS AI Mode"

// Theme serves GET /api/mios/theme and /api/mios/theme/public from the
// SSOT-rendered site config, and gives the session helper the AI Mode title
// and terminal summary. The file is re-read only when its mtime or size
// changes.
type Theme struct {
	path string

	mu      sync.Mutex
	modTime time.Time
	size    int64
	snap    *siteSnap // derived from the file at (modTime, size)
}

// siteSnap is everything derived from one read of the site config.
type siteSnap struct {
	modTime  time.Time
	body     []byte // GET /api/mios/theme
	public   []byte // GET /api/mios/theme/public
	title    string
	terminal *TerminalInfo
}

// NewTheme serves the site config at path.
func NewTheme(path string) *Theme {
	return &Theme{path: path}
}

// Handle answers {code:0,msg:"success",data:{_generated_by,title,theme,ui,source}}.
// A missing file is 404 {code:-1}; an unreadable or malformed one is 500.
func (t *Theme) Handle(c *gin.Context) {
	t.serve(c, func(s *siteSnap) []byte { return s.body })
}

// HandlePublic answers {code:0,msg:"success",data:{theme,ui:{design,glass,
// panel_glass,font,motion}}} without login. Only visual tokens pass: theme
// values must be colors, ui strings must be short plain words (no paths,
// URLs or addresses), and no key that names a secret, path, address or URL
// is kept. Title, generator and file path are not included.
func (t *Theme) HandlePublic(c *gin.Context) {
	t.serve(c, func(s *siteSnap) []byte { return s.public })
}

func (t *Theme) serve(c *gin.Context, pick func(*siteSnap) []byte) {
	snap, status, msg := t.snapshot()
	if status != http.StatusOK {
		writeJSON(c.Writer, status, map[string]any{"code": -1, "msg": msg})
		return
	}
	h := c.Writer.Header()
	h.Set("Last-Modified", snap.modTime.UTC().Format(http.TimeFormat))
	h.Set("Cache-Control", "no-cache")
	h.Set("Content-Type", "application/json; charset=utf-8")
	c.Writer.WriteHeader(http.StatusOK)
	_, _ = c.Writer.Write(pick(snap))
}

func (t *Theme) load() ([]byte, time.Time, int, string) {
	snap, status, msg := t.snapshot()
	if status != http.StatusOK {
		return nil, time.Time{}, status, msg
	}
	return snap.body, snap.modTime, status, ""
}

// site returns the title and terminal summary for the session helper; a
// missing or broken site config gives the default title and no terminal.
func (t *Theme) site() (string, *TerminalInfo) {
	if t == nil {
		return DefaultTitle, nil
	}
	snap, status, _ := t.snapshot()
	if status != http.StatusOK {
		return DefaultTitle, nil
	}
	return snap.title, snap.terminal
}

func (t *Theme) snapshot() (*siteSnap, int, string) {
	st, err := os.Stat(t.path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, http.StatusNotFound, "mios theme not found"
		}
		return nil, http.StatusInternalServerError, "mios theme unreadable"
	}

	t.mu.Lock()
	defer t.mu.Unlock()
	if t.snap != nil && st.ModTime().Equal(t.modTime) && st.Size() == t.size {
		return t.snap, http.StatusOK, ""
	}

	raw, err := os.ReadFile(t.path)
	if err != nil {
		return nil, http.StatusInternalServerError, "mios theme unreadable"
	}
	var site map[string]json.RawMessage
	if err := json.Unmarshal(raw, &site); err != nil {
		return nil, http.StatusInternalServerError, "mios theme invalid"
	}
	data := make(map[string]any, len(themeKeys)+1)
	for _, k := range themeKeys {
		if v, ok := site[k]; ok {
			data[k] = v
		}
	}
	data["source"] = map[string]any{"path": t.path, "mtime": st.ModTime().UTC().Format(time.RFC3339Nano)}
	body, err := json.Marshal(map[string]any{"code": 0, "msg": "success", "data": data})
	if err != nil {
		return nil, http.StatusInternalServerError, "mios theme invalid"
	}
	public, err := json.Marshal(map[string]any{"code": 0, "msg": "success", "data": publicTheme(site)})
	if err != nil {
		return nil, http.StatusInternalServerError, "mios theme invalid"
	}
	snap := &siteSnap{modTime: st.ModTime(), body: body, public: public,
		title: siteTitle(site), terminal: terminalInfo(site)}
	t.snap, t.modTime, t.size = snap, st.ModTime(), st.Size()
	return snap, http.StatusOK, ""
}

// ---- public (no login) visual subset

var (
	colorRe     = regexp.MustCompile(`^#[0-9A-Fa-f]{3,8}$`)
	safeKeyRe   = regexp.MustCompile(`^[a-z0-9_]{1,48}$`)
	safeWordRe  = regexp.MustCompile(`^[A-Za-z0-9 #.,%()+_-]{0,64}$`)
	unsafeWords = []string{"key", "secret", "token", "passw", "passp", "passcode", "pwd", "path", "url", "addr",
		"host", "endpoint", "identity", "user"}
	// visualPassKeys are SSOT visual keys with a bare "pass" segment that is a
	// render pass, not a password (hyprglass edge pass count).
	visualPassKeys = map[string]bool{"edge_pass": true}
)

const publicMaxDepth = 4

func publicTheme(site map[string]json.RawMessage) map[string]any {
	out := map[string]any{}
	var theme map[string]any
	if json.Unmarshal(site["theme"], &theme) == nil {
		colors := map[string]any{}
		for k, v := range theme {
			if s, ok := v.(string); ok && safeKey(k) && colorRe.MatchString(s) {
				colors[k] = s
			}
		}
		out["theme"] = colors
	}
	var ui map[string]any
	if json.Unmarshal(site["ui"], &ui) == nil {
		pub := map[string]any{}
		for _, k := range publicUIKeys {
			if v, ok := visual(ui[k], 1); ok {
				if _, isMap := v.(map[string]any); isMap {
					pub[k] = v
				}
			}
		}
		out["ui"] = pub
	}
	return out
}

func safeKey(k string) bool {
	if !safeKeyRe.MatchString(k) {
		return false
	}
	for _, w := range unsafeWords {
		if strings.Contains(k, w) {
			return false
		}
	}
	// A bare "pass" segment (pass, smtp_pass, pass_hash) names a password,
	// except for the known render-pass keys; passthrough is not a password.
	if !visualPassKeys[k] {
		for _, seg := range strings.Split(k, "_") {
			if seg == "pass" {
				return false
			}
		}
	}
	return true
}

// visual keeps numbers, booleans, short plain strings and arrays/objects of
// them; anything else (and anything nested too deep) is dropped.
func visual(v any, depth int) (any, bool) {
	switch x := v.(type) {
	case float64, bool:
		return x, true
	case string:
		return x, safeWordRe.MatchString(x)
	case []any:
		if depth > publicMaxDepth || len(x) > 16 {
			return nil, false
		}
		out := make([]any, 0, len(x))
		for _, e := range x {
			if ev, ok := visual(e, depth+1); ok {
				out = append(out, ev)
			}
		}
		return out, true
	case map[string]any:
		if depth > publicMaxDepth {
			return nil, false
		}
		out := make(map[string]any, len(x))
		for k, e := range x {
			if !safeKey(k) {
				continue
			}
			if ev, ok := visual(e, depth+1); ok {
				out[k] = ev
			}
		}
		return out, true
	}
	return nil, false
}

// ---- session helper: title and terminal summary

// TerminalInfo is what the page may know about the terminal panel: node
// names only (the app's mios_term.public). Addresses, the login user, the
// port, the command and the key/known_hosts paths stay on the device.
type TerminalInfo struct {
	Transport string   `json:"transport"`
	Nodes     []string `json:"nodes"`
}

func siteTitle(site map[string]json.RawMessage) string {
	var title string
	if json.Unmarshal(site["title"], &title) == nil && title != "" {
		return title
	}
	return DefaultTitle
}

// The app's own validation (mios_term.py config); a terminal block the app
// would refuse is reported as not configured here too.
var (
	termHostRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$`)
	termAddrRe = regexp.MustCompile(`^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9A-Fa-f:]{2,39}|[A-Za-z0-9][A-Za-z0-9.-]{0,252})$`)
	termUserRe = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)
	termAbsRe  = regexp.MustCompile(`^/[A-Za-z0-9._/-]{1,255}$`)
)

const termMaxNodes = 16

// terminalInfo maps the top-level "terminal" block of the rendered site
// config to {transport:"socket", nodes:[host...]}, or nil when the block is
// absent, disabled or one the app would refuse.
func terminalInfo(site map[string]json.RawMessage) *TerminalInfo {
	var t struct {
		Enabled        json.RawMessage   `json:"enabled"`
		Nodes          []json.RawMessage `json:"nodes"`
		User           json.RawMessage   `json:"user"`
		Port           json.RawMessage   `json:"port"`
		Command        json.RawMessage   `json:"command"`
		Identity       json.RawMessage   `json:"identity"`
		KnownHosts     json.RawMessage   `json:"known_hosts"`
		HostKeyPolicy  json.RawMessage   `json:"host_key_policy"`
		ConnectTimeout json.RawMessage   `json:"connect_timeout_s"`
	}
	raw, ok := site["terminal"]
	if !ok || json.Unmarshal(raw, &t) != nil {
		return nil
	}
	if string(t.Enabled) == "false" { // the app: enabled is False
		return nil
	}
	var nodes []string
	for _, n := range t.Nodes {
		var node struct {
			Host    *string `json:"host"`
			Address *string `json:"address"`
		}
		if json.Unmarshal(n, &node) != nil || node.Host == nil || node.Address == nil {
			continue
		}
		if termHostRe.MatchString(*node.Host) && termAddrRe.MatchString(*node.Address) &&
			!strings.HasPrefix(*node.Address, "-") {
			nodes = append(nodes, *node.Host)
		}
	}
	if len(nodes) == 0 {
		return nil
	}
	var user, ident, known string
	if json.Unmarshal(t.User, &user) != nil || !termUserRe.MatchString(user) {
		return nil
	}
	if port, ok := jsonInt(t.Port, 0); !ok || port <= 0 || port >= 65536 {
		return nil
	}
	var command []string
	if json.Unmarshal(t.Command, &command) != nil || len(command) == 0 || !termAbsRe.MatchString(command[0]) {
		return nil
	}
	for _, c := range command {
		if c == "" || strings.Contains(c, "\n") {
			return nil
		}
	}
	if json.Unmarshal(t.Identity, &ident) != nil || !termAbsRe.MatchString(ident) ||
		json.Unmarshal(t.KnownHosts, &known) != nil || !termAbsRe.MatchString(known) {
		return nil
	}
	policy := "yes"
	if len(t.HostKeyPolicy) > 0 && (string(t.HostKeyPolicy) == "null" || json.Unmarshal(t.HostKeyPolicy, &policy) != nil) {
		return nil
	}
	if policy != "yes" && policy != "accept-new" {
		return nil
	}
	if timeout, ok := jsonInt(t.ConnectTimeout, 5); !ok || timeout < 1 || timeout > 60 {
		return nil
	}
	if len(nodes) > termMaxNodes {
		nodes = nodes[:termMaxNodes]
	}
	return &TerminalInfo{Transport: "socket", Nodes: nodes}
}

// jsonInt decodes a JSON integer (not a float, bool or string); an absent
// value gives def.
func jsonInt(raw json.RawMessage, def int) (int, bool) {
	if len(raw) == 0 {
		return def, true
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.UseNumber()
	var v any
	if dec.Decode(&v) != nil {
		return 0, false
	}
	n, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	i, err := n.Int64()
	if err != nil || i < -1<<31 || i > 1<<31-1 {
		return 0, false
	}
	return int(i), true
}
