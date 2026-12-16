package offsite

// Whombat Link as the second place (Link Backup, Whombat link-per-account.md; offsite-copy.md): the copy goes to the
// account's space at Whombat Link, a restic repository served over restic's REST protocol by control, with no keys to
// type. Each run asks the manager for access (a token for 24 hours that writes only this box's space), so nothing
// secret is kept on the box. The space is paid for by the account and has a quota, so the copy is lighter than a
// bucket's: only the newest backup, at most once a day, and a keep of its own (7 daily, 4 weekly, 6 monthly). When the
// space is full the copy clears harder (3, 2, 2), with a prune that writes nothing again, and tries once more; it never
// removes the newest backup there. While Link holds new copies (the account's live copies and the removed ones it keeps
// 30 days come near twice the space) nothing is cleared: what clearing removes would only join what Link keeps. A copy
// is still tried, since a day's backup often fits in what is left; only one Link refuses as full waits (`held`).

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sort"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/linkaccess"
	"github.com/CybexBV/whombat/appliance/backup/internal/listing"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
	"github.com/CybexBV/whombat/appliance/backup/pkg/manifest"
	"github.com/CybexBV/whombat/appliance/backup/pkg/restic"
)

// ProviderLink is Whombat Link's Link Backup as the second place.
const ProviderLink = "link"

// LinkDisplay is the place for people.
const LinkDisplay = "Whombat Link"

// LinkEvery is how often the newest backup is copied to Whombat Link at most (once a day, a little early so a nightly
// backup that runs a few minutes earlier than yesterday's still goes).
const LinkEvery = 23 * time.Hour

// LinkKeep is how many backups stay at Whombat Link: one a day for 7 days, one a week for 4 weeks, one a month for 6
// months. LinkKeepFull is the keep when the space is full.
var (
	LinkKeep     = state.PolicyKeep{DailyDays: 7, WeeklyWeeks: 4, MonthlyMonths: 6}
	LinkKeepFull = state.PolicyKeep{DailyDays: 3, WeeklyWeeks: 2, MonthlyMonths: 2}
)

// LinkAccess asks the manager for access to this box's space (tests replace it).
var LinkAccess = func(ctx context.Context, c *state.Config) (*linkaccess.Access, error) {
	return linkaccess.Client{Socket: c.ManagerSocket}.Get(ctx)
}

// IsLink: the place is Whombat Link.
func (p *Place) IsLink() bool { return p != nil && p.Provider == ProviderLink }

// linkTarget is the copy's repository at Whombat Link with this run's token (in restic's environment only).
func linkTarget(c *state.Config, a *linkaccess.Access) (restic.Repo, error) {
	repo, err := linkaccess.RepoURL(a, a.Repo.URL)
	if err != nil {
		return restic.Repo{}, err
	}
	r := restic.Repo{Binary: c.Restic, Repository: repo, URLSecret: a.Token, PasswordFile: c.RepositoryPasswordPath(),
		CacheDir: c.CacheDir(), RetryLock: c.RetryLock, PackSizeMB: state.RemotePackSizeMB}
	if c.NoCache {
		r.CacheDir, r.NoCache = "", true
	}
	return r, nil
}

// linkAccessErr says why access wasn't given, as the step the person reads.
func linkAccessErr(err error) *Error {
	if errors.Is(err, linkaccess.ErrUnreachable) {
		return stepErr(StepReach, err)
	}
	return stepErr(StepLink, err)
}

// heldUntil is when Whombat Link takes new copies again while it holds them (the account's live copies and the removed
// ones it keeps 30 days fill twice the space, so every upload is refused); nil when it doesn't.
func heldUntil(a *linkaccess.Access, now time.Time) *time.Time {
	if a == nil || a.HeldUntil == nil {
		return nil
	}
	t := time.Unix(*a.HeldUntil, 0).UTC()
	if !now.Before(t) {
		return nil
	}
	return &t
}

// heldErr is the step `held`: Link refused the copy (err), and new copies wait until then.
func heldErr(until time.Time, err error) *Error {
	return stepErr(StepHeld, fmt.Errorf("%w; Whombat Link holds new copies until %s", err, until.Format(time.RFC3339)))
}

