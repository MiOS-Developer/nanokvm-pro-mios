package miosai

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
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

// Theme serves GET /api/mios/theme from the SSOT-rendered site config,
// re-reading the file only when its mtime or size changes.
type Theme struct {
	path string

	mu      sync.Mutex
	modTime time.Time
	size    int64
	body    []byte // the encoded response for (modTime, size)
}

// NewTheme serves the site config at path.
func NewTheme(path string) *Theme {
	return &Theme{path: path}
}

// Handle answers {code:0,msg:"success",data:{_generated_by,title,theme,ui,source}}.
// A missing file is 404 {code:-1}; an unreadable or malformed one is 500.
func (t *Theme) Handle(c *gin.Context) {
	body, modTime, status, msg := t.load()
	if status != http.StatusOK {
		writeJSON(c.Writer, status, map[string]any{"code": -1, "msg": msg})
		return
	}
	h := c.Writer.Header()
	h.Set("Last-Modified", modTime.UTC().Format(http.TimeFormat))
	h.Set("Cache-Control", "no-cache")
	h.Set("Content-Type", "application/json; charset=utf-8")
	c.Writer.WriteHeader(http.StatusOK)
	_, _ = c.Writer.Write(body)
}

func (t *Theme) load() ([]byte, time.Time, int, string) {
	st, err := os.Stat(t.path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, time.Time{}, http.StatusNotFound, "mios theme not found"
		}
		return nil, time.Time{}, http.StatusInternalServerError, "mios theme unreadable"
	}

	t.mu.Lock()
	defer t.mu.Unlock()
	if t.body != nil && st.ModTime().Equal(t.modTime) && st.Size() == t.size {
		return t.body, t.modTime, http.StatusOK, ""
	}

	raw, err := os.ReadFile(t.path)
	if err != nil {
		return nil, time.Time{}, http.StatusInternalServerError, "mios theme unreadable"
	}
	var site map[string]json.RawMessage
	if err := json.Unmarshal(raw, &site); err != nil {
		return nil, time.Time{}, http.StatusInternalServerError, "mios theme invalid"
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
		return nil, time.Time{}, http.StatusInternalServerError, "mios theme invalid"
	}
	t.body, t.modTime, t.size = body, st.ModTime(), st.Size()
	return body, t.modTime, http.StatusOK, ""
}
