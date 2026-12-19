// Command clientchannel builds and publishes the signed AI client channel.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/release-tools/internal/clientchannelcmd"
)

func main() {
	os.Exit(clientchannelcmd.Run(os.Args[1:]))
}

func run(cmd string, args []string) error {
	return clientchannelcmd.RunCmd(cmd, args)
}