// accessForWriting asks for access and refuses a space that only reads now (Link Backup or Link ended).
func accessForWriting(ctx context.Context, c *state.Config) (*linkaccess.Access, error) {
	a, err := LinkAccess(ctx, c)
	if err != nil {
		return nil, linkAccessErr(err)
	}
	if a.ReadOnly {
		return nil, stepErr(StepLink, errors.New("Link Backup ended: the space at Whombat Link only reads now"))
	}
	return a, nil
}

// setLink makes Whombat Link the second place: access first, then mainFirst (when given), then the space's repository
// opened with this box's password or made with the main repository's chunker parameters. The main place must be set by
// then (the API's mainFirst gives a box without one its own disk).
func setLink(ctx context.Context, c *state.Config, mainFirst func(context.Context) error) (*Place, error) {
	a, err := accessForWriting(ctx, c)
	if err != nil {
		return nil, err
	}
	if mainFirst != nil {
		if err := mainFirst(ctx); err != nil {
			return nil, err
		}
	}
	if c.RepositoryPasswordPath() == "" {
		return nil, errors.New("the repository password is missing on this appliance")
	}
	main, err := state.LoadDestination(c)
	if err != nil {
		return nil, err
	}
	if main == nil {
		return nil, &InputError{"backups aren't set up yet: choose where they go first"}
	}
	place := &Place{Provider: ProviderLink, Repository: linkaccess.Plain(a.Repo.URL), SpaceID: a.Repo.ID,
		ConfiguredAt: time.Now().UTC(), Generation: 1}
	if old, _ := Load(c); old != nil {
		place.Generation = old.Generation + 1
	}
	if main.LinkSpace != "" && main.Repository == place.Repository {
		return nil, stepErr(StepSame, nil)
	}
	id, err := openOrInitLink(ctx, c, main, a, "")
	if err != nil {
		return nil, err
	}
	place.RepositoryID = id
	if err := state.WriteJSON(path(c), place, 0o600); err != nil {
		return nil, err
	}
	// Clear any previous bucket credential only after the new Link configuration is durable.
	_ = c.WriteSecret(state.SecretOffsiteS3Key, "")
	_ = os.Remove(statusPath(c))
	enqueueAutomatic(c)
	return place, nil
}

// openOrInitLink opens the space's repository with this box's password (checking it isn't the main place's, and is
// the one set up when want names one), or makes it with the main repository's chunker parameters; answers its id.
func openOrInitLink(ctx context.Context, c *state.Config, main *state.Destination, a *linkaccess.Access, want string) (string, error) {
	target, err := linkTarget(c, a)
	if err != nil {
		return "", stepErr(StepLink, err)
	}
	source := c.Repo(main)
	unpin, err := c.PinSecrets(&source)
	if err != nil {
		return "", err
	}
	defer unpin()
	target.PasswordFile = source.PasswordFile
	cfg, err := target.Config(ctx)
	switch {
	case err == nil:
		mainID := main.RepositoryID
		if mainID == "" {
			mc, err := source.Config(ctx)
			if err != nil {
				return "", stepErr(StepMain, err)
			}
			mainID = mc.ID
		}
		if cfg.ID == mainID {
			return "", stepErr(StepSame, errors.New("the space at Whombat Link is the main place's repository"))
		}
		if want != "" && cfg.ID != want {
			return "", stepErr(StepRepository, errors.New("the space at Whombat Link holds another repository than the one set up"))
		}
		return cfg.ID, nil
	case errors.Is(err, restic.ErrWrongPassword):
		return "", stepErr(StepRepository, err)
	case errors.Is(err, restic.ErrNoRepository):
		id, err := initCopy(ctx, c, target, source)
		if err != nil {
			return "", classifyLink(err, StepWrite)
		}
		return id, nil
	}
	return "", classifyLink(err, StepReach)
}

