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
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

const (
	maxProbeBodyBytes = 4096
	probeUserAgent    = "whombat-link-gateway-probe/1"
)

type ProbeDialConfig struct {
	Interface string
	LocalIP   netip.Addr
	IPv4Only  bool
	IPv6Only  bool
}

type Prober interface {
	Probe(ctx context.Context, dialCfg ProbeDialConfig, role LinkRole, opts ProbeOptions) ProbeResult
}

// HTTPProber performs HTTPS probes strictly bound to one interface via SO_BINDTODEVICE,
// using an interface-bound pure-Go DNS resolver so lookups never leak via the system stub resolver.
type HTTPProber struct {
	DialControl func(dialCfg ProbeDialConfig) func(network, address string, c syscall.RawConn) error
	TLSConfig   *tls.Config
	ResolveHost func(ctx context.Context, dialCfg ProbeDialConfig, host string, dnsServers []netip.Addr) ([]netip.Addr, error)
	Now         func() time.Time
}

func (p *HTTPProber) now() time.Time {
	if p != nil && p.Now != nil {
		return p.Now()
	}
	return time.Now()
}

func (p *HTTPProber) Probe(ctx context.Context, dialCfg ProbeDialConfig, role LinkRole, opts ProbeOptions) ProbeResult {
	start := p.now()
	targets := opts.Targets
	if len(targets) == 0 {
		targets = DefaultProbeTargets()
	}
	minSuccess := min(max(opts.MinSuccess, 1), len(targets))
	timeout := opts.PerTargetTimeout
	if timeout <= 0 {
		timeout = DefaultProbeTimeout
	}
	dnsServers := opts.DNSServers
	if len(dnsServers) == 0 {
		if dialCfg.IPv6Only {
			dnsServers = defaultIPv6DNS
		} else {
			dnsServers = []netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("8.8.8.8")}
		}
	}

	parallel := opts.Mode == ProbeModeParallel || (opts.Mode == ProbeModeAuto && role == LinkRolePrimary)
	results := make([]TargetProbeResult, len(targets))
	successes := 0

	if parallel && len(targets) > 1 {
		probeCtx, cancel := context.WithCancel(ctx)
		defer cancel()
		var mu sync.Mutex
		var wg sync.WaitGroup
		for i, t := range targets {
			wg.Add(1)
			go func(idx int, target ProbeTarget) {
				defer wg.Done()
				res := p.probeOne(probeCtx, dialCfg, target, timeout, dnsServers)
				mu.Lock()
				results[idx] = res
				if res.Reachable {
					successes++
					if successes >= minSuccess {
						cancel()
					}
				}
				mu.Unlock()
			}(i, t)
		}
		wg.Wait()
	} else {
		for i, target := range targets {
			if ctx.Err() != nil {
				results[i] = TargetProbeResult{Name: target.Name, URL: target.URL, Error: ctx.Err().Error()}
				continue
			}
			res := p.probeOne(ctx, dialCfg, target, timeout, dnsServers)
			results[i] = res
			if res.Reachable {
				successes++
				if successes >= minSuccess {
					results = results[:i+1]
					break
				}
			}
		}
	}

	end := p.now()
	return ProbeResult{
		Interface: dialCfg.Interface, Role: role, Reachable: successes >= minSuccess,
		CheckedAt: end.UTC(), Duration: max(end.Sub(start), 0),
		Successes: successes, MinSuccess: minSuccess, Targets: results,
	}
}

