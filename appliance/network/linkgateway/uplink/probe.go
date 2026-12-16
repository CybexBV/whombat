package uplink

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

const (
	maxProbeBodyBytes = 4096
	probeUserAgent    = "whombat-link-gateway-probe/1"
)

// ProbeDialConfig specifies how probe sockets are pinned to a single physical interface.
type ProbeDialConfig struct {
	Interface string
	LocalIP   netip.Addr
	FWMark    uint32
	IPv4Only  bool
}

// Prober executes interface-bound public HTTPS reachability probes.
type Prober interface {
	Probe(ctx context.Context, dialCfg ProbeDialConfig, role LinkRole, opts ProbeOptions) ProbeResult
}

// HTTPProber performs real HTTPS probes bound to a specific interface via SO_BINDTODEVICE
// (and optional SO_MARK for standby USB policy routing), using an interface-bound pure-Go DNS
// resolver so lookups never leak across uplinks through the system stub resolver.
type HTTPProber struct {
	// DialControl overrides the socket Control callback (nil uses Linux SO_BINDTODEVICE + SO_MARK).
	DialControl func(dialCfg ProbeDialConfig) func(network, address string, c syscall.RawConn) error
	// TLSConfig optionally supplies a base TLS config (used by unit tests with local test CAs).
	TLSConfig *tls.Config
	// ResolveHost optionally overrides interface-bound DNS resolution (used by unit tests).
	ResolveHost func(ctx context.Context, dialCfg ProbeDialConfig, host string, dnsServers []netip.Addr) ([]netip.Addr, error)
	Now         func() time.Time
}

func (p *HTTPProber) now() time.Time {
	if p != nil && p.Now != nil {
		return p.Now()
	}
	return time.Now()
}

// Probe checks reachability over dialCfg.Interface across opts.Targets (or DefaultProbeTargets()).
func (p *HTTPProber) Probe(ctx context.Context, dialCfg ProbeDialConfig, role LinkRole, opts ProbeOptions) ProbeResult {
	start := p.now()
	targets := opts.Targets
	if len(targets) == 0 {
		targets = DefaultProbeTargets()
	}
	minSuccess := opts.MinSuccess
	if minSuccess <= 0 {
		minSuccess = 1
	}
	if minSuccess > len(targets) {
		minSuccess = len(targets)
	}
	perTargetTimeout := opts.PerTargetTimeout
	if perTargetTimeout <= 0 {
		perTargetTimeout = DefaultProbeTimeout
	}
	dnsServers := opts.DNSServers
	if len(dnsServers) == 0 {
		dnsServers = []netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("8.8.8.8")}
	}

	parallel := opts.Mode == ProbeModeParallel || (opts.Mode == ProbeModeAuto && role == LinkRolePrimary)

	results := make([]TargetProbeResult, len(targets))
	successes := 0

	if parallel && len(targets) > 1 {
		probeCtx, cancel := context.WithCancel(ctx)
		defer cancel()
		var (
			mu sync.Mutex
			wg sync.WaitGroup
		)
		for i, target := range targets {
			wg.Add(1)
			go func(idx int, t ProbeTarget) {
				defer wg.Done()
				res := p.probeOne(probeCtx, dialCfg, t, perTargetTimeout, dnsServers)
				mu.Lock()
				results[idx] = res
				if res.Reachable {
					successes++
					if successes >= minSuccess {
						cancel()
					}
				}
				mu.Unlock()
			}(i, target)
		}
		wg.Wait()
	} else {
		for i, target := range targets {
			if ctx.Err() != nil {
				results[i] = TargetProbeResult{
					Name:  target.Name,
					URL:   target.URL,
					Error: ctx.Err().Error(),
				}
				continue
			}
			res := p.probeOne(ctx, dialCfg, target, perTargetTimeout, dnsServers)
			results[i] = res
			if res.Reachable {
				successes++
				if successes >= minSuccess {
					// Trim remaining unexecuted targets so callers see only attempted probes.
					results = results[:i+1]
					break
				}
			}
		}
	}

	end := p.now()
	dur := end.Sub(start)
	if dur < 0 {
		dur = 0
	}
	return ProbeResult{
		Interface:  dialCfg.Interface,
		Role:       role,
		Reachable:  successes >= minSuccess,
		CheckedAt:  end.UTC(),
		Duration:   dur,
		Successes:  successes,
		MinSuccess: minSuccess,
		Targets:    results,
	}
}

