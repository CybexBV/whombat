package adbwire

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"runtime"
	"sync"
	"time"
)

const (
	headerSize = 24
	maxPayload = 1 << 20
	chunkSize  = 16 << 10
)

type usbIO interface {
	submit(*urb) error
	reap(context.Context) (*urb, error)
	close()
}

// One outstanding request per direction keeps both memory and backpressure
// bounded. Only the completion loop reads the shared usbfs completion queue.
type endpoint struct {
	req  urb
	buf  [chunkSize]byte
	done chan struct{}
}

func (e *endpoint) transfer(ctx context.Context, usb usbIO, length int) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	e.req.length = int32(length)
	if err := usb.submit(&e.req); err != nil {
		return 0, err
	}
	select {
	case <-ctx.Done():
		return 0, ctx.Err()
	case <-e.done:
		if e.req.status != 0 || e.req.actual < 0 || int(e.req.actual) > length {
			return 0, errors.New("adbwire: USB transfer failed")
		}
		return int(e.req.actual), nil
	}
}

// Relay owns stream and closes it on every exit. Its Close must interrupt
// concurrent Read and Write calls, as for a net.Conn. A clean EOF from the
// computer ends the session. Cancellation returns ctx.Err().
func (d Device) Relay(ctx context.Context, stream io.ReadWriteCloser) error {
	if err := ctx.Err(); err != nil {
		stream.Close()
		return err
	}
	fd, err := d.open()
	if err != nil {
		stream.Close()
		return err
	}
	return d.relay(ctx, stream, fd)
}

func (d Device) relay(ctx context.Context, stream io.ReadWriteCloser, usb usbIO) error {
	var pins runtime.Pinner
	defer pins.Unpin()
	// Closing usbfs cancels pending requests and releases just our claim.
	// Keep both requests and their embedded buffers pinned until then.
	defer usb.close()
	makeEndpoint := func(addr byte) *endpoint {
		e := &endpoint{done: make(chan struct{})}
		e.req = urb{kind: bulk, endpoint: addr, buffer: &e.buf[0]}
		pins.Pin(e)
		return e
	}
	in, out := makeEndpoint(d.in), makeEndpoint(d.out)
	work, cancel := context.WithCancel(ctx)
	results := make(chan error, 3)
	var wg sync.WaitGroup
	wg.Go(func() { results <- receive(work, usb, in, stream) })
	wg.Go(func() { results <- send(work, usb, out, stream, d.packet) })
	wg.Go(func() { results <- completions(work, usb, in, out) })

	var err error
	select {
	case <-ctx.Done():
	case err = <-results:
	}
	cancel()
	stream.Close()
	wg.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return err
}

func completions(ctx context.Context, usb usbIO, in, out *endpoint) error {
	for {
		req, err := usb.reap(ctx)
		if err != nil {
			return err
		}
		var e *endpoint
		switch req {
		case &in.req:
			e = in
		case &out.req:
			e = out
		default:
			return errors.New("adbwire: unknown USB request")
		}
		select {
		case e.done <- struct{}{}:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func receive(ctx context.Context, usb usbIO, in *endpoint, stream io.Writer) error {
	for {
		n, err := in.transfer(ctx, usb, len(in.buf))
		if err != nil {
			return err
		}
		if n == 0 {
			continue
		}
		written, err := stream.Write(in.buf[:n])
		if err != nil {
			return err
		}
		if written != n {
			return io.ErrShortWrite
		}
	}
}

// USB ADB writes the header separately. A payload that fills the last
// USB packet needs a zero-length packet to mark its end.
func send(ctx context.Context, usb usbIO, out *endpoint, stream io.Reader, packet int) error {
	write := func(n int) error {
		// A stalled write also prevents reading EOF from the computer.
		deadline, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		written, err := out.transfer(deadline, usb, n)
		if err == nil && written != n {
			return io.ErrShortWrite
		}
		return err
	}
	for {
		header := out.buf[:headerSize]
		if _, err := io.ReadFull(stream, header); err != nil {
			if err == io.EOF {
				return nil
			}
			return err
		}
		le := binary.LittleEndian
		size := le.Uint32(header[12:])
		if size > maxPayload || le.Uint32(header[20:]) != ^le.Uint32(header[:4]) {
			return errors.New("adbwire: invalid ADB header")
		}
		if err := write(headerSize); err != nil {
			return err
		}
		for left := int(size); left > 0; {
			n := min(left, len(out.buf))
			if _, err := io.ReadFull(stream, out.buf[:n]); err != nil {
				if err == io.EOF {
					return io.ErrUnexpectedEOF
				}
				return err
			}
			if err := write(n); err != nil {
				return err
			}
			left -= n
		}
		if size > 0 && int(size)%packet == 0 {
			if err := write(0); err != nil {
				return err
			}
		}
	}
}
