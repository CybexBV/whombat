package netconfig

import (
	"bytes"
	"os"
	"path/filepath"
)

// PixelUSB identifies phone links that networkd keeps separate from a cable.
// Only the encrypted exchange can tell us whether this is the paired phone.
func PixelUSB(netDir string) bool {
	device := filepath.Join(netDir, "device")
	driver, err := os.Readlink(filepath.Join(device, "driver"))
	if err != nil {
		return false
	}
	switch filepath.Base(driver) {
	case "cdc_ncm", "rndis_host":
		alias, err := os.ReadFile(filepath.Join(device, "modalias"))
		return err == nil && bytes.HasPrefix(alias, []byte("usb:v18D1p"))
	}
	return false
}
