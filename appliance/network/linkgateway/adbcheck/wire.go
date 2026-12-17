package adbcheck

import (
	"encoding/binary"
	"errors"
	"io"
	"net"
	"os"
	"time"
)

const (
	version    = 0x01000001
	maxPayload = 4096
	maxPackets = 64
)

type client struct {
	conn         net.Conn
	local        uint32
	closedRemote uint32
}

type packet struct {
	command    string
	arg0, arg1 uint32
	data       []byte
}

// The USB interface can retain a partial reply after the previous client
// disconnected. Before our first CNXN nothing on the wire is ours. Discard
// only a bounded amount and require the input to go quiet before signing.
func (c *client) clearPending() bool {
	if err := c.conn.SetReadDeadline(time.Now().Add(100 * time.Millisecond)); err != nil {
		return false
	}
	_, err := io.CopyN(io.Discard, c.conn, 64<<10)
	return errors.Is(err, os.ErrDeadlineExceeded) && c.conn.SetReadDeadline(time.Time{}) == nil
}

func checksum(data []byte) uint32 {
	var sum uint32
	for _, b := range data {
		sum += uint32(b)
	}
	return sum
}

func (c *client) send(command string, arg0, arg1 uint32, data []byte) bool {
	if len(data) > maxPayload {
		return false
	}
	b := make([]byte, 24+len(data))
	copy(b, command)
	le := binary.LittleEndian
	le.PutUint32(b[4:], arg0)
	le.PutUint32(b[8:], arg1)
	le.PutUint32(b[12:], uint32(len(data)))
	le.PutUint32(b[16:], checksum(data))
	le.PutUint32(b[20:], ^le.Uint32(b))
	copy(b[24:], data)
	n, err := c.conn.Write(b)
	return err == nil && n == len(b)
}

func (c *client) receive() (packet, bool) {
	var b [24]byte
	if _, err := io.ReadFull(c.conn, b[:]); err != nil {
		return packet{}, false
	}
	le := binary.LittleEndian
	size, sum := le.Uint32(b[12:]), le.Uint32(b[16:])
	if le.Uint32(b[20:]) != ^le.Uint32(b[:]) || size > maxPayload {
		return packet{}, false
	}
	data := make([]byte, size)
	// Modern adbd can omit checksums.
	if _, err := io.ReadFull(c.conn, data); err != nil || (sum != 0 && checksum(data) != sum) {
		return packet{}, false
	}
	return packet{string(b[:4]), le.Uint32(b[4:]), le.Uint32(b[8:]), data}, true
}

type execStatus int

const (
	execBroken execStatus = iota
	execFailed
	execOK
)

func (c *client) run(cmd command) (string, bool) {
	out, st := c.exec(cmd)
	return out, st == execOK
}

// Only one stream is open at a time. Without delayed ACKs, each WRTE
// needs its own OKAY.
func (c *client) exec(cmd command) (string, execStatus) {
	c.local++
	if !c.send("OPEN", c.local, 0, []byte("shell,v2,raw:"+cmd+"\x00")) {
		return "", execBroken
	}
	p, ok := c.receive()
	// Android can repeat the last CLSE before acknowledging the next OPEN.
	// Each late ACK can prompt another close. Ignore only empty repeats
	// for the exact stream we just closed, never a reply to this OPEN.
	for repeats := 0; ok && p.command == "CLSE"; repeats++ {
		if repeats >= maxPackets || c.closedRemote == 0 || p.arg0 != c.closedRemote || p.arg1 != c.local-1 || len(p.data) != 0 {
			return "", execBroken
		}
		p, ok = c.receive()
	}
	if !ok || p.command != "OKAY" || p.arg0 == 0 || p.arg1 != c.local || len(p.data) != 0 {
		return "", execBroken
	}
	remote := p.arg0
	var stream []byte
	for range maxPackets {
		p, ok := c.receive()
		if !ok || p.arg0 != remote || p.arg1 != c.local {
			return "", execBroken
		}
		switch p.command {
		case "WRTE":
			if len(p.data) == 0 || len(stream)+len(p.data) > maxPayload || !c.send("OKAY", c.local, remote, nil) {
				return "", execBroken
			}
			stream = append(stream, p.data...)
		case "CLSE":
			if len(p.data) != 0 || !c.send("CLSE", c.local, remote, nil) {
				return "", execBroken
			}
			c.closedRemote = remote
			out, ok := shellOutput(stream)
			if !ok {
				return "", execFailed
			}
			return out, execOK
		default:
			return "", execBroken
		}
	}
	return "", execBroken
}

// A shell v2 record can span USB packets. Require stdout followed by
// exactly one successful exit. Never forward stderr or partial output.
func shellOutput(stream []byte) (string, bool) {
	var out []byte
	for len(stream) >= 5 {
		id, n := stream[0], binary.LittleEndian.Uint32(stream[1:])
		stream = stream[5:]
		if n > uint32(len(stream)) {
			return "", false
		}
		switch id {
		case 1:
			out = append(out, stream[:n]...)
		case 3:
			if n == 1 && len(stream) == 1 && stream[0] == 0 {
				return string(out), true
			}
			return "", false
		default:
			return "", false
		}
		stream = stream[n:]
	}
	return "", false
}
