// Command whombat-voice-models downloads speech models requested by the runtime server.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/voice/cli"
)

func main() {
	os.Exit(cli.RunModels(os.Args[1:]))
}
