package peer

import "syscall"

// bindToInterface ties the socket to the USB interface, so the connection
// can't leave through Wi-Fi or Ethernet whatever the routing table says.
// Since Linux 5.7 this needs no privilege.
func bindToInterface(rc syscall.RawConn, name string) error {
	var err error
	if cerr := rc.Control(func(fd uintptr) {
		err = syscall.SetsockoptString(int(fd), syscall.SOL_SOCKET, syscall.SO_BINDTODEVICE, name)
	}); cerr != nil {
		return cerr
	}
	return err
}
