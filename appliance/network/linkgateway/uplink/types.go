package uplink

import (
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
)

const (
	// GoogleUSBVendorID is Google's USB vendor identifier in sysfs (lowercase 4-hex format).
	GoogleUSBVendorID = "18d1"

	// Accepted kernel drivers for Android USB tethering on Pixel devices.
	DriverCDCNCM    = "cdc_ncm"
	DriverRNDISHost = "rndis_host"

	DefaultSysRoot           = "/sys"
	DefaultProcRoot          = "/proc"
	DefaultNetifDir          = "/run/systemd/netif"
	DefaultStatePath         = "/run/whombat-link-gateway/uplink-state.json"
	DefaultIPBinary          = "ip"
	DefaultBackupRouteMetric = 50
	DefaultRouteProtocol     = 186
	DefaultProbeTable        = 186
	DefaultProbeRulePriority = 5190
	// DefaultProbeMark ("LG") stays outside Tailscale's 0x80000/0xff0000 packet mark bits.
	DefaultProbeMark    = uint32(0x00004c47)
	DefaultProbeTimeout = 4 * time.Second

	stateFileVersion = 1

	// Tailscale reserves bits 16..23 (0x00ff0000) for its bypass mark (0x80000) and table 52.
	tailscaleMarkMask     = uint32(0x00ff0000)
	tailscaleRouteTable   = 52
	ownNetworksRulePrio   = 5200
	wiredDefaultMetric    = 100
	minCustomRouteProto   = 16
	maxCustomRouteProto   = 254
	maxCustomRouteTable   = 252
	kernelRouteTableLocal = 255
)

var (
	// ErrNoUSBCompanion indicates no Google 18d1 cdc_ncm/rndis_host interface was found.
	ErrNoUSBCompanion = errors.New("uplink: no Google USB tethering companion interface found")
	// ErrAmbiguousUSBCompanion indicates more than one matching Google USB tethering interface was found.
	ErrAmbiguousUSBCompanion = errors.New("uplink: multiple Google USB tethering companion interfaces found")
	// ErrUSBNotReady indicates a companion interface exists but has no carrier or is not operational.
	ErrUSBNotReady = errors.New("uplink: USB companion interface is not ready")
	// ErrUSBLeaseMissing indicates no complete IPv4 DHCP lease (local IP + gateway) is available from networkd.
	ErrUSBLeaseMissing = errors.New("uplink: USB companion DHCPv4 lease missing or incomplete")
	// ErrUSBAddressMismatch indicates the lease IPv4 is not currently assigned to the USB interface.
	ErrUSBAddressMismatch = errors.New("uplink: USB companion lease address is not present on interface")
	// ErrNoPrimaryLink indicates no physical non-companion default route was found in table main.
	ErrNoPrimaryLink = errors.New("uplink: no physical primary default route found")
	// ErrUnauthenticatedActivation guards against any route/DNS activation before authenticated opt-in.
	ErrUnauthenticatedActivation = errors.New("uplink: activation requires Authenticated=true")
	// ErrForwardingEnabled indicates host or USB IP forwarding is enabled (fail closed: no LAN/Tailscale sharing).
	ErrForwardingEnabled = errors.New("uplink: IP forwarding is enabled; refusing backup activation")
	// ErrInvalidInterface indicates an interface name failed strict syntax validation.
	ErrInvalidInterface = errors.New("uplink: invalid network interface name")
	// ErrInvalidConfig indicates invalid controller, probe, or activation configuration.
	ErrInvalidConfig = errors.New("uplink: invalid configuration")
	// ErrInterfaceMismatch indicates two traffic samples belong to different interface names.
	ErrInterfaceMismatch = errors.New("uplink: traffic samples are for different interfaces")
)

// AmbiguousCompanionError reports all matching Google USB interfaces when more than one is attached.
type AmbiguousCompanionError struct {
	Interfaces []string
}

func (e *AmbiguousCompanionError) Error() string {
	return fmt.Sprintf("%s: %s", ErrAmbiguousUSBCompanion.Error(), strings.Join(e.Interfaces, ", "))
}

func (e *AmbiguousCompanionError) Unwrap() error { return ErrAmbiguousUSBCompanion }

// LinkRole identifies whether a probe or operation targets the primary home uplink or the USB backup.
type LinkRole string

const (
	LinkRolePrimary LinkRole = "primary"
	LinkRoleUSB     LinkRole = "usb"
)

// LinkKind classifies a physical network interface.
type LinkKind string

