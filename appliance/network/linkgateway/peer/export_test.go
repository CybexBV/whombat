package peer

import (
	"io"
	"time"
)

// NewLoopbackClient is NewClient for tests: a loopback link and any port.
func NewLoopbackClient(link Link, port uint16, timeout time.Duration, random io.Reader) (*Client, error) {
	return newClient(link, timeout, clientOptions{port: port, loopbackOK: true, random: random})
}

// ValidateLink is the link check NewClient makes.
func ValidateLink(l Link) error { return l.validate(false) }

// DecodeStrict is the strict decoder every message goes through.
var DecodeStrict = decodeStrict
