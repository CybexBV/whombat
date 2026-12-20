// Command whombat-tpm-policy maintains the inputs of the disk-unlock TPM2 policy. Root only.
package main

import (
	"os"

	"github.com/CybexBV/whombat/appliance/helper/internal/tpmpolicycmd"
)

func main() {
	os.Exit(tpmpolicycmd.Run(os.Args[1:]))
}
