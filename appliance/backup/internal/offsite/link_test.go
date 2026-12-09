package offsite

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/linkaccess"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
	"github.com/CybexBV/whombat/appliance/backup/pkg/restic"
	"github.com/CybexBV/whombat/contracts/go/device"
)

// fakeOps is the space at Whombat Link as a copy sees it: each copy answers the next of answers, clearing is recorded.
type fakeOps struct {
	answers []error
	copies  int
	clears  []state.PolicyKeep
	fulls   []bool
	clearOK bool
}

func (f *fakeOps) copy(context.Context, string) error {
	f.copies++
	if len(f.answers) == 0 {
		return nil
	}
	err := f.answers[0]
	f.answers = f.answers[1:]
	return err
}

func (f *fakeOps) clear(_ context.Context, keep state.PolicyKeep, full bool, now time.Time) *Clearing {
	f.clears = append(f.clears, keep)
	f.fulls = append(f.fulls, full)
	if !f.clearOK {
		return &Clearing{At: now, Error: "prune stopped"}
	}
	return &Clearing{At: now, OK: true}
}

func full() error {
	return &restic.Error{Args: []string{"copy"}, Code: 1, Kind: restic.ErrFull,
		Stderr: "Save(<data/ab>) returned error, retrying after 742ms: unexpected HTTP response (507): 507 Insufficient Storage"}
}

func stepOf(t *testing.T, err error) string {
	t.Helper()
	var oe *Error
	if !errors.As(err, &oe) {
		t.Fatalf("not a step: %v", err)
	}
	return oe.Step
}

// A full space (507) is cleared harder, once, as a full space (a prune that writes nothing), and the copy tried again:
// when that works the copy worked.
func TestFullSpaceClearsHarderAndTriesOnce(t *testing.T) {
	now := time.Date(2026, 12, 9, 4, 0, 0, 0, time.UTC)
	ops := &fakeOps{answers: []error{full()}, clearOK: true}
	cl, err := copyNewest(context.Background(), ops, "sn-new", now)
	if err != nil || ops.copies != 2 || !slices.Equal(ops.clears, []state.PolicyKeep{LinkKeepFull}) ||
		!slices.Equal(ops.fulls, []bool{true}) || cl == nil || !cl.OK {
		t.Fatalf("err %v, copies %d, clears %v (full %v), clearing %v", err, ops.copies, ops.clears, ops.fulls, cl)
	}
}

// fakePruner records restic's forgets and prunes at the space; forgetErr answers the first forget.
type fakePruner struct {
	calls     []string
	forgetErr error
}

func (f *fakePruner) ForgetSnapshotsRepacking(_ context.Context, ids []string, maxRepack int64) (string, error) {
	f.calls = append(f.calls, fmt.Sprintf("forget %v repack %d", ids, maxRepack))
	err := f.forgetErr
	f.forgetErr = nil
	return "", err
}

func (f *fakePruner) Prune(_ context.Context, maxRepack int64) (string, error) {
	f.calls = append(f.calls, fmt.Sprintf("prune repack %d", maxRepack))
	return "", nil
}

// A full space is pruned without writing anything again (restic can't write the repacked packs there), also when no
// backup goes (an interrupted copy's packs take room); otherwise the prune writes at most what the space has free, and
// when Link refuses even that it prunes once more writing nothing, so the forgotten backups' packs never stay.
func TestLinkPruneWritesNothingWhenFull(t *testing.T) {
	ctx := context.Background()
	const free = 5_000_000_000
	for _, tc := range []struct {
		name      string
		ids       []string
		full      bool
		forgetErr error
		want      []string
		fails     bool
	}{
		{"full", []string{"a", "b"}, true, nil, []string{"forget [a b] repack 0"}, false},
		{"full, nothing to forget", nil, true, nil, []string{"prune repack 0"}, false},
		{"daily", []string{"a"}, false, nil, []string{"forget [a] repack 5000000000"}, false},
		{"daily, nothing to forget", nil, false, nil, nil, false},
		{"daily, refused for room", []string{"a"}, false, full(),
			[]string{"forget [a] repack 5000000000", "prune repack 0"}, false},
		{"daily, another failure", []string{"a"}, false, errors.New("restic forget: exit 1"),
			[]string{"forget [a] repack 5000000000"}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &fakePruner{forgetErr: tc.forgetErr}
			err := pruneLink(ctx, p, tc.ids, tc.full, free)
			if (err != nil) != tc.fails || !slices.Equal(p.calls, tc.want) {
				t.Fatalf("err %v, calls %q", err, p.calls)
			}
		})
	}
}

