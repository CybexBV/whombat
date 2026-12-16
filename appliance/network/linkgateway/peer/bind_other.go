//go:build !linux

package peer

import (
	"errors"
	"syscall"
)

// bindToInterface needs Linux's SO_BINDTODEVICE; the box runs Linux.
func bindToInterface(syscall.RawConn, string) error {
	return errors.New("linkgateway: binding to an interface needs Linux")
}
