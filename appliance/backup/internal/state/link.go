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

// linkCache keeps the last access while its token is good for another hour: a status read or a list doesn't ask
// control each time. It lives in this process only.
var linkCache struct {
	sync.Mutex
	socket string
	a      *linkaccess.Access
}

// LinkCredentials is linkCredentials with the space's id: what a bring back from Whombat Link reads with.
func (c *Config) LinkCredentials(repository string) (repo, secret, spaceID string, err error) {
	repo, secret, err = c.linkCredentials(repository)
	if err != nil {
		return "", "", "", err
	}
	linkCache.Lock()
	defer linkCache.Unlock()
	space := strings.TrimPrefix(repository, "rest:")
	if a := linkCache.a; a != nil {
		if a.Repo.URL == space {
			return repo, secret, a.Repo.ID, nil
		}
		for _, o := range a.Others {
			if o.URL == space {
				return repo, secret, o.ID, nil
			}
		}
	}
	return "", "", "", errors.New("this Whombat's account at Whombat Link doesn't hold that place")
}

// LinkAccessNow is the access this process keeps, asked for again when it has less than an hour left: the box's own
// space and the account's others (what bringing a Whombat back from Whombat Link lists).
func (c *Config) LinkAccessNow() (*linkaccess.Access, error) {
	linkCache.Lock()
	defer linkCache.Unlock()
	return c.linkAccessLocked()
}

func (c *Config) linkAccessLocked() (*linkaccess.Access, error) {
	a := linkCache.a
	if a == nil || linkCache.socket != c.ManagerSocket || time.Until(time.Unix(a.ExpiresAt, 0)) < time.Hour {
		fresh, err := LinkAccess(c)
		if err != nil {
			return nil, err
		}
		a, linkCache.a, linkCache.socket = fresh, fresh, c.ManagerSocket
	}
	return a, nil
}

// linkCredentials is the restic repository of a Link Backup space (`rest:https://…/r/<id>/`, the one this box's
// account holds) with a fresh token in it, and the token. The space must be this box's own or one of its account's.
func (c *Config) linkCredentials(repository string) (string, string, error) {
	linkCache.Lock()
	defer linkCache.Unlock()
	a, err := c.linkAccessLocked()
	if err != nil {
		return "", "", err
	}
	space := strings.TrimPrefix(repository, "rest:")
	if !LinkHolds(a, space) {
		return "", "", errors.New("this Whombat's account at Whombat Link doesn't hold that place")
	}
	repo, err := linkaccess.RepoURL(a, space)
	if err != nil {
		return "", "", err
	}
	return repo, a.Token, nil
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
