// Command whombat-console draws the appliance's local console and serves the graphical console API.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/console/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:]))
}
