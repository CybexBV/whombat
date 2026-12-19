// Command whombat-voice runs speech to text and text to speech on the box for the runtime server.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/voice/cli"
)

func main() {
	os.Exit(cli.RunVoice(os.Args[1:]))
}