const (
	LinkKindWired        LinkKind = "wired"
	LinkKindWifi         LinkKind = "wifi"
	LinkKindUSBCompanion LinkKind = "usb_companion"
)

// ProbeMode controls whether multiple independent probe targets run sequentially or in parallel.
type ProbeMode string

const (
	// ProbeModeAuto uses parallel checks on primary links (fast outage detection) and sequential checks
	// on USB links (stops at MinSuccess to conserve cellular data).
	ProbeModeAuto       ProbeMode = ""
	ProbeModeParallel   ProbeMode = "parallel"
	ProbeModeSequential ProbeMode = "sequential"
)

// DHCPLease holds the parsed IPv4 lease fields written by systemd-networkd.
type DHCPLease struct {
	LocalIP       netip.Addr    `json:"localIp"`
	Prefix        netip.Prefix  `json:"prefix"`
	PrefixBits    int           `json:"prefixBits"`
	Gateway       netip.Addr    `json:"gateway"`
	DNS           []netip.Addr  `json:"dns,omitempty"`
	ServerAddress netip.Addr    `json:"serverAddress,omitempty"`
	Lifetime      time.Duration `json:"lifetime,omitempty"`
}

// Valid reports whether the lease contains a usable IPv4 address, prefix, and gateway.
func (l *DHCPLease) Valid() bool {
	if l == nil {
		return false
	}
	if !isUsableUnicastIPv4(l.LocalIP) || !isUsableUnicastIPv4(l.Gateway) {
		return false
	}
	if l.LocalIP == l.Gateway || !l.Prefix.IsValid() || !l.Prefix.Addr().Is4() {
		return false
	}
	if l.PrefixBits <= 0 || l.PrefixBits > 32 || l.Prefix.Bits() != l.PrefixBits {
		return false
	}
	if !l.Prefix.Contains(l.LocalIP) || !l.Prefix.Contains(l.Gateway) {
		return false
	}
	return true
}

// USBCompanion describes a discovered Google Pixel USB tethering interface.
type USBCompanion struct {
	Interface    string         `json:"interface"`
	IfIndex      int            `json:"ifindex"`
	Driver       string         `json:"driver"`
	VendorID     string         `json:"vendorId"`
	ProductID    string         `json:"productId,omitempty"`
	Manufacturer string         `json:"manufacturer,omitempty"`
	Product      string         `json:"product,omitempty"`
	Serial       string         `json:"serial,omitempty"`
	MAC          string         `json:"mac,omitempty"`
	OperState    string         `json:"operState,omitempty"`
	Carrier      bool           `json:"carrier"`
	NetworkFile  string         `json:"networkFile,omitempty"`
	LiveIPv4     []netip.Prefix `json:"liveIpv4,omitempty"`
	Lease        *DHCPLease     `json:"lease,omitempty"`
}

// HasValidLease reports whether a usable IPv4 lease (local IP + gateway) was parsed for this interface.
func (c USBCompanion) HasValidLease() bool {
	return c.Lease.Valid()
}

// HasLiveLeaseAddress reports whether LiveIPv4 includes the lease's local IPv4 address.
func (c USBCompanion) HasLiveLeaseAddress() bool {
	if !c.HasValidLease() {
		return false
	}
	for _, p := range c.LiveIPv4 {
		if p.IsValid() && p.Addr() == c.Lease.LocalIP {
			return true
		}
	}
	return false
}

// Ready reports whether the companion link has carrier and a valid DHCPv4 lease.
func (c USBCompanion) Ready() bool {
	return c.Carrier && c.HasValidLease()
}

// PrimaryLink describes a physical non-companion primary uplink discovered from table main.
type PrimaryLink struct {
	Interface string     `json:"interface"`
	IfIndex   int        `json:"ifindex"`
	Kind      LinkKind   `json:"kind"`
	Gateway   netip.Addr `json:"gateway"`
	Metric    int        `json:"metric"`
	PrefSrc   netip.Addr `json:"prefSrc,omitempty"`
	Carrier   bool       `json:"carrier"`
	OperState string     `json:"operState,omitempty"`
	MAC       string     `json:"mac,omitempty"`
}

