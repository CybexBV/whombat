package dest

// Bringing a Whombat back from Whombat Link's Link Backup (Whombat offsite-copy.md, link-per-account.md): the account's
// copies at Link are places to bring a Whombat back from, read with this box's own token (it reads every space of its
// account, and writes only its own), and opened with the backup key from the recovery details or the passkey. A box
// brought back from one keeps backing up: its next run gives it its own disk as the main place and Link as the copy.

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/linkaccess"
	"github.com/CybexBV/whombat/appliance/backup/internal/listing"
	"github.com/CybexBV/whombat/appliance/backup/internal/offsite"
	"github.com/CybexBV/whombat/appliance/backup/internal/quarantine"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
	"github.com/CybexBV/whombat/appliance/backup/pkg/kit"
)

// FromLink is the place a material's backups were joined from when the person chose one of the account's copies at
// Whombat Link.
const FromLink = "link"

// LinkCopy is one of the account's copies at Whombat Link that a Whombat can be brought back from: the Whombat's name
// as its owner gave it (null before it had one, and for this box's own space), how much it holds and when it was last
// written (both unknown for this box's own space), and when it is deleted once its Whombat left the account or was
// retired (absent while it is still in the account).
type LinkCopy struct {
	ID         string     `json:"id"`
	Name       *string    `json:"name"`
	Own        bool       `json:"own"`
	Bytes      *int64     `json:"bytes"`
	LastCopyAt *time.Time `json:"lastCopyAt"`
	DeleteAt   *time.Time `json:"deleteAt,omitempty"`
}

// LinkCopies is the account's restic copies at Whombat Link as Link says them now (access is asked afresh: the service
// runs for days, and a copy made or removed since must show), newest written first, this box's own space among them
// only when it holds a repository (a box brought back on itself after a reset); a Home box's space isn't one. readOnly:
// Link Backup or Link ended, the copies only read until Link deletes them.
func LinkCopies(ctx context.Context, c *state.Config) ([]LinkCopy, bool, error) {
	a, err := c.LinkAccessNow()
	if err != nil {
		return nil, false, err
	}
	out := []LinkCopy{}
	for _, o := range a.Others {
		if o.Kind != "repo" {
			continue
		}
		cp := LinkCopy{ID: o.ID, Name: o.DeviceName, Bytes: &o.Bytes}
		if o.LastWriteAt != nil {
			t := time.Unix(*o.LastWriteAt, 0).UTC()
			cp.LastCopyAt = &t
		}
		if o.DeleteAt != nil {
			t := time.Unix(*o.DeleteAt, 0).UTC()
			cp.DeleteAt = &t
		}
		out = append(out, cp)
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i].LastCopyAt, out[j].LastCopyAt
		return a != nil && (b == nil || a.After(*b))
	})
	if has, err := LinkHasRepository(ctx, a, a.Repo.URL); err == nil && has {
		out = append(out, LinkCopy{ID: a.Repo.ID, Own: true})
	}
	return out, a.ReadOnly, nil
}

// LinkHasRepository says whether a space holds a restic repository (its config, restic REST's `HEAD config`);
// tests replace it.
var LinkHasRepository = func(ctx context.Context, a *linkaccess.Access, space string) (bool, error) {
	if _, err := linkaccess.RepoURL(a, space); err != nil {
		return false, err // https only, as every read of a space
	}
	u, err := url.JoinPath(space, "config")
	if err != nil {
		return false, err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, u, nil)
	if err != nil {
		return false, err
	}
	req.SetBasicAuth(a.User, a.Token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return false, errors.New("Whombat Link can't be reached now") // never the request: it carries the token
	}
	res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
		return true, nil
	case http.StatusNotFound:
		return false, nil
	case http.StatusUnauthorized, http.StatusForbidden:
		state.ForgetLinkAccess() // the token was taken back: the next read asks for a new one
	}
	return false, fmt.Errorf("Whombat Link answered %d", res.StatusCode)
}

