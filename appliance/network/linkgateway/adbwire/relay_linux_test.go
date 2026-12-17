package adbwire

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"os"
	"slices"
	"testing"
	"testing/synctest"
	"time"
	"unsafe"
)

type fakeUSB struct {
	in, out, completed chan *urb
	closed             bool
}

func (f *fakeUSB) submit(req *urb) error {
	switch req.endpoint {
	case 0x83:
		f.in <- req
	case 2:
		f.out <- req
	default:
		return errors.New("wrong endpoint")
	}
	return nil
}

func (f *fakeUSB) reap(ctx context.Context) (*urb, error) {
	select {
	case req := <-f.completed:
		return req, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (f *fakeUSB) close() { f.closed = true }

func next[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case x := <-ch:
		return x
	case <-time.After(2 * time.Second):
		t.Fatal("relay stalled")
		panic("unreachable")
	}
}

func start(t *testing.T) (*fakeUSB, net.Conn, context.CancelFunc, <-chan error) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	host, stream := net.Pipe()
	t.Cleanup(func() { host.Close() })
	if err := host.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	f := &fakeUSB{in: make(chan *urb, 1), out: make(chan *urb, 1), completed: make(chan *urb, 2)}
	d := Device{in: 0x83, out: 2, packet: 512}
	done := make(chan error, 1)
	go func() { done <- d.relay(ctx, stream, f) }()
	return f, host, cancel, done
}

func header(n int) []byte {
	b := make([]byte, 24)
	copy(b, "WRTE")
	binary.LittleEndian.PutUint32(b[12:], uint32(n))
	binary.LittleEndian.PutUint32(b[20:], ^binary.LittleEndian.Uint32(b))
	return b
}

func data(req *urb) []byte { return unsafe.Slice(req.buffer, req.length) }

func TestRelayBothDirections(t *testing.T) {
	f, host, _, done := start(t)
	// A pending read must not stop a host write, or vice versa.
	in := next(t, f.in)
	payload := bytes.Repeat([]byte{1, 2, 3, 4}, (16384+512)/4)
	raw := slices.Concat(header(len(payload)), payload, header(0), header(3), []byte("abc"))
	sent := make(chan error, 1)
	go func() {
		_, err := io.Copy(host, bytes.NewReader(raw))
		sent <- err
	}()
	out := next(t, f.out)
	for _, part := range []string{"", "reply", " bytes"} {
		if in.kind != bulk || in.length != 16384 {
			t.Fatal("wrong read request")
		}
		in.actual = int32(copy(data(in), part))
		f.completed <- in
		received := make([]byte, len(part))
		if _, err := io.ReadFull(host, received); err != nil || string(received) != part {
			t.Fatalf("wrong reply: %v", err)
		}
		in = next(t, f.in)
	}

	for i, size := range []int{24, 16384, 512, 0, 24, 24, 3} {
		if i != 0 {
			out = next(t, f.out)
		}
		if out.kind != bulk || int(out.length) != size || !bytes.Equal(data(out), raw[:size]) {
			t.Fatalf("wrong transfer %d", i)
		}
		raw = raw[size:]
		out.actual = out.length
		f.completed <- out
	}
	if err := next(t, sent); err != nil {
		t.Fatal(err)
	}
	host.Close()
	if err := next(t, done); err != nil || !f.closed {
		t.Fatalf("unclean EOF: %v", err)
	}
}

func TestRelayMalformedInput(t *testing.T) {
	badMagic := header(1)
	badMagic[20] ^= 1
	for _, tc := range []struct {
		input       []byte
		wroteHeader bool
	}{
		{badMagic, false}, {header(maxPayload + 1), false}, {header(0)[:23], false},
		{header(1), true}, {append(header(2), 1), true},
	} {
		f, host, _, done := start(t)
		if tc.wroteHeader {
			if _, err := host.Write(tc.input[:24]); err != nil {
				t.Fatal(err)
			}
			out := next(t, f.out)
			out.actual = out.length
			f.completed <- out
			tc.input = tc.input[24:]
		}
		if len(tc.input) > 0 {
			if _, err := host.Write(tc.input); err != nil {
				t.Fatal(err)
			}
		}
		host.Close()
		if err := next(t, done); err == nil || !f.closed || len(f.out) > 0 {
			t.Fatal("failed to reject malformed input")
		}
	}
}

func TestRelayCancellation(t *testing.T) {
	for _, mode := range []string{"silent", "blocked USB write", "blocked stream write"} {
		t.Run(mode, func(t *testing.T) {
			f, host, cancel, done := start(t)
			in := next(t, f.in)
			switch mode {
			case "blocked USB write":
				if _, err := host.Write(header(0)); err != nil {
					t.Fatal(err)
				}
				next(t, f.out)
			case "blocked stream write":
				in.actual = 2
				f.completed <- in
				// Consume one byte so net.Pipe is stuck writing the other.
				if _, err := io.ReadFull(host, make([]byte, 1)); err != nil {
					t.Fatal(err)
				}
			}
			cancel()
			if err := next(t, done); err != context.Canceled || !f.closed {
				t.Fatalf("did not stop cleanly: %v", err)
			}
			if _, err := host.Read(make([]byte, 1)); err != io.EOF {
				t.Fatal("stream still open")
			}
		})
	}
}

func TestRelayUSBFailure(t *testing.T) {
	for _, mode := range []string{"short write", "read overflow", "failed read", "unknown completion"} {
		t.Run(mode, func(t *testing.T) {
			f, host, _, done := start(t)
			req := next(t, f.in)
			switch mode {
			case "short write":
				if _, err := host.Write(header(0)); err != nil {
					t.Fatal(err)
				}
				req = next(t, f.out)
				req.actual = req.length - 1
			case "read overflow":
				req.actual = req.length + 1
			case "failed read":
				req.status = -1
			case "unknown completion":
				req = &urb{}
			}
			f.completed <- req
			if err := next(t, done); err == nil || !f.closed {
				t.Fatal("USB error ignored")
			}
			if _, err := host.Read(make([]byte, 1)); err != io.EOF {
				t.Fatal("stream still open")
			}
		})
	}
}

func TestRelayClosesStreamOnSetupFailure(t *testing.T) {
	host, stream := net.Pipe()
	defer host.Close()
	if err := host.SetWriteDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if err := (Device{}).Relay(t.Context(), stream); err == nil {
		t.Fatal("accepted empty device")
	}
	if _, err := host.Write(nil); err != io.ErrClosedPipe {
		t.Fatal("stream still open")
	}
}

func TestSilentWriteTimesOut(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f, host, _, done := start(t)
		if _, err := host.Write(header(0)); err != nil {
			t.Fatal(err)
		}
		next(t, f.out)
		if err := <-done; err != context.DeadlineExceeded || !f.closed {
			t.Fatalf("silent write: %v", err)
		}
	})
}

func TestPollStopsOnSilentFD(t *testing.T) {
	// A pipe's read end never reports POLLOUT. Exercise the real poll loop
	// with no USB hardware and no completion to wake it up.
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	defer w.Close()
	ctx, cancel := context.WithTimeout(t.Context(), time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := usbFD(r.Fd()).reap(ctx)
		done <- err
	}()
	if err := next(t, done); err != context.DeadlineExceeded {
		t.Fatalf("silent poll: %v", err)
	}
}
