package adbcheck

import (
	"encoding/binary"
	"net"
	"strings"
	"testing"
	"time"
)

func TestApprovalPendingOrDenied(t *testing.T) {
	for _, reject := range []bool{false, true} {
		p := debug(t, true)
		p.approval()
		if reject {
			p.send("AUTH", 1, 0, "12345678901234567890")
		} else {
			p.cancel()
		}
		p.finish(Result{State: "unauthorized", Result: "blocked"})
	}
}

func TestCancelDuringHandshake(t *testing.T) {
	p := debug(t, false)
	p.cancel()
	p.finish(Result{State: "unavailable"})
}

func TestRejectUnexpectedDevice(t *testing.T) {
	for _, b := range []string{
		strings.Replace(banner, "Pixel 9 Pro XL", "Pixel 9 Pro", 1),
		strings.Replace(banner, "device=komodo", "device=other", 1),
		strings.Replace(banner, "device::", "recovery::", 1),
		strings.Replace(banner, "shell_v2", "no_shell_v2", 1),
		banner + ";ro.product.model=Pixel 9 Pro XL",
		banner + "\x00private",
	} {
		p := debug(t, true)
		p.sign()
		p.send("CNXN", 0x01000001, 1<<20, b)
		p.finish(Result{State: "unavailable", Result: "blocked"})
	}
}

func TestMalformedHandshake(t *testing.T) {
	badMagic := frame("AUTH", 1, 0, "01234567890123456789")
	badMagic[20] ^= 1
	badSum := frame("AUTH", 1, 0, "01234567890123456789")
	badSum[16] = 1
	huge := frame("AUTH", 1, 0, "")
	binary.LittleEndian.PutUint32(huge[12:], ^uint32(0))
	for _, data := range [][]byte{
		badMagic[:24], badSum, huge,
		frame("AUTH", 1, 0, "short"),
		frame("AUTH", 2, 0, "01234567890123456789"),
		frame("CNXN", 0x01000001, 1<<20, banner),
		frame("OPEN", 42, 0, "shell:private"),
	} {
		p := debug(t, true)
		if _, err := p.Write(data); err != nil {
			t.Fatal(err)
		}
		p.finish(Result{State: "unavailable", Result: "blocked"})
	}
}

func TestRejectStreamViolations(t *testing.T) {
	for _, tc := range []struct {
		name string
		send func(*phone)
	}{
		{"wrong stream", func(p *phone) { p.send("WRTE", 11, 2, "private") }},
		{"wrong sender", func(p *phone) { p.send("WRTE", 12, 1, "private") }},
		{"unexpected command", func(p *phone) { p.send("OPEN", 11, 1, "shell:private") }},
		{"empty write", func(p *phone) { p.send("WRTE", 11, 1, "") }},
		{"too much data", func(p *phone) {
			p.send("WRTE", 11, 1, strings.Repeat("x", 4096))
			p.want("OKAY", 1, 11)
			p.send("WRTE", 11, 1, "x")
		}},
		{"too many packets", func(p *phone) {
			for range 64 {
				p.send("WRTE", 11, 1, "x")
				p.want("OKAY", 1, 11)
			}
		}},
		{"canceled", func(p *phone) { p.cancel() }},
		{"stderr with valid output", func(p *phone) {
			p.send("WRTE", 11, 1, record(1, present)+record(2, "private")+record(3, "\x00"))
			p.want("OKAY", 1, 11)
			p.send("CLSE", 11, 1, "")
			p.want("CLSE", 1, 11)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := debug(t, true)
			p.sign()
			p.ready()
			p.open(packageInfo)
			tc.send(p)
			p.finish(Result{State: "unavailable", Result: "blocked"})
		})
	}
}

func TestShellRecords(t *testing.T) {
	okExit := record(3, "\x00")
	data := record(1, "a") + record(1, "b")
	if got, ok := shellOutput([]byte(data + okExit)); !ok || got != "ab" {
		t.Fatal(got, ok)
	}
	for _, stream := range []string{
		"", data, data + record(3, "\x01"), data + record(3, ""), data + record(3, "\x00\x00"),
		data + okExit + okExit, okExit + data, data + okExit + "x", record(0, "private") + okExit,
		"\x01\xff\xff\xff\xff", data + okExit[:5],
	} {
		if got, ok := shellOutput([]byte(stream)); ok || got != "" {
			t.Fatal("accepted malformed shell stream")
		}
	}
}

func TestPixelRepeatsCloseBeforeNextOpenReply(t *testing.T) {
	p := debug(t, false)
	p.sign()
	p.ready()
	p.respond(packageInfo, present)
	for _, next := range []struct {
		cmd    command
		output string
	}{
		{serviceInfo, active},
		{callInfo, dual},
		{diagGatewayCmd, ""},
		{diagBootCmd, ""},
		{diagResourcesCmd, ""},
		{diagNetConnCmd, ""},
		{diagRadioUSBCmd, ""},
		{diagHardwareCmd, ""},
	} {
		p.expectOpen(next.cmd)
		for range p.id {
			p.send("CLSE", p.id+9, p.id-1, "")
		}
		p.send("OKAY", p.id+10, p.id, "")
		p.output(next.output)
	}
	p.finish(Result{
		State:   "ready",
		Version: "0.19.0",
		Running: new(true),
		Idle:    new(true),
		Diagnostics: &Diagnostics{
			Complete: true,
			Gateway: &GatewayDiag{
				Installed: new(true),
				Services:  &ServicesDiag{RecoveryRunning: new(true)},
			},
			Recovery: &RecoveryDiag{
				Status:            "healthy",
				CanStart:          false,
				RecommendedAction: "none",
			},
		},
	})
}

func TestRejectInvalidCloseBeforeOpenReply(t *testing.T) {
	for _, tc := range []struct {
		name          string
		remote, local uint32
		body          string
		flood         bool
	}{
		{"wrong sender", 12, 1, "", false},
		{"wrong stream", 11, 2, "", false},
		{"payload", 11, 1, "x", false},
		{"too many duplicates", 11, 1, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := debug(t, true)
			p.sign()
			p.ready()
			p.respond(packageInfo, present)
			p.expectOpen(serviceInfo)
			if tc.flood {
				for range maxPackets {
					p.send("CLSE", 11, 1, "")
				}
			}
			p.send("CLSE", tc.remote, tc.local, tc.body)
			p.finish(Result{State: "unavailable", Version: "0.19.0", Result: "blocked"})
		})
	}
}

func TestDiscardPreviousUSBReply(t *testing.T) {
	for _, tc := range []struct {
		name string
		data []byte
		want bool
	}{
		{"partial previous payload", []byte("unfinished"), true},
		{"late close", frame("CLSE", 14, 4, ""), true},
		{"too much queued input", make([]byte, 64<<10), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			host, device := net.Pipe()
			defer host.Close()
			defer device.Close()
			if err := device.SetWriteDeadline(time.Now().Add(2 * time.Second)); err != nil {
				t.Fatal(err)
			}
			done := make(chan bool, 1)
			go func() { done <- (&client{conn: host}).clearPending() }()
			if _, err := device.Write(tc.data); err != nil {
				t.Fatal(err)
			}
			if got := <-done; got != tc.want {
				t.Fatalf("clearPending = %v", got)
			}
		})
	}
}
