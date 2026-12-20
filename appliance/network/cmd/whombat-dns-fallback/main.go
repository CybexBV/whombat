package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/network/dnsfallback/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:]))
}
