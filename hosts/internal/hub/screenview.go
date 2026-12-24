package hub

import (
	"context"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"rackoon/internal/hub/model"
	"rackoon/internal/hub/store"
	"rackoon/internal/proto"
)

// A view is a person watching one thing on a Mac's screen for a few minutes:
// the Whombat server repeats the same looks every few seconds and names the
// view they belong to in X-Whombat-View. Audited one by one, a single view
// would fill the log with a row per look for a year, so the log says when it
// began and, once it is over, how long it was and how many looks it took.
// Only steps that look can belong to one: a step that changes something on
// the Mac, or didn't work, always has a row of its own.

const (
	// screenViewQuiet without a look ends a view.
	screenViewQuiet = time.Minute
	// screenViewMax is the longest one row speaks for: a longer view goes on
	// as a new one.
	screenViewMax = 10 * time.Minute
)

type screenViews struct {
	mu    sync.Mutex
	open  map[string]*screenView
	quiet time.Duration // screenViewQuiet; tests shorten it
}

type screenView struct {
	started store.AuditRecord // its first row: who, where and which app
	began   time.Time
	touched time.Time
	looks   map[string]int // by op
	timer   *time.Timer
}

// screenViewOf is the view a step belongs to, "" for none: only a step that
// looks can, and only with an id the log could hold.
func screenViewOf(r *http.Request, op string) string {
	id := r.Header.Get(HeaderView)
	if id == "" || len(id) > 64 || !slices.Contains(screenReads, op) || strings.IndexFunc(id, func(c rune) bool {
		return !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-')
	}) >= 0 {
		return ""
	}
	return id
}

// auditView counts a look that worked in its view and answers the id of the
// row that says it began.
func (h *Hub) auditView(r *http.Request, p *principal, server, id string, body screenBody) string {
	key := p.key() + "|" + server + "|" + id
	h.views.mu.Lock()
	defer h.views.mu.Unlock()
	quiet := h.views.quiet
	if quiet <= 0 {
		quiet = screenViewQuiet
	}
	v := h.views.open[key]
	if v != nil && time.Since(v.began) >= screenViewMax {
		h.endViewLocked(key, v)
		v = nil
	}
	if v == nil {
		details := map[string]string{"view": "began"}
		if body.App != "" {
			details["app"] = cleanText(body.App, 200)
		}
		rec := store.AuditRecord{ID: newID("au_"), At: h.now(), Event: "screen.view", Outcome: "ok", User: p.user.Username,
			Role: p.user.Role, ClientIP: clientIP(r), UserAgent: cleanText(r.UserAgent(), 256), Server: server,
			Guest: model.HostGuestID, Platform: proto.PlatformHost, Details: details}
		_, _ = h.audit(context.WithoutCancel(r.Context()), rec)
		v = &screenView{started: rec, began: time.Now(), looks: map[string]int{}}
		v.timer = time.AfterFunc(quiet, func() { h.quietView(key, v, quiet) })
		if h.views.open == nil {
			h.views.open = map[string]*screenView{}
		}
		h.views.open[key] = v
	}
	v.looks[body.Op]++
	v.touched = time.Now()
	return v.started.ID
}

// quietView ends v when nothing looked for a while, or waits on.
func (h *Hub) quietView(key string, v *screenView, quiet time.Duration) {
	h.views.mu.Lock()
	defer h.views.mu.Unlock()
	if h.views.open[key] != v {
		return
	}
	if left := quiet - time.Since(v.touched); left > 0 {
		v.timer.Reset(left)
		return
	}
	h.endViewLocked(key, v)
}

// endViewLocked writes the row that says how long the view was and how many
// looks it took. The caller holds h.views.mu.
func (h *Hub) endViewLocked(key string, v *screenView) {
	v.timer.Stop()
	delete(h.views.open, key)
	rec := v.started
	took := float64(int64(v.touched.Sub(v.began).Seconds()*10)) / 10
	rec.ID, rec.At, rec.DurationS = newID("au_"), h.now(), &took
	rec.Details = map[string]string{"view": "ended", "began_id": v.started.ID}
	if app := v.started.Details["app"]; app != "" {
		rec.Details["app"] = app
	}
	for op, n := range v.looks {
		rec.Details[op] = strconv.Itoa(n)
	}
	h.auditSystem(context.Background(), rec)
}

// endViews ends every view, for a hub that stops.
func (h *Hub) endViews() {
	h.views.mu.Lock()
	defer h.views.mu.Unlock()
	for key, v := range h.views.open {
		h.endViewLocked(key, v)
	}
}
