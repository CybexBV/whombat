package adbcheck

import (
	"bytes"
	"context"
	"crypto"
	"crypto/md5"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"io"
	"math/big"
	"net"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

const banner = "device::ro.product.name=komodo;ro.product.model=Pixel 9 Pro XL;ro.product.device=komodo;features=cmd,shell_v2,delayed_ack"

var testKey = sync.OnceValue(func() *rsa.PrivateKey {
	k, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		panic(err)
	}
	return k
})

func TestFingerprint(t *testing.T) {
	// Synthetic modulus, with the expected fingerprint calculated separately.
	n := new(big.Int).Lsh(big.NewInt(1), 2048)
	n.Sub(n, big.NewInt(159))
	key := &rsa.PrivateKey{PublicKey: rsa.PublicKey{N: n, E: 65537}}
	if got := Fingerprint(key); got != "D3:BF:46:2C:7F:B9:48:09:52:D2:21:4C:48:E4:5B:3C" {
		t.Fatal(got)
	}
	for _, k := range []*rsa.PrivateKey{nil, {}, {PublicKey: rsa.PublicKey{N: big.NewInt(3), E: 65537}}} {
		if Fingerprint(k) != "" {
			t.Error("accepted unsupported public key")
		}
	}
}

// The test drives adbd's end synchronously. An unexpected extra OPEN,
// including any launch after a failed check, fails the final EOF check.
type phone struct {
	t *testing.T
	net.Conn
	cancel context.CancelFunc
	done   chan Result
	id     uint32
}

// A new pipe has no previous USB reply. Expire only clearPending's first
// read deadline immediately. TestDiscardPreviousUSBReply uses a plain pipe.
type cleanPipe struct {
	net.Conn
	expired bool
}

func (c *cleanPipe) SetReadDeadline(at time.Time) error {
	if !c.expired && !at.IsZero() {
		c.expired = true
		at = time.Now()
	}
	return c.Conn.SetReadDeadline(at)
}

func debug(t *testing.T, start bool) *phone {
	t.Helper()
	return debugWith(t, start, Check)
}

func debugWith(t *testing.T, start bool, run func(context.Context, net.Conn, *rsa.PrivateKey, bool) Result) *phone {
	t.Helper()
	k := testKey()
	host, device := net.Pipe()
	ctx, cancel := context.WithCancel(t.Context())
	p := &phone{t: t, Conn: device, cancel: cancel, done: make(chan Result, 1)}
	t.Cleanup(func() { cancel(); device.Close() })
	if err := device.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	go func() { p.done <- run(ctx, &cleanPipe{Conn: host}, k, start) }()
	if got := p.want("CNXN", 0x01000001, 4096); got != "host::features=shell_v2" {
		t.Fatal("unexpected host features")
	}
	return p
}

func (p *phone) want(cmd string, a, b uint32) string {
	p.t.Helper()
	var h [6]uint32
	if err := binary.Read(p, binary.LittleEndian, &h); err != nil {
		p.t.Fatal(cmd, err)
	}
	if h[0] != binary.LittleEndian.Uint32([]byte(cmd)) || h[1] != a || h[2] != b || h[3] > 4096 || h[5] != ^h[0] {
		p.t.Fatalf("expected %s %d %d, received %x", cmd, a, b, h)
	}
	data := make([]byte, h[3])
	if _, err := io.ReadFull(p, data); err != nil {
		p.t.Fatal(err)
	}
	for _, b := range data {
		h[4] -= uint32(b)
	}
	if h[4] != 0 {
		p.t.Fatal("incorrect ADB checksum")
	}
	return string(data)
}

func frame(cmd string, a, b uint32, data string) []byte {
	code := binary.LittleEndian.Uint32([]byte(cmd))
	var buf bytes.Buffer
	binary.Write(&buf, binary.LittleEndian, [6]uint32{code, a, b, uint32(len(data)), 0, ^code})
	buf.WriteString(data)
	return buf.Bytes()
}

func (p *phone) send(cmd string, a, b uint32, data string) {
	p.t.Helper()
	if _, err := p.Write(frame(cmd, a, b, data)); err != nil {
		p.t.Fatal(err)
	}
}