// classifyLink is classify for Whombat Link: a refusal is Link's (read-only, the token taken back), a full space is
// `full`.
func classifyLink(err error, fallback string) *Error {
	var oe *Error
	if errors.As(err, &oe) {
		return oe
	}
	switch {
	case errors.Is(err, restic.ErrFull):
		return stepErr(StepFull, err)
	case errors.Is(err, restic.ErrForbidden), errors.Is(err, restic.ErrCopyCredentials):
		return stepErr(StepLink, err)
	}
	if e := classify(err, fallback); e.Step != StepKeys && e.Step != StepBucket && e.Step != StepWrite {
		return e
	}
	return stepErr(StepLink, err)
}

// linkDue: a copy to Whombat Link runs at most once a day for a new backup (asked for, the first and the retries after
// a failure go as for a bucket).
func linkDue(st *Status, now time.Time) bool {
	return st.LastCopy == nil || now.Sub(st.LastCopy.At) >= LinkEvery || now.Before(st.LastCopy.At)
}

// copyLink is a copy to Whombat Link: the newest of this box's backups at the main place, when the space doesn't hold
// it yet; then, at most once a day, the space is cleared by LinkKeep, but not while Link holds new copies.
func copyLink(ctx context.Context, c *state.Config, p *Place, main *state.Destination, st *Status, now time.Time,
	logf func(string, ...any)) (*Result, error) {
	a, err := accessForWriting(ctx, c)
	if err != nil {
		return nil, err
	}
	if a.Repo.ID != p.SpaceID || linkaccess.Plain(a.Repo.URL) != p.Repository {
		// Link Backup made this box a new space (the old one was deleted after Link Backup ended): it starts afresh.
		logf("offsite: Whombat Link gave a new space; the copy starts afresh there")
		p.SpaceID, p.Repository, p.RepositoryID = a.Repo.ID, linkaccess.Plain(a.Repo.URL), ""
		st.Copied, st.Cleared, st.LastCopy, st.Head, st.Clearing = nil, nil, nil, nil, nil
	}
	id, err := openOrInitLink(ctx, c, main, a, p.RepositoryID)
	if err != nil {
		return nil, err
	}
	if p.RepositoryID != id {
		// Verify the off-site configuration wasn't removed or replaced while copying before publishing the new repo id.
		cur, err := Load(c)
		if err != nil {
			return nil, err
		}
		if cur == nil || !cur.IsLink() || cur.Generation != p.Generation {
			return nil, ErrNotSet
		}
		p.RepositoryID = id
		if err := state.WriteJSON(path(c), p, 0o600); err != nil {
			return nil, err
		}
	}
	source := c.Repo(main)
	unpin, err := c.PinSecrets(&source)
	if err != nil {
		return nil, err
	}
	defer unpin()
	target, err := linkTarget(c, a)
	if err != nil {
		return nil, stepErr(StepLink, err)
	}
	target.PasswordFile = source.PasswordFile
	paired, done, err := target.Paired(source, c.StateDir)
	if err != nil {
		return nil, classifyLink(err, StepMain)
	}
	defer done()
	all, err := source.Snapshots(ctx, manifest.TagProduct)
	if err != nil {
		return nil, stepErr(StepMain, err)
	}
	keys, err := listing.LoadKeys(c)
	if err != nil {
		return nil, err
	}
	snaps, err := listing.Trusted(ctx, c, source, all, keys)
	if err != nil {
		return nil, stepErr(StepMain, err)
	}
	sort.Slice(snaps, func(i, j int) bool { return snaps[i].Time.Before(snaps[j].Time) })
	there, err := target.Snapshots(ctx, manifest.TagProduct)
	if err != nil {
		return nil, classifyLink(err, StepReach)
	}
	inCopy := checkpointIDs(there)
	st.Head = headOf(c, inCopy)
	if len(snaps) == 0 {
		st.Copied, st.Cleared, st.LastCopy = nil, nil, nil
		return &Result{}, nil
	}
	held := heldUntil(a, now)
	ops := resticLinkOps{c: c, target: target, paired: paired, keys: keys, free: max(0, a.QuotaBytes-a.UsedBytes),
		heldAtStart: held}
	res := &Result{}
	newest := snaps[len(snaps)-1]
	if nid := newest.Tag(manifest.TagIDPrefix); nid != "" && !inCopy[nid] {
		logf("offsite: copying the newest backup to %s", LinkDisplay)
		cl, err := copyNewest(ctx, ops, newest.ID, now)
		if cl != nil {
			st.Clearing = cl
		}
		if err != nil {
			return nil, err
		}
		after, err := target.Snapshots(ctx, manifest.TagProduct)
		if err != nil {
			return nil, classifyLink(err, StepReach)
		}
		inCopy = checkpointIDs(after)
		if !inCopy[nid] {
			return nil, stepErr(StepCopy, errors.New("the newest backup didn't arrive at Whombat Link"))
		}
		res.Copied, res.Newest = 1, nid
	}
	if linkClearDue(st.Clearing, now, held) {
		st.Clearing = ops.clear(ctx, LinkKeep, false, now)
		if !st.Clearing.OK {
			logf("offsite: clearing old copies at %s failed: %s", LinkDisplay, st.Clearing.Error)
		}
		after, err := target.Snapshots(ctx, manifest.TagProduct)
		if err != nil {
			return nil, classifyLink(err, StepReach)
		}
		inCopy = checkpointIDs(after)
	}
	var newestIn *restic.Snapshot
	st.Copied, newestIn = confirmed(snaps, inCopy, now)
	st.Cleared = nil
	if res.Copied > 0 || st.LastCopy == nil {
		st.LastCopy = &Copied{At: now, Count: res.Copied}
	}
	st.LastCopy.CheckpointID, st.LastCopy.CheckpointAt = "", time.Time{}
	if newestIn != nil {
		st.LastCopy.CheckpointID, st.LastCopy.CheckpointAt = newestIn.Tag(manifest.TagIDPrefix), newestIn.Time.UTC()
	}
	st.Head = headOf(c, inCopy)
	return res, nil
}