// TrafficSample is a point-in-time snapshot of an interface's sysfs byte and packet counters.
type TrafficSample struct {
	Interface string    `json:"interface"`
	IfIndex   int       `json:"ifindex"`
	MAC       string    `json:"mac,omitempty"`
	SampledAt time.Time `json:"sampledAt"`
	RxBytes   uint64    `json:"rxBytes"`
	TxBytes   uint64    `json:"txBytes"`
	RxPackets uint64    `json:"rxPackets"`
	TxPackets uint64    `json:"txPackets"`
	RxErrors  uint64    `json:"rxErrors"`
	TxErrors  uint64    `json:"txErrors"`
	RxDropped uint64    `json:"rxDropped"`
	TxDropped uint64    `json:"txDropped"`
}

// TrafficDelta is the safe non-underflowing byte/packet difference between two TrafficSample readings.
type TrafficDelta struct {
	Interface string        `json:"interface"`
	Elapsed   time.Duration `json:"elapsed"`
	RxBytes   uint64        `json:"rxBytes"`
	TxBytes   uint64        `json:"txBytes"`
	Total     uint64        `json:"totalBytes"`
	RxPackets uint64        `json:"rxPackets"`
	TxPackets uint64        `json:"txPackets"`
	// Reset is true if the interface was replugged (ifindex or MAC changed) or a counter decreased.
	Reset bool `json:"reset"`
}

// ComputeTrafficDelta returns the non-negative delta between prev and cur, detecting replugs and resets.
func ComputeTrafficDelta(prev, cur TrafficSample) (TrafficDelta, error) {
	if prev.Interface == "" || prev.Interface != cur.Interface {
		return TrafficDelta{}, fmt.Errorf("%w: %q vs %q", ErrInterfaceMismatch, prev.Interface, cur.Interface)
	}
	elapsed := cur.SampledAt.Sub(prev.SampledAt)
	if elapsed < 0 {
		elapsed = 0
	}
	reset := (prev.IfIndex > 0 && cur.IfIndex > 0 && prev.IfIndex != cur.IfIndex) ||
		(prev.MAC != "" && cur.MAC != "" && !strings.EqualFold(prev.MAC, cur.MAC)) ||
		cur.RxBytes < prev.RxBytes || cur.TxBytes < prev.TxBytes ||
		cur.RxPackets < prev.RxPackets || cur.TxPackets < prev.TxPackets

	d := TrafficDelta{
		Interface: cur.Interface,
		Elapsed:   elapsed,
		Reset:     reset,
	}
	if reset {
		d.RxBytes = cur.RxBytes
		d.TxBytes = cur.TxBytes
		d.RxPackets = cur.RxPackets
		d.TxPackets = cur.TxPackets
	} else {
		d.RxBytes = cur.RxBytes - prev.RxBytes
		d.TxBytes = cur.TxBytes - prev.TxBytes
		d.RxPackets = cur.RxPackets - prev.RxPackets
		d.TxPackets = cur.TxPackets - prev.TxPackets
	}
	d.Total = d.RxBytes + d.TxBytes
	return d, nil
}

// ProbeTarget defines one independent public HTTPS endpoint for connectivity checks.
type ProbeTarget struct {
	Name string `json:"name"`
	// URL must be an https:// URL (host and path).
	URL string `json:"url"`
	// ConnectAddr optionally dials a specific IP while keeping TLS ServerName and HTTP Host from URL.
	ConnectAddr netip.Addr `json:"connectAddr,omitempty"`
	// ExpectedStatuses lists accepted HTTP status codes; empty accepts any 2xx response.
	ExpectedStatuses []int `json:"expectedStatuses,omitempty"`
}

// Validate checks that a ProbeTarget is a well-formed HTTPS endpoint.
func (t ProbeTarget) Validate() error {
	u, err := url.Parse(t.URL)
	if err != nil {
		return fmt.Errorf("%w: probe target %q url: %v", ErrInvalidConfig, t.Name, err)
	}
	if u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
		return fmt.Errorf("%w: probe target %q must be a plain https URL with a host", ErrInvalidConfig, t.Name)
	}
	if t.ConnectAddr.IsValid() && (t.ConnectAddr.Zone() != "" || t.ConnectAddr.IsUnspecified() || t.ConnectAddr.IsMulticast()) {
		return fmt.Errorf("%w: probe target %q has invalid connect address", ErrInvalidConfig, t.Name)
	}
	return nil
}

// DefaultProbeTargets returns three independent public HTTPS connectivity endpoints across
// separate networks/operators (Cloudflare, Google, Mozilla/Fastly).
func DefaultProbeTargets() []ProbeTarget {
	return []ProbeTarget{
		{
			Name:             "cloudflare",
			URL:              "https://cp.cloudflare.com/generate_204",
			ExpectedStatuses: []int{204, 200},
		},
		{
			Name:             "google",
			URL:              "https://connectivitycheck.gstatic.com/generate_204",
			ExpectedStatuses: []int{204, 200},
		},
		{
			Name:             "mozilla",
			URL:              "https://detectportal.firefox.com/canonical.html",
			ExpectedStatuses: []int{200, 204},
		},
	}
}

