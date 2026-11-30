package update

import (
	"errors"
	"fmt"
	"strconv"
	"time"
	_ "time/tzdata" // the burrow's time zone, whatever the image's /etc holds
)

// The owner's “When to update” (Whombat update-window.md): any time, or every update waits for the hours the owner
// chose, counted in the Whombat's own time zone. The manager keeps it in its update journal and enforces it, like Ask
// before updating, so whatever is assigned or offered waits for those hours.

// Window is the owner's choice. AnyTime is the default; Start and End (whole hours, 0–23) stay while it is on, so the
// app can offer them again. The window may cross midnight (22 to 2 is four hours); Start and End are never the same.
type Window struct {
	AnyTime  bool   `json:"anyTime"`
	Start    int    `json:"start"`
	End      int    `json:"end"`
	TimeZone string `json:"timeZone"`
}

// DefaultWindow is what a box that never chose has: any time, with the hours the app suggests first.
var DefaultWindow = Window{AnyTime: true, Start: 3, End: 6, TimeZone: "UTC"}

// ErrBadWindow: the hours can't make a window.
var ErrBadWindow = errors.New("the window's start and end must be different whole hours")

// WindowOf is the owner's window as the journal keeps it, or the default.
func WindowOf(st *State) Window {
	if st.Window == nil {
		return DefaultWindow
	}
	return *st.Window
}

// ParseHour reads "HH:00".
func ParseHour(s string) (int, error) {
	if len(s) != 5 || s[2:] != ":00" {
		return 0, fmt.Errorf("%w: %q", ErrBadWindow, s)
	}
	h, err := strconv.Atoi(s[:2])
	if err != nil || h < 0 || h > 23 {
		return 0, fmt.Errorf("%w: %q", ErrBadWindow, s)
	}
	return h, nil
}

// FormatHour writes "HH:00".
func FormatHour(h int) string { return fmt.Sprintf("%02d:00", h) }

// location is the window's time zone; one this manager doesn't know counts in UTC, as the host's measurements do.
func (w Window) location() *time.Location {
	if w.TimeZone == "" {
		return time.UTC
	}
	loc, err := time.LoadLocation(w.TimeZone)
	if err != nil {
		return time.UTC
	}
	return loc
}

// openAt reports whether updates may install at now and, when they may not, when the window opens next.
func (w Window) openAt(now time.Time) (bool, time.Time) {
	if w.AnyTime || w.Start == w.End {
		return true, time.Time{}
	}
	loc := w.location()
	local := now.In(loc)
	if w.hourOpen(local.Hour()) {
		return true, time.Time{}
	}
	return false, w.nextOpening(local, loc)
}

// hourOpen reports whether the window holds the wall-clock hour h.
func (w Window) hourOpen(h int) bool {
	if w.Start < w.End {
		return h >= w.Start && h < w.End
	}
	return h >= w.Start || h < w.End
}

// nextOpening is the first moment after local whose wall clock reads Start:00. On a day the clocks skip that hour, the
// window opens when the clocks go on, if that is still inside it, or else the next day.
func (w Window) nextOpening(local time.Time, loc *time.Location) time.Time {
	y, m, d := local.Date()
	for i := 0; i < 3; i++ {
		at := time.Date(y, m, d+i, w.Start, 0, 0, 0, loc)
		if at.After(local) && w.hourOpen(at.In(loc).Hour()) {
			return at
		}
	}
	return time.Date(y, m, d+3, w.Start, 0, 0, 0, loc)
}

// SetWindow keeps the owner's “When to update” (the runtime, for the owner). An update waiting for the window goes
// ahead at its next step once the new hours are open; one already installing finishes.
func (e *Engine) SetWindow(w Window) (Window, error) {
	if w.Start < 0 || w.Start > 23 || w.End < 0 || w.End > 23 || w.Start == w.End {
		return Window{}, ErrBadWindow
	}
	if w.TimeZone == "" {
		w.TimeZone = "UTC"
	}
	return retry(func() (Window, error) { return w, e.setWindow(w) })
}

func (e *Engine) setWindow(w Window) error {
	st, err := e.Load()
	if err != nil {
		return err
	}
	if st.Window != nil && *st.Window == w {
		return nil
	}
	st.Window = &w
	note := "when to update: any time"
	if !w.AnyTime {
		note = fmt.Sprintf("when to update: %s–%s %s", FormatHour(w.Start), FormatHour(w.End), w.TimeZone)
	}
	return e.persist(st, st.Phase, note)
}

// ownerWindowShut reports whether the owner's window keeps the candidate waiting at `at`, and when it opens. “Update
// now” (WindowSkip) lets the one release it was given for through.
func (e *Engine) ownerWindowShut(st *State, at time.Time) (bool, time.Time) {
	if st.WindowSkip != "" && st.Candidate != nil && st.WindowSkip == st.Candidate.Tuple.ReleaseID {
		return false, time.Time{}
	}
	open, next := WindowOf(st).openAt(at)
	return !open, next
}

// windowUntil is when a candidate waiting for a window installs at the earliest: the first moment both the
// assignment's notBefore and the owner's hours allow (a rollout starting at noon waits for hours that open at night).
func (e *Engine) windowUntil(st *State) time.Time {
	c := st.Candidate
	if c == nil {
		return time.Time{}
	}
	now := e.now()
	at := now
	if nb := time.Unix(c.NotBefore, 0); now.Before(nb) {
		at = nb
	}
	if skip := st.WindowSkip != "" && st.WindowSkip == c.Tuple.ReleaseID; !skip {
		if open, next := WindowOf(st).openAt(at); !open {
			return next
		}
	}
	if at.Equal(now) {
		return time.Time{}
	}
	return at
}
