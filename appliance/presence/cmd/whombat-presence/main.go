// Command whombat-presence runs camera face detection on the box for the desk display.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/presence/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:]))
}
