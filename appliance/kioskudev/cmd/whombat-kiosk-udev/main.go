// Command whombat-kiosk-udev relays udevd input device events into the kiosk's network namespace.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/kioskudev/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:]))
}
