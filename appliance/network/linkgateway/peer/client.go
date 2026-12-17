package peer

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"regexp"
	"sync"
	"syscall"
	"time"
)

// Deadlines (docs/link-gateway-protocol.md 2.1).
const (
	DefaultTimeout = 5 * time.Second
	MaxTimeout     = 30 * time.Second
	dialTimeout    = 2 * time.Second
	roundTrip      = 3 * time.Second
	maxHeaderBytes = 4096
)

// The client's errors. PhoneError matches the first six with errors.Is.
var (
	ErrNotEnabled     = errors.New("linkgateway: Whombat over USB is off on the Pixel")
	ErrUnknownKey     = errors.New("linkgateway: the Pixel has no pairing with this code")
	ErrBadBox         = errors.New("linkgateway: the Pixel couldn't open the request")
	ErrStaleChallenge = errors.New("linkgateway: the challenge was used or expired")
	ErrSlowDown       = errors.New("linkgateway: the Pixel asked to slow down")
	ErrRefused        = errors.New("linkgateway: the Pixel refused the request")
	ErrBadReply       = errors.New("linkgateway: the Pixel's reply isn't valid")
	ErrUnreachable    = errors.New("linkgateway: the Pixel didn't answer")
)

// PhoneError is a refusal from the Pixel: a plain error reply, or an error
// inside the reply box (Sealed). A plain one may come from anyone on the link.
type PhoneError struct {
	Code        string
	RetryAfterS int
	Sealed      bool
}

func (e *PhoneError) Error() string {
	if e.RetryAfterS > 0 {
		return fmt.Sprintf("linkgateway: the Pixel said %s (retry after %d s)", e.Code, e.RetryAfterS)
	}
	return "linkgateway: the Pixel said " + e.Code
}

// Is matches the sentinel for the code.
func (e *PhoneError) Is(target error) bool {
	switch e.Code {
	case "not_enabled":
		return target == ErrNotEnabled
	case "unknown_key":
		return target == ErrUnknownKey
	case "bad_box":
		return target == ErrBadBox
	case "stale_challenge":
		return target == ErrStaleChallenge
	case "slow_down":
		return target == ErrSlowDown
	}
	return target == ErrRefused
}

// StateOf is the control socket's phone.state for an exchange's error:
// ready, not_enabled, wrong_key, slow_down or unreachable.
func StateOf(err error) string {
	switch {
	case err == nil:
		return "ready"
	case errors.Is(err, ErrNotEnabled):
		return "not_enabled"
	case errors.Is(err, ErrUnknownKey), errors.Is(err, ErrBadBox):
		return "wrong_key"
	case errors.Is(err, ErrSlowDown):
		return "slow_down"
	}
	return "unreachable"
}

// Link is the USB network to one Pixel, as the daemon found it: the
// interface, the box's address on it and the Pixel's (its DHCP router).
type Link struct {
	Interface string
	Local     netip.Addr
	Peer      netip.Addr
}

