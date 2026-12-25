package broker

// Link Backup (contracts 4.25; Whombat link-per-account.md): the account's copies of its boxes' backups at Whombat Link.
// The manager signs the device ops and answers control's body as control sent it, the same way as the shared links
// (share.go):
//
//	POST /v1/link/backup-access {kind}         backup service          → 200 control's backup.access answer
//	POST /v1/link/backup        {on, terms?}   runtime (the owner's)   → 200 control's link.backup.set answer
//
// The access answer carries a token for the box's space: the manager never logs or keeps it. Only the backup service
// asks for it, itself before each copy (its user may call this path and no other), so the token lives only in the
// process that uses it. Access goes to control whenever control knows the box, Link ended too: the copies stay
// readable for 30 days after Link or Link Backup ends, so a box can still list them and be brought back from them, and
// control says whether the space only reads. The switch is a Link feature: 404 unavailable while Link doesn't run.
// Both: 503 control_unreachable with Retry-After; 502 control_refused with control's code first in the message
// (link_backup_off, link_off, unavailable, rate_limited, terms_required, terms_outdated).

import (
	"errors"
	"time"

	"github.com/CybexBV/whombat/appliance/internal/linkspaces"
	"github.com/CybexBV/whombat/contracts/go/device"
	"github.com/CybexBV/whombat/contracts/go/local"
)

const (
	PathLinkBackupAccess = local.ManagerPathLinkBackupAccess
	PathLinkBackupSet    = local.ManagerPathLinkBackupSet
)

// Access waits for control while a copy or a setting waits on it; the backup service gives up at 45 s.
const linkBackupTimeout = 40 * time.Second

// linkBackupAnswerMax: the access answer with up to LINK_BACKUP_OTHERS_MAX others of a few hundred bytes each.
const linkBackupAnswerMax = 256 << 10

var linkBackupRoutes = map[string]shareRoute{
	PathLinkBackupAccess: {
		op: device.DeviceOpNameBackupAccess, requestMax: 1 << 10, answerMax: linkBackupAnswerMax, timeout: linkBackupTimeout,
		need: needKnown, refusals503: []string{"unavailable"},
		parseReq: func(b []byte) (any, error) { return local.ParseRuntimeLinkBackupAccessRequest(b) },
		checkResp: func(b []byte) error {
			// The backup service leaves out the same spaces when it reads the answer.
			if _, err := local.ParseRuntimeLinkBackupAccessResponse(linkspaces.Known(b)); err != nil {
				// Never why: the reason quotes what it refused, and that may be the token.
				return errors.New("it isn't access to a space")
			}
			return nil
		},
	},
	PathLinkBackupSet: {
		op: device.DeviceOpNameLinkBackupSet, requestMax: 1 << 10, answerMax: 4 << 10, timeout: linkBackupTimeout,
		parseReq: func(b []byte) (any, error) { return local.ParseRuntimeLinkBackupSetRequest(b) },
		checkResp: func(b []byte) error {
			_, err := local.ParseRuntimeLinkBackupSetResponse(b)
			return err
		},
		after:       keepLinkBackup,
		refusals503: []string{"unavailable"},
	},
}

// backupKeeper is the Link state that keeps Link Backup's answer (link.Keeper).
type backupKeeper interface {
	SetBackup(device.DeviceLinkBackup)
}

// keepLinkBackup puts the owner's change into the Link state at once: the runtime's next read says it.
func keepLinkBackup(s *Server, answer []byte) {
	k, ok := s.Link.(backupKeeper)
	if !ok {
		return
	}
	if r, err := local.ParseRuntimeLinkBackupSetResponse(answer); err == nil {
		k.SetBackup(r.Backup)
	}
}
