// Command whombat-manager-recovery is started by systemd when whombat-manager fails (OnFailure=).
// It execs the known-good manager (the whombat-manager of a host the update helper recorded, from the
// read-only Nix store) with --recovery; without one it runs the recovery daemon built into itself.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/manager/internal/recoverycmd"
)

func main() {
	os.Exit(recoverycmd.Run(os.Args[1:]))
}
