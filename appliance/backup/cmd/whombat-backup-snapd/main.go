// Command whombat-backup-snapd is the backup's snapshot helper: a root, socket-activated service
// with two typed operations — take and release the checkpoint's source snapshots — for exactly one peer,
// the whombat-backup user. Sources, driver and destinations come from its own configuration; a request
// names only a checkpoint id.
//
//	whombat-backup-snapd [-config /etc/whombat-backup/config.json] [-socket PATH]
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/backup/internal/snapdcmd"
)

func main() {
	os.Exit(snapdcmd.Run(os.Args[1:]))
}
