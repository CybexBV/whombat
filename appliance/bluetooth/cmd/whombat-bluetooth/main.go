// Command whombat-bluetooth mediates BlueZ access for the runtime server over a local Unix socket.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/bluetooth/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:]))
}
