package daemon

import (
	"errors"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/trust"
	"github.com/CybexBV/whombat/appliance/manager/internal/controlapi"
	"github.com/CybexBV/whombat/contracts/go/device"
	"github.com/CybexBV/whombat/contracts/go/release"
)

// nudgeGap is the least time between the box's last read of its update repository and a read control's nudge asks
// for. The releases site's cache can still serve the old list for a few minutes after a publish; control nudges again
// at the next heartbeat while the box hasn't seen the new release, so a skipped nudge only waits for that one.
const nudgeGap = 2 * time.Minute

// heartbeatUpdates is what support.heartbeat tells control about the box's updates: its channel, the release it runs,
// the newest release its channel listed at the last read and when that read was. Nil on a box without a channel (it
// takes control's assignments) and before the engine knows the installed release.
func (d *Daemon) heartbeatUpdates() *device.HeartbeatUpdates {
	ch := d.currentChannel()
	if ch == "" || d.Engine == nil {
		return nil
	}
	st, err := d.Engine.Load()
	if err != nil || st.Current == nil || st.Current.ReleaseID == "" {
		return nil
	}
	u := &device.HeartbeatUpdates{Channel: release.UpdateChannel(ch), Release: st.Current.ReleaseID}
	if d.TUF != nil {
		if repo := d.TUF.Latest(); repo != nil && repo.Channel == ch {
			if id := newestListedID(repo); id != "" {
				u.Newest = &id
			}
		}
	}
	if t := d.tufReadAt.Load(); t != nil {
		s := t.Unix()
		u.CheckedAt = &s
	}
	return u
}

// newestListedID is the greatest release id the view lists, in the release id order control uses for the same list.
func newestListedID(repo *trust.Repo) string {
	best := ""
	for _, id := range repo.ReleaseIDs() {
		if best == "" || trust.CompareVersions(id, best) > 0 {
			best = id
		}
	}
	return best
}

// checkUpdatesSoon has the TUF loop read the channel now: control said it lists a newer release than the box saw. The
// loop offers it as at any hourly read, so the owner's “Ask before updating” and “When to update” still decide when
// it installs. A read that happened moments ago isn't repeated.
func (d *Daemon) checkUpdatesSoon() {
	if t := d.tufReadAt.Load(); t != nil && time.Since(*t) < nudgeGap {
		return
	}
	d.Log.Info("control says the update channel has a newer release; reading it now")
	select {
	case d.tufNow <- struct{}{}:
	default: // a read is already asked for
	}
}

// updatesRetry is how long the box leaves its updates out of support.heartbeat after control refused them.
const updatesRetry = time.Hour

// sendHeartbeatUpdates: whether support.heartbeat carries the box's updates now (not within an hour of a refusal).
func (d *Daemon) sendHeartbeatUpdates() bool {
	t := d.updatesRefusedAt.Load()
	return t == nil || time.Since(*t) >= updatesRetry
}

// refusedBody: control refused the request's body (400 validation_failed, bad_body), as a control from before a field
// does with a strict body.
func refusedBody(err error) bool {
	var he *controlapi.HTTPError
	code, detail := controlapi.ErrorCodes(err)
	return errors.As(err, &he) && he.Status == 400 && code == "validation_failed" && detail == "bad_body"
}