// ProbeOptions controls one primary or USB connectivity check.
type ProbeOptions struct {
	Targets          []ProbeTarget
	MinSuccess       int
	PerTargetTimeout time.Duration
	Mode             ProbeMode
	DNSServers       []netip.Addr
	// IPv4Only restricts dials and DNS lookups to IPv4 (always enforced for USB probes; defaults to true).
	IPv4Only *bool
	// KeepProbeRoute keeps standby USB policy routing (table 186 + fwmark rule) in place after a
	// standby ProbeUSB call so 15 s daemon polling avoids repeated netlink churn.
	KeepProbeRoute bool
}

// TargetProbeResult is the outcome of probing a single HTTPS endpoint.
type TargetProbeResult struct {
	Name       string        `json:"name"`
	URL        string        `json:"url"`
	Reachable  bool          `json:"reachable"`
	StatusCode int           `json:"statusCode,omitempty"`
	Latency    time.Duration `json:"latency"`
	ResolvedIP netip.Addr    `json:"resolvedIp,omitempty"`
	Error      string        `json:"error,omitempty"`
}

// ProbeResult summarizes an interface-bound internet reachability check across independent endpoints.
type ProbeResult struct {
	Interface  string              `json:"interface"`
	Role       LinkRole            `json:"role"`
	Reachable  bool                `json:"reachable"`
	CheckedAt  time.Time           `json:"checkedAt"`
	Duration   time.Duration       `json:"duration"`
	Successes  int                 `json:"successes"`
	MinSuccess int                 `json:"minSuccess"`
	Targets    []TargetProbeResult `json:"targets"`
}

// ActivateRequest carries explicit, authenticated caller intent to activate USB cellular backup.
type ActivateRequest struct {
	// Authenticated must be true; guards against accidental route changes before authenticated opt-in.
	Authenticated bool
	// Companion is the previously discovered USB companion; Activate re-verifies it against live sysfs/lease.
	Companion USBCompanion
	// DNSServers optionally overrides the DNS servers configured on the USB link while backup is active.
	// When empty, Activate uses valid IPv4 servers from the DHCPv4 lease followed by Config.FallbackDNS.
	DNSServers []netip.Addr
	// OwnDomains optionally overrides Config.OwnDomains (default ["whombat.com"]).
	OwnDomains []string
	// SuppressIPv6Default optionally overrides whether an IPv6 unreachable default route (proto 186)
	// is added while IPv4-only backup is active (defaults to true).
	SuppressIPv6Default *bool
}

// DeactivateOptions controls backup deactivation cleanup behavior.
type DeactivateOptions struct {
	// KeepProbeRoute leaves the standby USB fwmark probe table/rule intact for continued health checks.
	KeepProbeRoute bool
}

// ActivationState is persisted atomically in /run/whombat-link-gateway/uplink-state.json so a crash
// leaves enough metadata for safe recovery and idempotent teardown.
type ActivationState struct {
	Version        int          `json:"version"`
	Active         bool         `json:"active"`
	Pending        bool         `json:"pending,omitempty"`
	ProbeArmed     bool         `json:"probeArmed,omitempty"`
	Interface      string       `json:"interface,omitempty"`
	IfIndex        int          `json:"ifindex,omitempty"`
	MAC            string       `json:"mac,omitempty"`
	LocalIP        netip.Addr   `json:"localIp,omitempty"`
	Gateway        netip.Addr   `json:"gateway,omitempty"`
	RouteMetric    int          `json:"routeMetric,omitempty"`
	RouteProtocol  int          `json:"routeProtocol,omitempty"`
	IPv6Suppressed bool         `json:"ipv6Suppressed,omitempty"`
	DNSApplied     bool         `json:"dnsApplied,omitempty"`
	DNSServers     []netip.Addr `json:"dnsServers,omitempty"`
	DNSDomains     []string     `json:"dnsDomains,omitempty"`
	UpdatedAt      time.Time    `json:"updatedAt"`
}