// Still full after clearing harder is the step `full`, said once; the copy isn't tried a third time.
func TestStillFullIsTheStepFull(t *testing.T) {
	now := time.Date(2026, 12, 9, 4, 0, 0, 0, time.UTC)
	ops := &fakeOps{answers: []error{full(), full()}, clearOK: true}
	_, err := copyNewest(context.Background(), ops, "sn-new", now)
	if stepOf(t, err) != StepFull || ops.copies != 2 {
		t.Fatalf("err %v after %d copies", err, ops.copies)
	}
	ops = &fakeOps{answers: []error{full()}, clearOK: false}
	if _, err := copyNewest(context.Background(), ops, "sn-new", now); stepOf(t, err) != StepFull || ops.copies != 1 {
		t.Fatalf("a clearing that failed: %v after %d copies", err, ops.copies)
	}
}

// A refusal (403: Link Backup ended and the space only reads, or the token was taken back) is Link's step, not a key's;
// a plain copy that works clears nothing.
func TestRefusedIsLinksStep(t *testing.T) {
	now := time.Date(2026, 12, 9, 4, 0, 0, 0, time.UTC)
	forbidden := &restic.Error{Args: []string{"copy"}, Code: 1, Kind: restic.ErrForbidden,
		Stderr: "unexpected HTTP response (403): 403 Forbidden"}
	ops := &fakeOps{answers: []error{forbidden}}
	if _, err := copyNewest(context.Background(), ops, "sn-new", now); stepOf(t, err) != StepLink || len(ops.clears) != 0 {
		t.Fatalf("err %v, clears %v", err, ops.clears)
	}
	ops = &fakeOps{}
	if cl, err := copyNewest(context.Background(), ops, "sn-new", now); err != nil || cl != nil || len(ops.clears) != 0 {
		t.Fatalf("a copy that worked: %v %v %v", err, cl, ops.clears)
	}
}

// The keep at Link is 7 daily, 4 weekly, 6 monthly; clearing never takes the newest backup, even with a keep that
// keeps nothing.
func TestLinkKeepNeverDropsTheNewest(t *testing.T) {
	now := time.Date(2026, 12, 9, 4, 0, 0, 0, time.UTC)
	var own []restic.Snapshot
	for d := range 400 {
		own = append(own, snap(fmt.Sprint(d), "box", now.Add(-time.Duration(d)*24*time.Hour)))
	}
	drop := linkDrop(own, LinkKeep, now)
	kept := len(own) - len(drop)
	if slices.Contains(drop, "sn-0") || kept < 7 || kept > 7+4+6 {
		t.Fatalf("kept %d, dropped the newest: %v", kept, slices.Contains(drop, "sn-0"))
	}
	if drop := linkDrop(own, state.PolicyKeep{}, now); slices.Contains(drop, "sn-0") || len(drop) != len(own)-1 {
		t.Fatalf("a keep of nothing: %d dropped", len(drop))
	}
	harder := linkDrop(own, LinkKeepFull, now)
	if kept := len(own) - len(harder); kept < 3 || kept > 3+2+2 || len(harder) <= len(drop) {
		t.Fatalf("harder kept %d", kept)
	}
}

// What restic writes to Link fits under control's limit for one object (Cloudflare in front of control refuses bodies
// over 100 MB): a pack is at most the pack size, restic's largest chunk (8 MiB) and its header.
func TestLinkPacksFitTheObjectLimit(t *testing.T) {
	const largestChunk, header = 8 << 20, 1 << 20
	if pack := state.RemotePackSizeMB<<20 + largestChunk + header; pack > device.LinkBackupObjectMaxBytes {
		t.Fatalf("a pack of up to %d bytes, Link takes %d", pack, device.LinkBackupObjectMaxBytes)
	}
}

// A copy to Link runs at most once a day for a new backup.
func TestLinkOnceADay(t *testing.T) {
	now := time.Date(2026, 12, 9, 4, 0, 0, 0, time.UTC)
	if !linkDue(&Status{}, now) {
		t.Fatal("the first copy waits")
	}
	if linkDue(&Status{LastCopy: &Copied{At: now.Add(-3 * time.Hour)}}, now) {
		t.Fatal("a second copy the same day")
	}
	if !linkDue(&Status{LastCopy: &Copied{At: now.Add(-LinkEvery)}}, now) {
		t.Fatal("the next day's copy waits")
	}
	if !linkDue(&Status{LastCopy: &Copied{At: now.Add(48 * time.Hour)}}, now) {
		t.Fatal("a clock that went back holds the copy up")
	}
}