func (p *HTTPProber) probeOne(ctx context.Context, dialCfg ProbeDialConfig, target ProbeTarget, timeout time.Duration, dnsServers []netip.Addr) TargetProbeResult {
	start := p.now()
	out := TargetProbeResult{Name: target.Name, URL: target.URL}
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

	u, _ := url.Parse(target.URL)
	host, port := u.Hostname(), u.Port()
	if port == "" {
		port = "443"
	}

	resolvedIP, err := netip.ParseAddr(host)
	if err != nil {
		ips, err := p.resolve(tctx, dialCfg, host, dnsServers)
		if err != nil {
			out.Latency, out.Error = max(p.now().Sub(start), 0), fmt.Sprintf("resolve %s: %v", host, err)
			return out
		}
		resolvedIP = ips[0]
	}
	if (dialCfg.IPv4Only && !resolvedIP.Is4()) || (dialCfg.IPv6Only && !resolvedIP.Is6()) {
		out.Latency, out.Error = max(p.now().Sub(start), 0), fmt.Sprintf("resolved %s to %s with mismatched address family", host, resolvedIP)
		return out
	}
	out.ResolvedIP = resolvedIP

	tcpNet := "tcp4"
	if resolvedIP.Is6() {
		tcpNet = "tcp6"
	}
	dialer := p.boundDialer(dialCfg, "tcp", timeout)
	tlsCfg := &tls.Config{MinVersion: tls.VersionTLS12, ServerName: host}
	if p != nil && p.TLSConfig != nil {
		tlsCfg = p.TLSConfig.Clone()
		tlsCfg.MinVersion = max(tlsCfg.MinVersion, uint16(tls.VersionTLS12))
		tlsCfg.ServerName = host
	}

	tr := &http.Transport{
		Proxy: nil,
		DialContext: func(dctx context.Context, _, _ string) (net.Conn, error) {
			return dialer.DialContext(dctx, tcpNet, net.JoinHostPort(resolvedIP.String(), port))
		},
		TLSClientConfig: tlsCfg, DisableKeepAlives: true,
		TLSHandshakeTimeout: timeout, ResponseHeaderTimeout: timeout, MaxIdleConns: 1,
	}
	defer tr.CloseIdleConnections()

	client := &http.Client{
		Transport:     tr,
		Timeout:       timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	req, err := http.NewRequestWithContext(tctx, http.MethodGet, target.URL, nil)
	if err != nil {
		out.Latency, out.Error = max(p.now().Sub(start), 0), err.Error()
		return out
	}
	req.Header.Set("User-Agent", probeUserAgent)
	req.Header.Set("Cache-Control", "no-cache")

	resp, err := client.Do(req)
	out.Latency = max(p.now().Sub(start), 0)
	if err != nil {
		out.Error = err.Error()
		return out
	}
	defer resp.Body.Close()
	_, _ = io.CopyN(io.Discard, resp.Body, maxProbeBodyBytes)

	out.StatusCode = resp.StatusCode
	if (len(target.ExpectedStatuses) == 0 && resp.StatusCode >= 200 && resp.StatusCode < 300) ||
		slices.Contains(target.ExpectedStatuses, resp.StatusCode) {
		out.Reachable = true
	} else {
		out.Error = fmt.Sprintf("unexpected HTTP status %d", resp.StatusCode)
	}
	return out
}

func (p *HTTPProber) resolve(ctx context.Context, dialCfg ProbeDialConfig, host string, dnsServers []netip.Addr) ([]netip.Addr, error) {
	if p != nil && p.ResolveHost != nil {
		ips, err := p.ResolveHost(ctx, dialCfg, host, dnsServers)
		if err == nil && len(ips) == 0 {
			return nil, errors.New("no addresses returned")
		}
		return ips, err
	}
	lookupNet := "ip"
	if dialCfg.IPv4Only {
		lookupNet = "ip4"
	} else if dialCfg.IPv6Only {
		lookupNet = "ip6"
	}
	var lastErr error
	for i, srv := range dnsServers {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if !srv.IsValid() || (dialCfg.IPv4Only && !srv.Is4()) || (dialCfg.IPv6Only && !srv.Is6()) {
			continue
		}
		serverAddr := net.JoinHostPort(srv.String(), "53")
		r := &net.Resolver{
			PreferGo: true,
			Dial: func(dctx context.Context, network, _ string) (net.Conn, error) {
				netw := network
				if netw == "udp" || netw == "tcp" {
					if srv.Is6() {
						netw += "6"
					} else {
						netw += "4"
					}
				}
				return p.boundDialer(dialCfg, network, 2*time.Second).DialContext(dctx, netw, serverAddr)
			},
		}
		// One silent DNS server must not consume the entire HTTPS deadline.
		// Split the remaining time between resolvers and the TLS request.
		timeout := time.Second
		if deadline, ok := ctx.Deadline(); ok {
			timeout = min(timeout, time.Until(deadline)/time.Duration(len(dnsServers)-i+1))
		}
		lookupCtx, cancel := context.WithTimeout(ctx, timeout)
		rawIPs, err := r.LookupIP(lookupCtx, lookupNet, host)
		cancel()
		if err != nil {
			lastErr = err
			continue
		}
		var out []netip.Addr
		for _, ip := range rawIPs {
			if addr, ok := netip.AddrFromSlice(ip); ok {
				addr = addr.Unmap()
				if (!dialCfg.IPv4Only || addr.Is4()) && (!dialCfg.IPv6Only || addr.Is6()) {
					out = append(out, addr)
				}
			}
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

func (p *HTTPProber) boundDialer(dialCfg ProbeDialConfig, network string, timeout time.Duration) *net.Dialer {
	ctrl := func(_, _ string, c syscall.RawConn) error {
		var sockErr error
		if err := c.Control(func(fd uintptr) {
			if err := unix.SetsockoptString(int(fd), unix.SOL_SOCKET, unix.SO_BINDTODEVICE, dialCfg.Interface); err != nil {
				sockErr = fmt.Errorf("SO_BINDTODEVICE(%s): %w", dialCfg.Interface, err)
			}
		}); err != nil {
			return err
		}
		return sockErr
	}
	if p != nil && p.DialControl != nil {
		ctrl = p.DialControl(dialCfg)
	}
	d := &net.Dialer{Timeout: timeout, Control: ctrl}
	if dialCfg.LocalIP.IsValid() {
		if strings.HasPrefix(network, "tcp") {
			d.LocalAddr = &net.TCPAddr{IP: dialCfg.LocalIP.AsSlice()}
		} else {
			d.LocalAddr = &net.UDPAddr{IP: dialCfg.LocalIP.AsSlice()}
		}
	}
	return d
}