// CleanupReport details what stale routes, policy rules, DNS overrides, and state files were removed.
type CleanupReport struct {
	HadStateFile       bool     `json:"hadStateFile"`
	CorruptStateFile   bool     `json:"corruptStateFile,omitempty"`
	RemovedIPv4Routes  int      `json:"removedIpv4Routes"`
	RemovedIPv6Routes  int      `json:"removedIpv6Routes"`
	RemovedProbeRoutes int      `json:"removedProbeRoutes"`
	RemovedPolicyRules int      `json:"removedPolicyRules"`
	RevertedDNSLinks   []string `json:"revertedDnsLinks,omitempty"`
	SkippedDNSLinks    []string `json:"skippedDnsLinks,omitempty"`
	StateFileRemoved   bool     `json:"stateFileRemoved"`
}

// WasDirty reports whether cleanup found and removed any stale state.
func (r CleanupReport) WasDirty() bool {
	return r.HadStateFile || r.CorruptStateFile ||
		r.RemovedIPv4Routes > 0 || r.RemovedIPv6Routes > 0 ||
		r.RemovedProbeRoutes > 0 || r.RemovedPolicyRules > 0 ||
		len(r.RevertedDNSLinks) > 0 || r.StateFileRemoved
}

// HostSafetyStatus reports kernel forwarding settings that must stay disabled for Whombat-only backup.
type HostSafetyStatus struct {
	IPv4Forwarding    bool `json:"ipv4Forwarding"`
	IPv6Forwarding    bool `json:"ipv6Forwarding"`
	USBIPv4Forwarding bool `json:"usbIpv4Forwarding"`
	USBIPv6Forwarding bool `json:"usbIpv6Forwarding"`
}

// Safe reports whether all checked kernel forwarding switches are disabled.
func (s HostSafetyStatus) Safe() bool {
	return !s.IPv4Forwarding && !s.IPv6Forwarding && !s.USBIPv4Forwarding && !s.USBIPv6Forwarding
}

// Config configures a Controller. Zero values fall back to DefaultConfig() where documented.
type Config struct {
	SysRoot           string
	ProcRoot          string
	NetifDir          string
	StatePath         string
	IPBinary          string
	BackupRouteMetric int
	RouteProtocol     int
	ProbeTable        int
	ProbeRulePriority int
	ProbeMark         uint32
	OwnDomains        []string
	FallbackDNS       []netip.Addr
	// EnforceNoForwarding causes Activate to fail closed if kernel IPv4/IPv6 forwarding is enabled.
	// Nil defaults to true.
	EnforceNoForwarding *bool
	// VerifyLiveAddress causes DiscoverReadyUSB and Activate to confirm via ip addr that the lease IP
	// is actually assigned to the USB interface. Nil defaults to true.
	VerifyLiveAddress *bool

	// Injectable dependencies for unit tests (nil uses real OS/exec/D-Bus/HTTP implementations).
	FS     FS
	Runner CommandRunner
	DNS    DNSManager
	Prober Prober
	Now    func() time.Time
}

// DefaultConfig returns production defaults aligned with Whombat's NixOS appliance layout.
func DefaultConfig() Config {
	t := true
	return Config{
		SysRoot:             DefaultSysRoot,
		ProcRoot:            DefaultProcRoot,
		NetifDir:            DefaultNetifDir,
		StatePath:           DefaultStatePath,
		IPBinary:            DefaultIPBinary,
		BackupRouteMetric:   DefaultBackupRouteMetric,
		RouteProtocol:       DefaultRouteProtocol,
		ProbeTable:          DefaultProbeTable,
		ProbeRulePriority:   DefaultProbeRulePriority,
		ProbeMark:           DefaultProbeMark,
		OwnDomains:          []string{"whombat.com"},
		FallbackDNS:         []netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("8.8.8.8")},
		EnforceNoForwarding: &t,
		VerifyLiveAddress:   &t,
	}
}

