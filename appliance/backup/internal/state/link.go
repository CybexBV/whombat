package state

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/linkaccess"
)

// LinkAccess fetches access to Link Backup (the manager's /v1/link/backup-access); tests replace it.
var LinkAccess = func(c *Config) (*linkaccess.Access, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	return linkaccess.Client{Socket: c.ManagerSocket}.Get(ctx)
}

// linkCache keeps the last access while its token is good for another hour: reading a Link space the box was brought
// back from doesn't ask control for each restic it starts. It lives in this process only (`whombat-backup serve` runs
// for days), so what a person chooses from (the account's copies, a bring back) always asks afresh, a space it doesn't
// name is asked for once more, and a 401 or 403 from Link forgets it.
var linkCache struct {
	sync.Mutex
	socket string
	a      *linkaccess.Access
}

// LinkCredentials asks Link for access afresh and answers what a bring back from Whombat Link joins with: the space's
// restic repository with the token in it, the token and the space's id. Never the kept access: its token may have been
// taken back since, and a bring back that read with it would fail each time it is tried again.
func (c *Config) LinkCredentials(repository string) (repo, secret, spaceID string, err error) {
	a, err := c.LinkAccessNow()
	if err != nil {
		return "", "", "", err
	}
	return LinkSpaceCredentials(a, repository)
}

// LinkSpaceCredentials is LinkCredentials from access already asked for: the space must be the box's own or one of its
// account's, all read from that one answer.
func LinkSpaceCredentials(a *linkaccess.Access, repository string) (repo, secret, spaceID string, err error) {
	space := strings.TrimPrefix(repository, "rest:")
	if a.Repo.URL == space {
		spaceID = a.Repo.ID
	}
	for _, o := range a.Others {
		if o.URL == space && o.Kind == "repo" {
			spaceID = o.ID
		}
	}
	if spaceID == "" {
		return "", "", "", errors.New("this Whombat's account at Whombat Link doesn't hold that place")
	}
	if repo, err = linkaccess.RepoURL(a, space); err != nil {
		return "", "", "", err
	}
	return repo, a.Token, spaceID, nil
}

// LinkAccessNow asks Link for access afresh: the box's own space and the account's others as they are now (what
// bringing a Whombat back from Whombat Link lists and joins). The answer is kept for the reads that follow.
func (c *Config) LinkAccessNow() (*linkaccess.Access, error) {
	linkCache.Lock()
	defer linkCache.Unlock()
	return c.linkAccessLocked(true)
}

func (c *Config) linkAccessLocked(fresh bool) (*linkaccess.Access, error) {
	a := linkCache.a
	if fresh || a == nil || linkCache.socket != c.ManagerSocket || time.Until(time.Unix(a.ExpiresAt, 0)) < time.Hour {
		got, err := LinkAccess(c)
		if err != nil {
			return nil, err
		}
		a, linkCache.a, linkCache.socket = got, got, c.ManagerSocket
	}
	return a, nil
}

// linkCredentials is the restic repository of a Link Backup space (`rest:https://…/r/<id>/`, the one this box's
// account holds) with a fresh token in it, the token, and whether this box may write there (its own space while Link
// Backup runs). The space must be this box's own or one of its account's; one the kept access doesn't name (made since)
// is asked for once more.
func (c *Config) linkCredentials(repository string) (string, string, bool, error) {
	linkCache.Lock()
	defer linkCache.Unlock()
	a, err := c.linkAccessLocked(false)
	if err != nil {
		return "", "", false, err
	}
	space := strings.TrimPrefix(repository, "rest:")
	if !LinkHolds(a, space) {
		if a, err = c.linkAccessLocked(true); err != nil {
			return "", "", false, err
		}
		if !LinkHolds(a, space) {
			return "", "", false, errors.New("this Whombat's account at Whombat Link doesn't hold that place")
		}
	}
	repo, err := linkaccess.RepoURL(a, space)
	if err != nil {
		return "", "", false, err
	}
	return repo, a.Token, a.Repo.URL == space && !a.ReadOnly, nil
}

// LinkHolds: the space at that address is the box's own or one of its account's others.
func LinkHolds(a *linkaccess.Access, space string) bool {
	if a.Repo.URL == space {
		return true
	}
	for _, o := range a.Others {
		if o.URL == space && o.Kind == "repo" {
			return true
		}
	}
	return false
}

// ForgetLinkAccess drops the kept access (a refusal may mean the token was taken back).
func ForgetLinkAccess() {
	linkCache.Lock()
	linkCache.a = nil
	linkCache.Unlock()
}
