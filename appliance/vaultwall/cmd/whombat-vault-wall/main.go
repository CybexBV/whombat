// Command whombat-vault-wall updates the Vault egress firewall sets from the runtime's network list.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/vaultwall/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:]))
}