// linkClearDue: the space is cleared by LinkKeep at most once every ClearEvery, and never while Link holds new copies:
// what clearing removes would free nothing then, only join the removed copies Link keeps (and set off its warning to
// the owner about a box deleting much).
func linkClearDue(last *Clearing, now time.Time, held *time.Time) bool {
	return held == nil && (last == nil || now.Sub(last.At) >= ClearEvery || now.Before(last.At))
}

// linkOps is what a copy to Whombat Link does at the space (tests fake it).
type linkOps interface {
	// copy copies one snapshot of the main place there.
	copy(ctx context.Context, id string) error
	// clear removes this box's backups there that keep doesn't keep (never the newest), and prunes. full: the space has
	// no room left, so the prune writes nothing again and runs even when no backup goes (see pruneLink).
	clear(ctx context.Context, keep state.PolicyKeep, full bool, now time.Time) *Clearing
	// held asks Link afresh whether it holds new copies, and until when (nil: it doesn't). When Link doesn't answer it
	// is what this run's access said.
	held(ctx context.Context) *time.Time
}

// copyNewest copies the newest backup, always trying first: Link says it holds new copies once less than 90 MiB is
// left under its ceiling, and a day's backup is often only a few MB. A full space is cleared harder (LinkKeepFull) and
// the copy tried once more, and a space still full is the step `full`. When Link refuses the copy as full while it
// holds new copies (its fresh answer: removed ones it keeps fill the space), nothing is cleared, since clearing would
// free nothing and only add to them; the step is `held`. The clearing it did, if any, is answered with the result.
func copyNewest(ctx context.Context, ops linkOps, id string, now time.Time) (*Clearing, error) {
	err := ops.copy(ctx, id)
	if err == nil {
		return nil, nil
	}
	if !errors.Is(err, restic.ErrFull) {
		return nil, classifyLink(err, StepCopy)
	}
	if until := ops.held(ctx); until != nil {
		return nil, heldErr(*until, err)
	}
	cl := ops.clear(ctx, LinkKeepFull, true, now)
	if !cl.OK {
		return cl, stepErr(StepFull, fmt.Errorf("%w; clearing older copies: %s", err, cl.Error))
	}
	if err := ops.copy(ctx, id); err != nil {
		if errors.Is(err, restic.ErrFull) {
			// What the clearing removed joined what Link keeps: that may be what holds new copies now.
			if until := ops.held(ctx); until != nil {
				return cl, heldErr(*until, err)
			}
			return cl, stepErr(StepFull, err)
		}
		return cl, classifyLink(err, StepCopy)
	}
	return cl, nil
}

