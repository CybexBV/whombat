// Command whombat-daemons is the multi-call binary for the appliance's Unix-socket
// helper daemons. It dispatches on argv[0] (via symlinks in /bin) or on argv[1] when
// invoked directly as whombat-daemons <command> [args...].
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	bluetoothcli "github.com/CybexBV/whombat/appliance/bluetooth/cli"
	consolecli "github.com/CybexBV/whombat/appliance/console/cli"
	kioskudevcli "github.com/CybexBV/whombat/appliance/kioskudev/cli"
	dnsfallbackcli "github.com/CybexBV/whombat/appliance/network/dnsfallback/cli"
	linkgatewaycli "github.com/CybexBV/whombat/appliance/network/linkgateway/cli"
	presencecli "github.com/CybexBV/whombat/appliance/presence/cli"
	supportcli "github.com/CybexBV/whombat/appliance/support/cli"
	vaultwallcli "github.com/CybexBV/whombat/appliance/vaultwall/cli"
	voicecli "github.com/CybexBV/whombat/appliance/voice/cli"
)

var commands = map[string]func([]string) int{
	"whombat-bluetooth":    bluetoothcli.Run,
	"whombat-console":      consolecli.Run,
	"whombat-dns-fallback": dnsfallbackcli.Run,
	"whombat-kiosk-udev":   kioskudevcli.Run,
	"whombat-link-gateway": linkgatewaycli.Run,
	"whombat-presence":     presencecli.Run,
	"whombat-support":      supportcli.Run,
	"whombat-vault-wall":   vaultwallcli.Run,
	"whombat-voice":        voicecli.RunVoice,
	"whombat-voice-models": voicecli.RunModels,
}

func main() {
	os.Exit(dispatch(os.Args))
}

func dispatch(argv []string) int {
	if len(argv) == 0 {
		printUsage()
		return 2
	}
	name := filepath.Base(argv[0])
	if fn, ok := commands[name]; ok {
		return fn(argv[1:])
	}
	if len(argv) >= 2 {
		if argv[1] == "-h" || argv[1] == "--help" || argv[1] == "help" {
			printUsage()
			return 0
		}
		if fn, ok := commands[argv[1]]; ok {
			return fn(argv[2:])
		}
		fmt.Fprintf(os.Stderr, "whombat-daemons: unknown command %q\n", argv[1])
		printUsage()
		return 2
	}
	printUsage()
	return 2
}

func printUsage() {
	names := make([]string, 0, len(commands))
	for k := range commands {
		names = append(names, k)
	}
	sort.Strings(names)
	fmt.Fprintf(os.Stderr, "usage: whombat-daemons <command> [flags]\ncommands: %s\n", strings.Join(names, ", "))
}
