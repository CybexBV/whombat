// Command whombat-link-gateway runs the local USB phone management and mobile failover daemon.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:]))
}