// AdoptFromLink joins the material's backups at one of the account's copies at Whombat Link (its space id), with the
// material's password and manifest key, with access asked afresh (a space made since the list, a token taken back). The
// newest backup the material knew is checked only when the copy is the one it names: a copy made by another path
// follows the main place a day behind.
func AdoptFromLink(ctx context.Context, c *state.Config, m *kit.Material, spaceID string) (*Result, error) {
	a, err := c.LinkAccessNow()
	if err != nil {
		return nil, &DestError{Reason: ReasonLinkSpace, Err: err}
	}
	space := ""
	if a.Repo.ID == spaceID {
		space = a.Repo.URL
	}
	for _, o := range a.Others {
		if o.ID == spaceID && o.Kind == "repo" {
			space = o.URL
		}
	}
	if space == "" {
		return nil, bad("Whombat Link holds no copy of that name for this Whombat's account")
	}
	req := Request{Repository: linkaccess.Plain(space), LinkSpace: true, AdoptPassword: m.RepositoryPassword,
		AdoptManifestKey: m.ManifestKey, AdoptEarlier: m.Adopted, linkAccess: a}
	if o := m.Offsite; o != nil && o.Provider == offsite.ProviderLink && o.Repository == req.Repository {
		req.AdoptHead = o.Head
	}
	res, err := Configure(ctx, c, req)
	if err != nil {
		return nil, err
	}
	if err := quarantine.MarkLinkRestorePending(c, spaceID); err != nil {
		return nil, err
	}
	return res, nil
}

// linkCopyWanted marks a box that left a Link space it was brought back from and still wants its copy at Link (Link
// couldn't be reached then): later runs try again.
func linkCopyWanted(c *state.Config) string { return filepath.Join(c.StateDir, "link-copy-wanted") }

// LeaveLinkSpace gives a box whose main place is a copy at Whombat Link (it was brought back from there and can't write
// there) its own disk as the main place and Link as the copy (its own space), as choosing Link for a box without a
// place does, so its backups don't fail until the owner chooses a place. Not while a restore waits for the person's
// answer: the backups it came from must stay where they are until then. It answers whether the main place moved; a
// copy Link refused is left out (the owner sees no copy, and can choose one), a copy Link couldn't be reached for is
// tried again by the next run. The caller holds the run lock.
func LeaveLinkSpace(ctx context.Context, c *state.Config) (bool, error) {
	d, err := state.LoadDestination(c)
	if err != nil {
		return false, err
	}
	moved := false
	if d != nil && d.LinkSpace != "" {
		if q, err := quarantine.Load(c); err != nil || q != nil {
			return false, err
		}
		if quarantine.LinkRestorePending(c) {
			return false, nil
		}
		if _, err := OwnDisk(ctx, c); err != nil {
			return false, err
		}
		moved = true
		if err := state.WriteFileAtomic(linkCopyWanted(c), []byte("{}\n"), 0o600); err != nil {
			return true, err
		}
	}
	if _, err := os.Stat(linkCopyWanted(c)); err != nil {
		return moved, nil
	}
	if p, _ := offsite.Load(c); p != nil {
		// The owner chose a copy meanwhile.
		return moved, os.Remove(linkCopyWanted(c))
	}
	if c.Metered.Active() {
		return moved, nil // Keep the request for a later run. Backups to the box's own disk can start now.
	}
	_, err = offsite.Set(ctx, c, offsite.Request{Provider: offsite.ProviderLink})
	var oe *offsite.Error
	if err != nil && errors.As(err, &oe) && oe.Step == offsite.StepReach {
		return moved, fmt.Errorf("the copy at Whombat Link, tried again later: %w", err)
	}
	_ = os.Remove(linkCopyWanted(c))
	if err != nil {
		return moved, fmt.Errorf("the copy at Whombat Link: %w", err)
	}
	return moved, nil
}

// ownDiskAside sets a repository on the box's own disk that this box's password doesn't open aside (the backups the
// box made of itself before it was brought back with another Whombat's key), never deleting it.
func ownDiskAside(c *state.Config) error {
	p := listing.LocalRepositoryPath(c)
	return os.Rename(p, p+".set-aside-"+time.Now().UTC().Format("20060102T150405Z"))
}
