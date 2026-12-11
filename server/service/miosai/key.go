package miosai

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	log "github.com/sirupsen/logrus"
)

// ProxyKeyHeader carries the proxy auth bridge secret to the app. The proxy
// removes any client-supplied copy and sets its own; the browser never sees
// the value (it is not in any response, URL or log line).
const ProxyKeyHeader = "X-Mios-Proxy-Key"

// keyRe is what a usable key file holds once surrounding whitespace is
// trimmed. EnsureProxyKey writes 64 lowercase hex characters and a newline.
var keyRe = regexp.MustCompile(`^[A-Za-z0-9_-]{32,512}$`)

// EnsureProxyKey creates the bridge secret at path when it is missing:
// 32 random bytes, hex encoded, mode 0600, owned by this (root) process.
// An existing file is never rewritten. The file appears atomically (written
// to a temporary file, then hard-linked into place without clobbering), so
// the app never reads a half-written key.
func EnsureProxyKey(path string) (bool, error) {
	if path == "" {
		return false, errors.New("empty proxy key path")
	}
	if _, err := os.Lstat(path); err == nil {
		return false, nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return false, err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return false, err
	}
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return false, err
	}
	tmp, err := os.CreateTemp(dir, ".nanokvm-ai-proxy.key.*")
	if err != nil {
		return false, err
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return false, err
	}
	if _, err := tmp.WriteString(hex.EncodeToString(buf) + "\n"); err != nil {
		_ = tmp.Close()
		return false, err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return false, err
	}
	if err := tmp.Close(); err != nil {
		return false, err
	}
	if err := os.Link(tmpName, path); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return false, nil // created concurrently; keep theirs
		}
		return false, err
	}
	return true, nil
}

// ProxyKey reads the bridge secret, re-reading only when the file changes
// (mtime, size, mode, owner or inode). A missing file means no bridge: the
// proxy then behaves exactly as without one. A file that is not a regular
// file, is readable by group or others, or is not owned by this process's
// user is refused (logged once per change, by path and reason only).
type ProxyKey struct {
	path string

	mu   sync.Mutex
	sig  keySig
	have bool // sig describes the last read
	key  string
}

type keySig struct {
	modTime time.Time
	size    int64
	mode    fs.FileMode
	uid     uint32
	ino     uint64
}

// NewProxyKey reads the secret at path. An empty path disables the bridge.
func NewProxyKey(path string) *ProxyKey {
	return &ProxyKey{path: path}
}

// Get returns the current secret and whether the bridge is usable.
func (k *ProxyKey) Get() (string, bool) {
	if k == nil || k.path == "" {
		return "", false
	}
	st, err := os.Lstat(k.path)
	k.mu.Lock()
	defer k.mu.Unlock()
	if err != nil {
		k.have, k.key = false, ""
		return "", false
	}
	sig := sigOf(st)
	if k.have && sig == k.sig {
		return k.key, k.key != ""
	}
	key, reason := readKey(k.path, st)
	if reason != "" {
		log.Warnf("mios ai: proxy key %s ignored: %s", k.path, reason)
	}
	k.sig, k.have, k.key = sig, true, key
	return key, key != ""
}

func sigOf(st fs.FileInfo) keySig {
	s := keySig{modTime: st.ModTime(), size: st.Size(), mode: st.Mode()}
	if sys, ok := st.Sys().(*syscall.Stat_t); ok {
		s.uid = sys.Uid
		s.ino = uint64(sys.Ino)
	}
	return s
}

// readKey validates and reads the file; reason is non-empty when refused.
// The reason never contains the file's content.
func readKey(path string, st fs.FileInfo) (string, string) {
	if !st.Mode().IsRegular() {
		return "", "not a regular file"
	}
	if st.Mode().Perm()&0o077 != 0 {
		return "", fmt.Sprintf("mode %04o is readable or writable by group/others, want 0600", st.Mode().Perm())
	}
	if sys, ok := st.Sys().(*syscall.Stat_t); ok && int(sys.Uid) != os.Geteuid() {
		return "", fmt.Sprintf("owned by uid %d, want %d", sys.Uid, os.Geteuid())
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", "unreadable"
	}
	key := strings.TrimSpace(string(raw))
	if !keyRe.MatchString(key) {
		return "", "content is not 32-512 characters of [A-Za-z0-9_-]"
	}
	return key, ""
}