func (p *phone) finish(want Result) {
	p.t.Helper()
	if _, err := p.Read(make([]byte, 1)); err != io.EOF {
		p.t.Fatalf("expected host to close with no further commands, got %v", err)
	}
	select {
	case got := <-p.done:
		if !reflect.DeepEqual(got, want) {
			p.t.Fatalf("got %+v, want %+v", got, want)
		}
	case <-time.After(time.Second):
		p.t.Fatal("check did not return after close")
	}
}

func (p *phone) sign() {
	token := "01234567890123456789"
	p.send("AUTH", 1, 0, token)
	sig := p.want("AUTH", 2, 0)
	if err := rsa.VerifyPKCS1v15(&testKey().PublicKey, crypto.SHA1, []byte(token), []byte(sig)); err != nil {
		p.t.Fatal(err)
	}
}

func (p *phone) approval() {
	p.sign()
	p.send("AUTH", 1, 0, "98765432109876543210")
	pub, ok := strings.CutSuffix(p.want("AUTH", 3, 0), " whombat@whombat\x00")
	key, err := base64.StdEncoding.DecodeString(pub)
	if !ok || err != nil || len(key) != 524 || binary.LittleEndian.Uint32(key) != 64 || binary.LittleEndian.Uint32(key[520:]) != 65537 {
		p.t.Fatal("invalid Android public key")
	}
	hash := md5.Sum(key)
	if strings.ReplaceAll(fmt.Sprintf("% X", hash), " ", ":") != Fingerprint(testKey()) {
		p.t.Fatal("fingerprint does not match approval key")
	}
	for i, b := range testKey().N.Bytes() {
		if key[263-i] != b {
			p.t.Fatal("wrong public modulus")
		}
	}
}

func (p *phone) ready() { p.send("CNXN", 0x01000001, 1<<20, banner) }

func (p *phone) expectOpen(cmd command) {
	p.t.Helper()
	p.id++
	if p.want("OPEN", p.id, 0) != "shell,v2,raw:"+string(cmd)+"\x00" {
		p.t.Fatalf("unexpected command on stream %d", p.id)
	}
}

func (p *phone) open(cmd command) {
	p.t.Helper()
	p.expectOpen(cmd)
	p.send("OKAY", p.id+10, p.id, "")
}

func record(id byte, body string) string {
	return string(binary.LittleEndian.AppendUint32([]byte{id}, uint32(len(body)))) + body
}

func (p *phone) respond(cmd command, output string) {
	p.t.Helper()
	p.open(cmd)
	p.output(output)
}

func (p *phone) respondExit(cmd command, output string, code byte) {
	p.t.Helper()
	p.open(cmd)
	s := record(1, output) + record(3, string([]byte{code}))
	p.send("WRTE", p.id+10, p.id, s)
	if p.want("OKAY", p.id, p.id+10) != "" {
		p.t.Fatal("unexpected delayed ACK")
	}
	p.send("CLSE", p.id+10, p.id, "")
	if p.want("CLSE", p.id, p.id+10) != "" {
		p.t.Fatal("unexpected CLSE body")
	}
}

func (p *phone) diagnostics(gw, boot, res, netConn, radioUSB, hw string) {
	p.t.Helper()
	p.respond(diagGatewayCmd, gw)
	p.respond(diagBootCmd, boot)
	p.respond(diagResourcesCmd, res)
	p.respond(diagNetConnCmd, netConn)
	p.respond(diagRadioUSBCmd, radioUSB)
	p.respond(diagHardwareCmd, hw)
}

func (p *phone) output(output string) {
	p.t.Helper()
	// Split the first header and the last body across transport packets.
	s := record(1, output) + record(3, "\x00")
	for _, part := range []string{s[:3], s[3 : len(s)-1], s[len(s)-1:]} {
		p.send("WRTE", p.id+10, p.id, part)
		if p.want("OKAY", p.id, p.id+10) != "" {
			p.t.Fatal("unexpected delayed ACK")
		}
	}
	p.send("CLSE", p.id+10, p.id, "")
	if p.want("CLSE", p.id, p.id+10) != "" {
		p.t.Fatal("unexpected CLSE body")
	}
}