func linkConfig(t *testing.T) *state.Config {
	t.Helper()
	c := &state.Config{ApplianceID: "apl-link", Persist: t.TempDir(), RuntimeUID: -1, ManagerUID: -1, BackupUID: -1}
	c.Defaults()
	if err := state.SaveDestination(c, &state.Destination{Kind: state.KindLocal, Repository: "/srv/main", Generation: 1}); err != nil {
		t.Fatal(err)
	}
	if err := c.WriteSecret(state.SecretRepositoryPassword, "pw"); err != nil {
		t.Fatal(err)
	}
	return c
}

func withAccess(t *testing.T, a *linkaccess.Access, err error) *int {
	t.Helper()
	calls := 0
	old := LinkAccess
	LinkAccess = func(context.Context, *state.Config) (*linkaccess.Access, error) { calls++; return a, err }
	t.Cleanup(func() { LinkAccess = old })
	return &calls
}

func access(readOnly bool) *linkaccess.Access {
	return &device.BackupAccessResponse{Repo: device.BackupAccessResponseRepo{ID: "lbr_0123456789abcdefghijklmnop",
		URL: "https://api.example.com/v1/link-backup/r/lbr_0123456789abcdefghijklmnop/"}, User: "lbr_0123456789abcdefghijklmnop",
		Token: "tok_tok_tok_tok_tok_tok_tok_tok_tok_tok_tok", ExpiresAt: time.Now().Add(24 * time.Hour).Unix(),
		ReadOnly: readOnly, QuotaBytes: 50_000_000_000}
}

// Setting Whombat Link up asks for access first: Link or Link Backup off, a space that only reads, or Link out of reach
// each say their step, and nothing is kept.
func TestSetLinkRefusals(t *testing.T) {
	for _, tc := range []struct {
		name string
		a    *linkaccess.Access
		err  error
		step string
	}{
		{"off", nil, fmt.Errorf("%w (link_backup_off)", linkaccess.ErrOff), StepLink},
		{"read-only", access(true), nil, StepLink},
		{"unreachable", nil, fmt.Errorf("%w (control_unreachable)", linkaccess.ErrUnreachable), StepReach},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := linkConfig(t)
			withAccess(t, tc.a, tc.err)
			_, err := Set(context.Background(), c, Request{Provider: ProviderLink})
			if stepOf(t, err) != tc.step {
				t.Fatalf("step of %v", err)
			}
			if p, _ := Load(c); p != nil {
				t.Fatalf("a place was kept: %+v", p)
			}
		})
	}
	c := linkConfig(t)
	if _, err := Set(context.Background(), c, Request{Provider: ProviderLink, S3SecretAccessKey: "x"}); err == nil {
		t.Fatal("a key for Whombat Link was taken")
	}
}

// A copy to a space that turned read-only stops before writing and says Link's step; the place stays, and it names no
// secret in its document or its kit section.
func TestCopyToReadOnlyLinkStops(t *testing.T) {
	c := linkConfig(t)
	p := &Place{Provider: ProviderLink, Repository: "rest:https://api.example.com/v1/link-backup/r/lbr_0123456789abcdefghijklmnop/",
		SpaceID: "lbr_0123456789abcdefghijklmnop", RepositoryID: "repo1", Generation: 1, ConfiguredAt: time.Now().UTC()}
	if err := state.WriteJSON(path(c), p, 0o600); err != nil {
		t.Fatal(err)
	}
	withAccess(t, access(true), nil)
	_, err := Copy(context.Background(), c, nil)
	if stepOf(t, err) != StepLink {
		t.Fatalf("%v", err)
	}
	d := Doc(c)
	if d.State != StateFailing || d.LastFailure == nil || d.LastFailure.Step != StepLink || d.Display != LinkDisplay ||
		d.Provider != ProviderLink || d.Repository != p.Repository {
		t.Fatalf("doc %+v", d)
	}
	k := KitSection(c)
	if k == nil || k.Provider != ProviderLink || k.Repository != p.Repository || k.S3SecretAccessKey != "" {
		t.Fatalf("kit %+v", k)
	}
}