type resticLinkOps struct {
	c      *state.Config
	target restic.Repo
	paired restic.Repo
	keys   listing.Keys
	// free is what the account's space had free when Link gave this run access (bytes): how much a prune may write.
	free int64
	// heldAtStart is until when Link held new copies as this run's access said (nil: it didn't).
	heldAtStart *time.Time
}

func (o resticLinkOps) copy(ctx context.Context, id string) error { return o.paired.CopyFrom(ctx, id) }

func (o resticLinkOps) held(ctx context.Context) *time.Time {
	now := time.Now()
	a, err := LinkAccess(ctx, o.c)
	if err != nil {
		// Link out of reach: what it said at the start of this run, so a space it held then isn't cleared.
		if o.heldAtStart != nil && now.Before(*o.heldAtStart) {
			return o.heldAtStart
		}
		return nil
	}
	return heldUntil(a, now)
}

func (o resticLinkOps) clear(ctx context.Context, keep state.PolicyKeep, full bool, now time.Time) *Clearing {
	there, err := o.target.Snapshots(ctx, manifest.TagProduct)
	if err != nil {
		return &Clearing{At: now, OK: false, Error: state.OneLine(err.Error(), 300)}
	}
	own, err := listing.Trusted(ctx, o.c, o.target, there, o.keys)
	if err != nil {
		return &Clearing{At: now, OK: false, Error: state.OneLine(err.Error(), 300)}
	}
	if err := pruneLink(ctx, o.target, linkDrop(own, keep, now), full, o.free); err != nil {
		return &Clearing{At: now, OK: false, Error: state.OneLine(err.Error(), 300)}
	}
	return &Clearing{At: now, OK: true}
}

// pruner is restic's forget and prune at the space (tests fake it).
type pruner interface {
	ForgetSnapshotsRepacking(ctx context.Context, ids []string, maxRepack int64) (string, error)
	Prune(ctx context.Context, maxRepack int64) (string, error)
}

// pruneLink removes the snapshots ids at Whombat Link and prunes. A prune frees a pack that is only partly used by
// writing its used part into a new pack first, and Link refuses new packs past the account's quota: a full space would
// stop every such prune after its forget took the snapshots, and the space would stay full for good. So when the space
// is full (full) the prune writes nothing again: it deletes the packs nothing uses any more, and it runs even when no
// snapshot goes, because the packs a copy or a prune that was stopped left behind take room too. Otherwise the prune
// writes at most what the space had free (free), and when Link refuses even that (another box or this run's copy took
// the room meanwhile) it prunes once more writing nothing, so what the forget took never keeps its packs.
func pruneLink(ctx context.Context, r pruner, ids []string, full bool, free int64) error {
	if full {
		if len(ids) > 0 {
			_, err := r.ForgetSnapshotsRepacking(ctx, ids, restic.RepackNone)
			return err
		}
		_, err := r.Prune(ctx, restic.RepackNone)
		return err
	}
	if len(ids) == 0 {
		return nil
	}
	_, err := r.ForgetSnapshotsRepacking(ctx, ids, free)
	if errors.Is(err, restic.ErrFull) {
		_, err = r.Prune(ctx, restic.RepackNone)
	}
	return err
}

// linkDrop are the snapshots (restic ids) keep doesn't keep among this box's own at Whombat Link, never the newest.
func linkDrop(own []restic.Snapshot, keep state.PolicyKeep, now time.Time) []string {
	var newest *restic.Snapshot
	for i := range own {
		if !own[i].Time.After(now.Add(time.Hour)) && (newest == nil || own[i].Time.After(newest.Time)) {
			newest = &own[i]
		}
	}
	var ids []string
	for _, sn := range keep.Expired(own, now) {
		if newest != nil && sn.ID == newest.ID {
			continue
		}
		ids = append(ids, sn.ID)
	}
	return ids
}
