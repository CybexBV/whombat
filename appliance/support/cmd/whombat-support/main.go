// Command whombat-support serves remote help grants and the support SSH worker over the relay.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/support/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:]))
}
