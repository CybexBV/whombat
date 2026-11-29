package update

import (
	"testing"
	"time"
)

// When to update (Whombat update-window.md): which moments the owner's hours hold, and when they open next.

func at(t *testing.T, s string) time.Time {
	t.Helper()
	v, err := time.Parse(time.RFC3339, s)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestWindowOpenAt(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		w    Window
		now  string
		open bool
		next string
	}{
		{"any time", Window{AnyTime: true, Start: 3, End: 6, TimeZone: "UTC"}, "2026-11-29T12:00:00Z", true, ""},
		{"inside", Window{Start: 3, End: 6, TimeZone: "UTC"}, "2026-11-29T03:00:00Z", true, ""},
		{"the last minute inside", Window{Start: 3, End: 6, TimeZone: "UTC"}, "2026-11-29T05:59:59Z", true, ""},
		{"at its end", Window{Start: 3, End: 6, TimeZone: "UTC"}, "2026-11-29T06:00:00Z", false, "2026-11-30T03:00:00Z"},
		{"before it, the same day", Window{Start: 3, End: 6, TimeZone: "UTC"}, "2026-11-29T01:30:00Z", false, "2026-11-29T03:00:00Z"},
		{"across midnight, late", Window{Start: 22, End: 2, TimeZone: "UTC"}, "2026-11-29T23:00:00Z", true, ""},
		{"across midnight, early", Window{Start: 22, End: 2, TimeZone: "UTC"}, "2026-11-30T01:59:00Z", true, ""},
		{"across midnight, after it", Window{Start: 22, End: 2, TimeZone: "UTC"}, "2026-11-30T02:00:00Z", false, "2026-11-30T22:00:00Z"},
		// 03:00 in Amsterdam is 02:00 UTC in winter.
		{"in the Whombat's zone", Window{Start: 3, End: 6, TimeZone: "Europe/Amsterdam"}, "2026-11-29T02:30:00Z", true, ""},
		{"in the Whombat's zone, before", Window{Start: 3, End: 6, TimeZone: "Europe/Amsterdam"}, "2026-11-29T01:30:00Z", false, "2026-11-29T02:00:00Z"},
		{"a zone it doesn't know counts in UTC", Window{Start: 3, End: 6, TimeZone: "Mars/Olympus_Mons"}, "2026-11-29T02:30:00Z", false, "2026-11-29T03:00:00Z"},
		// 29 March 2026: Amsterdam's clocks go from 02:00 to 03:00. A window from 02:00 opens when the clocks go on.
		{"the hour the clocks skip", Window{Start: 2, End: 5, TimeZone: "Europe/Amsterdam"}, "2026-03-28T23:30:00Z", false, "2026-03-29T01:00:00Z"},
		{"right after the skip", Window{Start: 2, End: 5, TimeZone: "Europe/Amsterdam"}, "2026-03-29T01:00:00Z", true, ""},
		{"spring forward, after it", Window{Start: 3, End: 6, TimeZone: "Europe/Amsterdam"}, "2026-03-28T22:00:00Z", false, "2026-03-29T01:00:00Z"},
		// 25 October 2026: Amsterdam's clocks go from 03:00 back to 02:00; the window opens at the first 01:00.
		{"fall back", Window{Start: 1, End: 2, TimeZone: "Europe/Amsterdam"}, "2026-10-24T22:00:00Z", false, "2026-10-24T23:00:00Z"},
		{"the hour told twice", Window{Start: 2, End: 3, TimeZone: "Europe/Amsterdam"}, "2026-10-25T01:30:00Z", true, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			open, next := tc.w.openAt(at(t, tc.now))
			if open != tc.open {
				t.Fatalf("open %v, want %v", open, tc.open)
			}
			if tc.next == "" {
				if !next.IsZero() {
					t.Fatalf("next %s, want none", next)
				}
				return
			}
			if !next.Equal(at(t, tc.next)) {
				t.Fatalf("next %s, want %s", next.UTC().Format(time.RFC3339), tc.next)
			}
			if o, _ := tc.w.openAt(next); !o {
				t.Fatalf("not open at its opening %s", next.UTC().Format(time.RFC3339))
			}
		})
	}
}

func TestParseHour(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]int{"00:00": 0, "03:00": 3, "23:00": 23} {
		if h, err := ParseHour(in); err != nil || h != want || FormatHour(h) != in {
			t.Fatalf("%s: %d %v", in, h, err)
		}
	}
	for _, in := range []string{"24:00", "3:00", "03:30", "", "ab:00"} {
		if _, err := ParseHour(in); err == nil {
			t.Fatalf("%q taken", in)
		}
	}
}
