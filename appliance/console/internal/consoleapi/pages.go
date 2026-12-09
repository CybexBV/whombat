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
	p.pages[screen] = pageID
	if p.path == "" {
		return nil
	}
	b, err := json.Marshal(p.pages)
	if err != nil {
		return err
	}
	b = append(b, '\n')
	tmp := filepath.Join(filepath.Dir(p.path), "."+filepath.Base(p.path)+".tmp")
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, p.path)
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
		if s.pages == nil {
			s.pages = newPageStore("")
		}
		if err := s.pages.set(in.Screen, in.PageID); err != nil {
			web.Error(w, http.StatusInternalServerError, "failed")
			return
		}
		web.JSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
}
