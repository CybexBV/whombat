package consoleapi

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/console/internal/screen"
	"github.com/CybexBV/whombat/appliance/console/internal/source"
)

func TestRememberedPagesPersistAcrossRestart(t *testing.T) {
	f := newFixture(t)
	pagesPath := filepath.Join(f.dir, "pages.json")
	f.srv.WithPagesFile(pagesPath)
	f.writeState(t, `{"v":1,"state":"claimed","url":"https://app.whombat.com/claim"}`)

	if st := f.get(t); st["pages"] != nil {
		t.Fatalf("expected no pages before save: %v", st["pages"])
	}
	if code, _ := f.do("POST", "/api/screen/page", `{"screen":"box","pageId":"p_n3"}`); code != http.StatusOK {
		t.Fatalf("save page: %d", code)
	}
	if code, _ := f.do("POST", "/api/screen/page", `{"screen":"HDMI-A-1","pageId":"p_2"}`); code != http.StatusOK {
		t.Fatalf("save monitor page: %d", code)
	}
	// Invalid screen keys or page ids are rejected without writing.
	for _, body := range []string{`{"screen":"","pageId":"p_1"}`, `{"screen":"../bad","pageId":"p_1"}`, `{"screen":"box","pageId":"p 1"}`} {
		if w := f.raw("POST", "/api/screen/page", body); w.Code != http.StatusBadRequest {
			t.Fatalf("%s: got %d", body, w.Code)
		}
	}

	// A new server reading the same file starts with the remembered pages.
	srv2 := New(func() screen.Screen { return source.Load(f.state) }, nil, func() time.Time { return now }).WithPagesFile(pagesPath)
	st := srv2.State(t.Context())
	if st.Pages["box"] != "p_n3" || st.Pages["HDMI-A-1"] != "p_2" {
		t.Fatalf("reloaded pages: %+v", st.Pages)
	}

	// Corrupt file starts cleanly empty instead of failing.
	if err := os.WriteFile(pagesPath, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	srv3 := New(func() screen.Screen { return source.Load(f.state) }, nil, func() time.Time { return now }).WithPagesFile(pagesPath)
	if len(srv3.State(t.Context()).Pages) != 0 {
		t.Fatalf("corrupt file should yield empty map: %+v", srv3.State(t.Context()).Pages)
	}
}