func (c Config) withDefaults() Config {
	def := DefaultConfig()
	if c.SysRoot == "" {
		c.SysRoot = def.SysRoot
	}
	if c.ProcRoot == "" {
		c.ProcRoot = def.ProcRoot
	}
	if c.NetifDir == "" {
		c.NetifDir = def.NetifDir
	}
	if c.StatePath == "" {
		c.StatePath = def.StatePath
	}
	if c.IPBinary == "" {
		c.IPBinary = def.IPBinary
	}
	if c.BackupRouteMetric == 0 {
		c.BackupRouteMetric = def.BackupRouteMetric
	}
	if c.RouteProtocol == 0 {
		c.RouteProtocol = def.RouteProtocol
	}
	if c.ProbeTable == 0 {
		c.ProbeTable = def.ProbeTable
	}
	if c.ProbeRulePriority == 0 {
		c.ProbeRulePriority = def.ProbeRulePriority
	}
	if c.ProbeMark == 0 {
		c.ProbeMark = def.ProbeMark
	}
	if len(c.OwnDomains) == 0 {
		c.OwnDomains = slices.Clone(def.OwnDomains)
	}
	if len(c.FallbackDNS) == 0 {
		c.FallbackDNS = slices.Clone(def.FallbackDNS)
	}
	if c.EnforceNoForwarding == nil {
		c.EnforceNoForwarding = def.EnforceNoForwarding
	}
	if c.VerifyLiveAddress == nil {
		c.VerifyLiveAddress = def.VerifyLiveAddress
	}
	return c
}

func (c Config) validate() error {
	if c.BackupRouteMetric <= 0 || c.BackupRouteMetric >= wiredDefaultMetric {
		return fmt.Errorf("%w: BackupRouteMetric %d must be in 1..%d to beat wired (%d) and Wi-Fi (600)",
			ErrInvalidConfig, c.BackupRouteMetric, wiredDefaultMetric-1, wiredDefaultMetric)
	}
	if c.RouteProtocol < minCustomRouteProto || c.RouteProtocol > maxCustomRouteProto {
		return fmt.Errorf("%w: RouteProtocol %d must be in %d..%d",
			ErrInvalidConfig, c.RouteProtocol, minCustomRouteProto, maxCustomRouteProto)
	}
	if c.ProbeTable <= 0 || c.ProbeTable > maxCustomRouteTable || c.ProbeTable == tailscaleRouteTable || c.ProbeTable == kernelRouteTableLocal {
		return fmt.Errorf("%w: ProbeTable %d must be in 1..%d and not %d (Tailscale)",
			ErrInvalidConfig, c.ProbeTable, maxCustomRouteTable, tailscaleRouteTable)
	}
	if c.ProbeRulePriority <= 0 || c.ProbeRulePriority >= ownNetworksRulePrio {
		return fmt.Errorf("%w: ProbeRulePriority %d must be in 1..%d (before own-networks rule %d)",
			ErrInvalidConfig, c.ProbeRulePriority, ownNetworksRulePrio-1, ownNetworksRulePrio)
	}
	if c.ProbeMark == 0 || (c.ProbeMark&tailscaleMarkMask) != 0 {
		return fmt.Errorf("%w: ProbeMark 0x%x must be non-zero and disjoint from Tailscale mask 0x%x",
			ErrInvalidConfig, c.ProbeMark, tailscaleMarkMask)
	}
	for _, d := range c.OwnDomains {
		if err := ValidateDomain(d); err != nil {
			return err
		}
	}
	for _, ip := range c.FallbackDNS {
		if !isUsableUnicastIPv4(ip) {
			return fmt.Errorf("%w: fallback DNS %q must be a usable IPv4 address", ErrInvalidConfig, ip)
		}
	}
	return nil
}

// ifaceNameRe permits safe Linux interface names (IFNAMSIZ-1 = 15 chars, never starting with '-').
var ifaceNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$`)

// ValidateInterfaceName validates a Linux network interface name against strict safe characters.
func ValidateInterfaceName(name string) error {
	if !ifaceNameRe.MatchString(name) || strings.Contains(name, "..") {
		return fmt.Errorf("%w: %q", ErrInvalidInterface, name)
	}
	return nil
}

var domainRe = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$`)

// ValidateDomain checks a DNS routing domain ("." or a valid hostname without leading "~").
func ValidateDomain(d string) error {
	if d == "." {
		return nil
	}
	if len(d) == 0 || len(d) > 253 || !domainRe.MatchString(d) {
		return fmt.Errorf("%w: invalid DNS domain %q", ErrInvalidConfig, d)
	}
	return nil
}

func isUsableUnicastIPv4(ip netip.Addr) bool {
	if !ip.IsValid() || !ip.Is4() || ip.Zone() != "" {
		return false
	}
	if ip.IsUnspecified() || ip.IsLoopback() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return false
	}
	if ip == netip.AddrFrom4([4]byte{255, 255, 255, 255}) {
		return false
	}
	return true
}

func isAcceptedUSBDriver(driver string) bool {
	return driver == DriverCDCNCM || driver == DriverRNDISHost
}

func boolVal(p *bool, def bool) bool {
	if p == nil {
		return def
	}
	return *p
}
