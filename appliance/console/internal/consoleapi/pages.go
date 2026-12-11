package consoleapi

// Remembered last page per screen across kiosk restarts and reboots: the kiosk wipes its Chromium profile on every
// start, so the console server keeps a tiny map of screen key ("box", or an output's key) -> last chosen page id in
// its own state directory (`--pages-file`) and returns it in GET /api/state.

import (
	"encoding/json"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sync"

	"github.com/CybexBV/whombat/appliance/console/internal/web"
)

const maxRememberedScreens = 16

var (
	screenKeyRe = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,64}$`)
	pageIDRe    = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

type pageStore struct {
	mu    sync.Mutex
	path  string
	pages map[string]string
}

func newPageStore(path string) *pageStore {
	ps := &pageStore{path: path, pages: map[string]string{}}
	if path != "" {
		ps.load()
	}
	return ps
}

func (p *pageStore) load() {
	b, err := os.ReadFile(p.path)
	if err != nil {
		return
	}
	var raw map[string]string
	if err := json.Unmarshal(b, &raw); err != nil {
		return
	}
	for k, v := range raw {
		if len(p.pages) >= maxRememberedScreens {
			break
		}
		if screenKeyRe.MatchString(k) && pageIDRe.MatchString(v) {
			p.pages[k] = v
		}
	}
}

func (p *pageStore) snapshot() map[string]string {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.pages) == 0 {
		return nil
	}
	out := make(map[string]string, len(p.pages))
	maps.Copy(out, p.pages)
	return out
}

func (p *pageStore) set(screen, pageID string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.pages[screen] == pageID {
		return nil
	}
	if _, exists := p.pages[screen]; !exists && len(p.pages) >= maxRememberedScreens {
		return nil
	}
	if p.path == "" {
		p.pages[screen] = pageID
		return nil
	}
	// Persist a candidate map first so disk errors never leave memory claiming a page was saved.
	candidate := make(map[string]string, len(p.pages)+1)
	maps.Copy(candidate, p.pages)
	candidate[screen] = pageID
	b, err := json.Marshal(candidate)
	if err != nil {
		return err
	}
	b = append(b, '\n')
	dir := filepath.Dir(p.path)
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(p.path)+".tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if err = tmp.Chmod(0o600); err == nil {
		_, err = tmp.Write(b)
	}
	if err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, p.path); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if df, derr := os.Open(dir); derr == nil {
		_ = df.Sync()
		_ = df.Close()
	}
	p.pages[screen] = pageID
	return nil
}

func (s *Server) pageRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/api/screen/page", func(w http.ResponseWriter, r *http.Request) {
		if !web.Method(w, r, http.MethodPost) {
			return
		}
		var in struct {
			Screen string `json:"screen"`
			PageID string `json:"pageId"`
		}
		if !web.DecodeJSON(w, r, &in) {
			return
		}
		if !screenKeyRe.MatchString(in.Screen) || !pageIDRe.MatchString(in.PageID) {
			web.Error(w, http.StatusBadRequest, "bad_request")
			return
		}
		if err := s.pages.set(in.Screen, in.PageID); err != nil {
			web.Error(w, http.StatusInternalServerError, "failed")
			return
		}
		web.JSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
}