func (p *HTTPProber) probeOne(
	ctx context.Context,
	dialCfg ProbeDialConfig,
	target ProbeTarget,
	timeout time.Duration,
	dnsServers []netip.Addr,
) TargetProbeResult {
	start := p.now()
	out := TargetProbeResult{
		Name: target.Name,
		URL:  target.URL,
	}
	if err := target.Validate(); err != nil {
		out.Error = err.Error()
		return out
	}
	if err := ValidateInterfaceName(dialCfg.Interface); err != nil {
		out.Error = err.Error()
		return out
	}

	tctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	u, err := url.Parse(target.URL)
	if err != nil {
		out.Error = err.Error()
		return out
	}
	host := u.Hostname()
	port := u.Port()
	if port == "" {
		port = "443"
	}

	var resolvedIP netip.Addr
	if target.ConnectAddr.IsValid() {
		resolvedIP = target.ConnectAddr
	} else if ip, err := netip.ParseAddr(host); err == nil {
		resolvedIP = ip
	} else {
		ips, err := p.resolve(tctx, dialCfg, host, dnsServers)
		if err != nil {
			out.Latency = nonNegDuration(p.now().Sub(start))
			out.Error = fmt.Sprintf("resolve %s: %v", host, err)
			return out
		}
		resolvedIP = ips[0]
	}
	if dialCfg.IPv4Only && !resolvedIP.Is4() {
		out.Latency = nonNegDuration(p.now().Sub(start))
		out.Error = fmt.Sprintf("resolved %s to non-IPv4 %s while IPv4Only is required", host, resolvedIP)
		return out
	}
	out.ResolvedIP = resolvedIP

	tcpNet := "tcp"
	if dialCfg.IPv4Only || resolvedIP.Is4() {
		tcpNet = "tcp4"
	} else {
		tcpNet = "tcp6"
	}
	dialAddr := net.JoinHostPort(resolvedIP.String(), port)

	dialer := p.tcpDialer(dialCfg, timeout)
	tlsCfg := &tls.Config{
		MinVersion: tls.VersionTLS12,
		ServerName: host,
	}
	if p != nil && p.TLSConfig != nil {
		tlsCfg = p.TLSConfig.Clone()
		tlsCfg.MinVersion = max(tlsCfg.MinVersion, uint16(tls.VersionTLS12))
		tlsCfg.ServerName = host
	}

	tr := &http.Transport{
		Proxy: nil,
		DialContext: func(dctx context.Context, _, _ string) (net.Conn, error) {
			return dialer.DialContext(dctx, tcpNet, dialAddr)
		},
		TLSClientConfig:       tlsCfg,
		ForceAttemptHTTP2:     false,
		DisableKeepAlives:     true,
		TLSHandshakeTimeout:   timeout,
		ResponseHeaderTimeout: timeout,
		MaxIdleConns:          1,
	}
	defer tr.CloseIdleConnections()

	client := &http.Client{
		Transport: tr,
		Timeout:   timeout,
		// Captive portals often return 302/307 redirects; never follow redirects during probes.
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	req, err := http.NewRequestWithContext(tctx, http.MethodGet, target.URL, nil)
	if err != nil {
		out.Latency = nonNegDuration(p.now().Sub(start))
		out.Error = err.Error()
		return out
	}
	req.Header.Set("User-Agent", probeUserAgent)
	req.Header.Set("Cache-Control", "no-cache")

	resp, err := client.Do(req)
	out.Latency = nonNegDuration(p.now().Sub(start))
	if err != nil {
		out.Error = err.Error()
		return out
	}
	defer resp.Body.Close()
	_, _ = io.CopyN(io.Discard, resp.Body, maxProbeBodyBytes)

	out.StatusCode = resp.StatusCode
	if statusAccepted(resp.StatusCode, target.ExpectedStatuses) {
		out.Reachable = true
	} else {
		out.Error = fmt.Sprintf("unexpected HTTP status %d", resp.StatusCode)
	}
	return out
}

func (p *HTTPProber) resolve(ctx context.Context, dialCfg ProbeDialConfig, host string, dnsServers []netip.Addr) ([]netip.Addr, error) {
	if p != nil && p.ResolveHost != nil {
		ips, err := p.ResolveHost(ctx, dialCfg, host, dnsServers)
		if err != nil {
			return nil, err
		}
		if len(ips) == 0 {
			return nil, errors.New("no addresses returned")
		}
		return ips, nil
	}
	var lastErr error
	lookupNet := "ip"
	if dialCfg.IPv4Only {
		lookupNet = "ip4"
	}
	for _, srv := range dnsServers {
		if !srv.IsValid() || (dialCfg.IPv4Only && !srv.Is4()) {
			continue
		}
		serverAddr := net.JoinHostPort(srv.String(), "53")
		r := &net.Resolver{
			PreferGo: true,
			Dial: func(dctx context.Context, network, _ string) (net.Conn, error) {
				d := p.dnsDialer(dialCfg, network)
				dialNet := network
				if dialCfg.IPv4Only {
					if network == "udp" {
						dialNet = "udp4"
					} else if network == "tcp" {
						dialNet = "tcp4"
					}
				}
				return d.DialContext(dctx, dialNet, serverAddr)
			},
		}
		rawIPs, err := r.LookupIP(ctx, lookupNet, host)
		if err != nil {
			lastErr = err
			continue
		}
		var out []netip.Addr
		for _, ip := range rawIPs {
			addr, ok := netip.AddrFromSlice(ip)
			if !ok {
				continue
			}
			addr = addr.Unmap()
			if dialCfg.IPv4Only && !addr.Is4() {
				continue
			}
			out = append(out, addr)
		}
		if len(out) > 0 {
			return out, nil
		}
		lastErr = errors.New("no usable addresses in DNS response")
	}
	if lastErr == nil {
		lastErr = errors.New("no compatible DNS servers available for probe")
	}
	return nil, lastErr
}

func (p *HTTPProber) tcpDialer(dialCfg ProbeDialConfig, timeout time.Duration) *net.Dialer {
	d := &net.Dialer{
		Timeout: timeout,
		Control: p.controlFunc(dialCfg),
	}
	if dialCfg.LocalIP.IsValid() {
		d.LocalAddr = &net.TCPAddr{IP: dialCfg.LocalIP.AsSlice()}
	}
	return d
}

func (p *HTTPProber) dnsDialer(dialCfg ProbeDialConfig, network string) *net.Dialer {
	d := &net.Dialer{
		Timeout: 2 * time.Second,
		Control: p.controlFunc(dialCfg),
	}
	if dialCfg.LocalIP.IsValid() {
		if len(network) >= 3 && network[:3] == "tcp" {
			d.LocalAddr = &net.TCPAddr{IP: dialCfg.LocalIP.AsSlice()}
		} else {
			d.LocalAddr = &net.UDPAddr{IP: dialCfg.LocalIP.AsSlice()}
		}
	}
	return d
}

func (p *HTTPProber) controlFunc(dialCfg ProbeDialConfig) func(network, address string, c syscall.RawConn) error {
	if p != nil && p.DialControl != nil {
		return p.DialControl(dialCfg)
	}
	return linuxBindControl(dialCfg)
}

// linuxBindControl pins a socket strictly to dialCfg.Interface via SO_BINDTODEVICE and applies
// SO_MARK when dialCfg.FWMark is non-zero (for standby USB probes using the dedicated probe table).
func linuxBindControl(dialCfg ProbeDialConfig) func(network, address string, c syscall.RawConn) error {
	return func(_, _ string, c syscall.RawConn) error {
		var sockErr error
		if err := c.Control(func(fd uintptr) {
			if err := unix.SetsockoptString(int(fd), unix.SOL_SOCKET, unix.SO_BINDTODEVICE, dialCfg.Interface); err != nil {
				sockErr = fmt.Errorf("SO_BINDTODEVICE(%s): %w", dialCfg.Interface, err)
				return
			}
			if dialCfg.FWMark != 0 {
				if err := unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_MARK, int(dialCfg.FWMark)); err != nil {
					sockErr = fmt.Errorf("SO_MARK(0x%x): %w", dialCfg.FWMark, err)
					return
				}
			}
		}); err != nil {
			return err
		}
		return sockErr
	}
}

func statusAccepted(code int, expected []int) bool {
	if len(expected) == 0 {
		return code >= 200 && code < 300
	}
	return slices.Contains(expected, code)
}

func nonNegDuration(d time.Duration) time.Duration {
	if d < 0 {
		return 0
	}
	return d
}
