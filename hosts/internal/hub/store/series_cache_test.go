package store

import (
	"testing"
)

// A batch that fails after creating a new series must leave the series cache
// untouched: the rolled-back id is free again, and a later series that takes
// it must not share its history with the first one.
func TestFailedInsertDoesNotCacheRolledBackSeries(t *testing.T) {
	s := openTest(t)
	// Fail on a marker value, after "a.new" (sorted first) got its series row.
	if _, err := s.w.ExecContext(ctx, `CREATE TRIGGER fail_marker BEFORE INSERT ON metrics_raw
		WHEN NEW.value = 666 BEGIN SELECT RAISE(ABORT, 'boom'); END`); err != nil {
		t.Fatal(err)
	}
	for name, insert := range map[string]func(values map[string]float64) error{
		"InsertSamples": func(v map[string]float64) error {
			_, _, err := s.InsertSamples(ctx, "srv-1", []Sample{{TS: 100, Values: v}})
			return err
		},
		"InsertMany": func(v map[string]float64) error {
			_, err := s.InsertMany(ctx, map[string][]Sample{"srv-1": {{TS: 100, Values: v}}})
			return err
		},
	} {
		if err := insert(map[string]float64{"a.new": 1, "b.fail": 666}); err == nil {
			t.Fatalf("%s: the marker value did not fail the batch", name)
		}
		s.seriesMu.Lock()
		cached := len(s.seriesID)
		s.seriesMu.Unlock()
		if cached != 0 {
			t.Fatalf("%s: %d series cached from a rolled-back batch", name, cached)
		}
	}
	if _, err := s.w.ExecContext(ctx, `DROP TRIGGER fail_marker`); err != nil {
		t.Fatal(err)
	}

	// Another server's series now takes the freed id; then the first one is
	// created again and must get an id of its own.
	if _, _, err := s.InsertSamples(ctx, "srv-2", []Sample{{TS: 100, Values: map[string]float64{"other": 2}}}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.InsertSamples(ctx, "srv-1", []Sample{{TS: 200, Values: map[string]float64{"a.new": 3}}}); err != nil {
		t.Fatal(err)
	}
	one, err := s.SeriesNames(ctx, "srv-1")
	if err != nil {
		t.Fatal(err)
	}
	two, err := s.SeriesNames(ctx, "srv-2")
	if err != nil {
		t.Fatal(err)
	}
	if one["a.new"] == 0 || one["a.new"] == two["other"] {
		t.Fatalf("series ids mixed: srv-1 a.new=%d, srv-2 other=%d", one["a.new"], two["other"])
	}
	var n int
	if err := s.r.QueryRowContext(ctx, `SELECT COUNT(*) FROM metrics_raw WHERE series_id = ?`, two["other"]).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("srv-2's series has %d samples, want 1", n)
	}
	// Committed series are cached.
	s.seriesMu.Lock()
	got := s.seriesID[seriesKey{"srv-1", "a.new"}]
	s.seriesMu.Unlock()
	if got != one["a.new"] {
		t.Fatalf("cached id %d, stored id %d", got, one["a.new"])
	}
}