var interfaceName = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,15}$`)

// validate keeps the client on a private IPv4 link. loopbackOK is for tests.
func (l Link) validate(loopbackOK bool) error {
	if !interfaceName.MatchString(l.Interface) || l.Interface == "." || l.Interface == ".." {
		return fmt.Errorf("linkgateway: %q isn't an interface name", l.Interface)
	}
	for _, a := range []netip.Addr{l.Local, l.Peer} {
		if !a.Is4() || !(a.IsPrivate() || loopbackOK && a.IsLoopback()) {
			return fmt.Errorf("linkgateway: %s isn't a private IPv4 address", a)
		}
	}
	if l.Local == l.Peer && !loopbackOK {
		return errors.New("linkgateway: the Pixel's address is the box's own")
	}
	return nil
}

// Client talks to one Pixel over one USB link. It is safe for concurrent use;
// each authenticated exchange has its own challenge.
type Client struct {
	link      Link
	peer      netip.AddrPort
	base      string
	timeout   time.Duration
	random    io.Reader
	transport *http.Transport
	http      *http.Client
	closeOnce sync.Once
}

// NewClient makes a client for one link. timeout bounds each whole exchange:
// 0 is DefaultTimeout, and it can't be over MaxTimeout.
func NewClient(link Link, timeout time.Duration) (*Client, error) {
	return newClient(link, timeout, clientOptions{port: Port})
}

type clientOptions struct {
	port       uint16
	loopbackOK bool
	random     io.Reader
}

func newClient(link Link, timeout time.Duration, o clientOptions) (*Client, error) {
	if err := link.validate(o.loopbackOK); err != nil {
		return nil, err
	}
	if timeout == 0 {
		timeout = DefaultTimeout
	}
	if timeout < 0 || timeout > MaxTimeout {
		return nil, fmt.Errorf("linkgateway: a timeout of %s isn't 0…%s", timeout, MaxTimeout)
	}
	if o.random == nil {
		o.random = rand.Reader
	}
	c := &Client{
		link:    link,
		peer:    netip.AddrPortFrom(link.Peer, o.port),
		timeout: timeout,
		random:  o.random,
	}
	c.base = "http://" + c.peer.String()
	c.transport = &http.Transport{
		Proxy:                  nil,
		DialContext:            c.dial,
		Protocols:              http1Only(),
		DisableCompression:     true,
		MaxIdleConns:           1,
		MaxIdleConnsPerHost:    1,
		MaxConnsPerHost:        2,
		IdleConnTimeout:        8 * time.Second,
		ResponseHeaderTimeout:  roundTrip,
		ExpectContinueTimeout:  0,
		MaxResponseHeaderBytes: maxHeaderBytes,
	}
	c.http = &http.Client{
		Transport: c.transport,
		// A redirect would send the request somewhere else: never follow one.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return c, nil
}

// http1Only keeps the client on plain HTTP/1.1: the Pixel speaks nothing else.
func http1Only() *http.Protocols {
	p := new(http.Protocols)
	p.SetHTTP1(true)
	return p
}

// dial ignores DNS and the address it is given: it only ever reaches the
// fixed peer, from the local address, through the interface.
func (c *Client) dial(ctx context.Context, _, addr string) (net.Conn, error) {
	if addr != c.peer.String() {
		return nil, fmt.Errorf("linkgateway: won't dial %q", addr)
	}
	d := net.Dialer{
		Timeout:   dialTimeout,
		LocalAddr: &net.TCPAddr{IP: c.link.Local.AsSlice()},
		KeepAlive: -1,
		Control: func(_, _ string, rc syscall.RawConn) error {
			return bindToInterface(rc, c.link.Interface)
		},
	}
	return d.DialContext(ctx, "tcp4", c.peer.String())
}

// Close drops the idle connection.
func (c *Client) Close() {
	c.closeOnce.Do(c.transport.CloseIdleConnections)
}

// Status reads the Pixel's report. It changes nothing on the Pixel.
func (c *Client) Status(ctx context.Context, s Secret) (Report, error) {
	r, err := c.exchange(ctx, s, Request{Op: OpStatus})
	if err != nil {
		return Report{}, err
	}
	return *r.Report, nil
}

// Guard holds the failover guard for holdS seconds from now (0 releases it).
func (c *Client) Guard(ctx context.Context, s Secret, holdS int) (GuardState, error) {
	r, err := c.exchange(ctx, s, Request{Op: OpGuard, HoldS: &holdS})
	if err != nil {
		return GuardState{}, err
	}
	return *r.Guard, nil
}

// Action asks the Pixel to start one action. The answer says whether it
// started; how it ended is in the next report's last_action. An action is
// never sent twice: when the answer is lost, read the status.
func (c *Client) Action(ctx context.Context, s Secret, a Action) (ActionResult, error) {
	r, err := c.exchange(ctx, s, Request{Op: OpAction, Action: &a})
	if err != nil {
		return ActionResult{}, err
	}
	return *r.Result, nil
}

// Unpair asks the Pixel to forget the pairing and turn Whombat over USB off.
func (c *Client) Unpair(ctx context.Context, s Secret) error {
	_, err := c.exchange(ctx, s, Request{Op: OpUnpair})
	return err
}

// exchange is one challenge and one sealed request and reply.
func (c *Client) exchange(ctx context.Context, s Secret, req Request) (Reply, error) {
	if err := req.Validate(); err != nil {
		return Reply{}, err
	}
	plain, err := json.Marshal(req)
	if err != nil || len(plain) > MaxRequestPlain {
		return Reply{}, fmt.Errorf("linkgateway: the request doesn't fit: %w", err)
	}
	ctx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()

	keyID := s.KeyID()
	var ch ChallengeReply
	if err := c.post(ctx, PathChallenge, ChallengeRequest{V: ProtocolVersion, KeyID: keyID}, MaxChallengeReply, &ch); err != nil {
		return Reply{}, err
	}
	if err := ch.Validate(); err != nil {
		return Reply{}, fmt.Errorf("%w: %v", ErrBadReply, err)
	}
	var ex Exchange
	if _, err := hex.Decode(ex.Challenge[:], []byte(ch.Challenge)); err != nil {
		return Reply{}, fmt.Errorf("%w: %v", ErrBadReply, err)
	}
	if _, err := io.ReadFull(c.random, ex.Nonce[:]); err != nil {
		return Reply{}, fmt.Errorf("linkgateway: no random nonce: %w", err)
	}

	out := ExchangeRequest{
		V:         ProtocolVersion,
		KeyID:     keyID,
		Challenge: ch.Challenge,
		Nonce:     hex.EncodeToString(ex.Nonce[:]),
		Box:       base64.StdEncoding.EncodeToString(s.Seal(ToPhone, ex, plain)),
	}
	var in ExchangeReply
	if err := c.post(ctx, PathExchange, out, MaxExchangeReply, &in); err != nil {
		return Reply{}, err
	}
	if err := in.Validate(); err != nil {
		return Reply{}, fmt.Errorf("%w: %v", ErrBadReply, err)
	}
	box, _ := decodeBox(in.Box, MaxReplyPlain)
	opened, err := s.Open(ToDaemon, ex, box)
	if err != nil {
		return Reply{}, fmt.Errorf("%w: %v", ErrBadReply, err)
	}
	var reply Reply
	if err := decodeStrict(opened, &reply); err != nil {
		return Reply{}, fmt.Errorf("%w: %v", ErrBadReply, err)
	}
	if err := reply.ValidateFor(req.Op); err != nil {
		return Reply{}, fmt.Errorf("%w: %v", ErrBadReply, err)
	}
	if reply.Op == OpError {
		return Reply{}, &PhoneError{Code: reply.Error, Sealed: true}
	}
	return reply, nil
}

// post sends one envelope and reads one reply of at most limit bytes: the
// expected one on 200, a plain error otherwise.
func (c *Client) post(ctx context.Context, path string, body any, limit int, out any) error {
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+path, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUnreachable, err)
	}
	defer resp.Body.Close()
	got, err := io.ReadAll(io.LimitReader(resp.Body, int64(limit)+1))
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUnreachable, err)
	}
	if resp.StatusCode != http.StatusOK {
		var e ErrorReply
		if len(got) > MaxErrorReply {
			return fmt.Errorf("%w: a %d reply over %d bytes", ErrBadReply, resp.StatusCode, MaxErrorReply)
		}
		if err := decodeStrict(got, &e); err != nil {
			return fmt.Errorf("%w: a %d reply: %v", ErrBadReply, resp.StatusCode, err)
		}
		if err := e.Validate(); err != nil {
			return fmt.Errorf("%w: a %d reply: %v", ErrBadReply, resp.StatusCode, err)
		}
		pe := &PhoneError{Code: e.Error}
		if e.RetryAfterS != nil {
			pe.RetryAfterS = *e.RetryAfterS
		}
		return pe
	}
	if len(got) > limit {
		return fmt.Errorf("%w: over %d bytes", ErrBadReply, limit)
	}
	if err := decodeStrict(got, out); err != nil {
		return fmt.Errorf("%w: %v", ErrBadReply, err)
	}
	return nil
}
