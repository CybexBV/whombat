package uplink

import (
	"cmp"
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
	GoogleUSBVendorID        = "18d1"
	DriverCDCNCM             = "cdc_ncm"
	DriverRNDISHost          = "rndis_host"
	DefaultSysRoot           = "/sys"
	DefaultProcRoot          = "/proc"
	DefaultStatePath         = "/run/whombat-link-gateway/uplink-state.json"
	DefaultIPBinary          = "ip"
	DefaultBackupRouteMetric = 50
	// Unassigned RTPROT value; 186 is BGP in Linux rt_protos.
	DefaultRouteProtocol   = 242
	DefaultUSBRouteTable   = 45678
	DefaultUSBRulePriority = 5190
	DefaultProbeTimeout    = 4 * time.Second

	stateFileVersion    = 2
	tailscaleRouteTable = 52
	ownNetworksRulePrio = 5200
	wiredDefaultMetric  = 100
)

var (
	ErrNoUSBCompanion            = errors.New("uplink: no Google USB tethering companion interface found")
	ErrAmbiguousUSBCompanion     = errors.New("uplink: multiple Google USB tethering companion interfaces found")
	ErrUSBNotReady               = errors.New("uplink: USB companion interface is not ready")
	ErrUSBLeaseMissing           = errors.New("uplink: USB companion DHCPv4 route missing in dedicated table")
	ErrUSBTampered               = errors.New("uplink: USB companion routing table entry is ambiguous or invalid")
	ErrUSBAddressMismatch        = errors.New("uplink: USB companion route prefsrc is not present on interface")
	ErrNoPrimaryLink             = errors.New("uplink: no physical primary default route found")
	ErrUnauthenticatedActivation = errors.New("uplink: activation requires Authenticated=true")
	ErrForwardingEnabled         = errors.New("uplink: IP forwarding is enabled; refusing backup activation")
	ErrInvalidInterface          = errors.New("uplink: invalid network interface name")
	ErrInvalidConfig             = errors.New("uplink: invalid configuration")
	ErrInterfaceMismatch         = errors.New("uplink: traffic samples are for different interfaces")
	ErrLinkNotFound              = errors.New("uplink: networkd link not found")
	ErrForeignBackupRoute        = errors.New("uplink: another default route is in the backup's routing table")
)

type AmbiguousCompanionError struct {
	Interfaces []string
}

func (e *AmbiguousCompanionError) Error() string {
	return fmt.Sprintf("%s: %s", ErrAmbiguousUSBCompanion, strings.Join(e.Interfaces, ", "))
}
func (e *AmbiguousCompanionError) Unwrap() error { return ErrAmbiguousUSBCompanion }

type LinkRole string

const (
	LinkRolePrimary LinkRole = "primary"
	LinkRoleUSB     LinkRole = "usb"
)

type LinkKind string

const (
	LinkKindWired LinkKind = "wired"
	LinkKindWifi  LinkKind = "wifi"
)

type ProbeMode string

const (
	ProbeModeAuto       ProbeMode = ""
	ProbeModeParallel   ProbeMode = "parallel"
	ProbeModeSequential ProbeMode = "sequential"
)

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
	LocalIP      netip.Addr     `json:"localIp,omitempty"`
	Prefix       netip.Prefix   `json:"prefix,omitempty"`
	Gateway      netip.Addr     `json:"gateway,omitempty"`
	RouteMetric  int            `json:"routeMetric,omitempty"`
	LiveIPv4     []netip.Prefix `json:"liveIpv4,omitempty"`
}

func (c USBCompanion) HasValidRoute() bool {
	return isPrivateUnicastIPv4(c.LocalIP) && isPrivateUnicastIPv4(c.Gateway) && c.LocalIP != c.Gateway &&
		isPrivateSubnet(c.Prefix) && c.Prefix.Contains(c.LocalIP) && c.Prefix.Contains(c.Gateway) &&
		slices.ContainsFunc(c.LiveIPv4, func(p netip.Prefix) bool { return p.IsValid() && p.Addr() == c.LocalIP })
}

func (c USBCompanion) Ready() bool { return c.Carrier && c.HasValidRoute() }

type PrimaryLink struct {
	Interface string     `json:"interface"`
	IfIndex   int        `json:"ifindex"`
	Kind      LinkKind   `json:"kind"`
	Gateway   netip.Addr `json:"gateway"`
	Metric    int        `json:"metric"`
	PrefSrc   netip.Addr `json:"prefSrc,omitempty"`
	HasIPv4   bool       `json:"hasIpv4"`
	HasIPv6   bool       `json:"hasIpv6,omitempty"`
	Carrier   bool       `json:"carrier"`
	OperState string     `json:"operState,omitempty"`
	MAC       string     `json:"mac,omitempty"`
}

type TrafficSample struct {
	Interface string    `json:"interface"`
	IfIndex   int       `json:"ifindex"`
	MAC       string    `json:"mac,omitempty"`
	SampledAt time.Time `json:"sampledAt"`
	RxBytes   uint64    `json:"rxBytes"`
	TxBytes   uint64    `json:"txBytes"`
	RxPackets uint64    `json:"rxPackets"`
	TxPackets uint64    `json:"txPackets"`
}

type TrafficDelta struct {
	Interface string        `json:"interface"`
	Elapsed   time.Duration `json:"elapsed"`
	RxBytes   uint64        `json:"rxBytes"`
	TxBytes   uint64        `json:"txBytes"`
	Total     uint64        `json:"totalBytes"`
	RxPackets uint64        `json:"rxPackets"`
	TxPackets uint64        `json:"txPackets"`
	Reset     bool          `json:"reset"`
}

func ComputeTrafficDelta(prev, cur TrafficSample) (TrafficDelta, error) {
	if prev.Interface == "" || prev.Interface != cur.Interface {
		return TrafficDelta{}, fmt.Errorf("%w: %q vs %q", ErrInterfaceMismatch, prev.Interface, cur.Interface)
	}
	reset := (prev.IfIndex > 0 && cur.IfIndex > 0 && prev.IfIndex != cur.IfIndex) ||
		(prev.MAC != "" && cur.MAC != "" && !strings.EqualFold(prev.MAC, cur.MAC)) ||
		cur.RxBytes < prev.RxBytes || cur.TxBytes < prev.TxBytes ||
		cur.RxPackets < prev.RxPackets || cur.TxPackets < prev.TxPackets
	d := TrafficDelta{Interface: cur.Interface, Elapsed: max(cur.SampledAt.Sub(prev.SampledAt), 0), Reset: reset}
	if reset {
		d.RxBytes, d.TxBytes, d.RxPackets, d.TxPackets = cur.RxBytes, cur.TxBytes, cur.RxPackets, cur.TxPackets
	} else {
		d.RxBytes, d.TxBytes = cur.RxBytes-prev.RxBytes, cur.TxBytes-prev.TxBytes
		d.RxPackets, d.TxPackets = cur.RxPackets-prev.RxPackets, cur.TxPackets-prev.TxPackets
	}
	d.Total = d.RxBytes + d.TxBytes
	return d, nil
}

type ProbeTarget struct {
	Name             string `json:"name"`
	URL              string `json:"url"`
	ExpectedStatuses []int  `json:"expectedStatuses,omitempty"`
}

func (t ProbeTarget) Validate() error {
	if u, err := url.Parse(t.URL); err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
		return fmt.Errorf("%w: probe target %q must be a plain https URL with a host", ErrInvalidConfig, t.Name)
	}
	return nil
}

func DefaultProbeTargets() []ProbeTarget {
	return []ProbeTarget{
		{Name: "cloudflare", URL: "https://cp.cloudflare.com/generate_204", ExpectedStatuses: []int{204, 200}},
		{Name: "google", URL: "https://connectivitycheck.gstatic.com/generate_204", ExpectedStatuses: []int{204, 200}},
		{Name: "mozilla", URL: "https://detectportal.firefox.com/canonical.html", ExpectedStatuses: []int{200, 204}},
	}
}

type ProbeOptions struct {
	Targets          []ProbeTarget
	MinSuccess       int
	PerTargetTimeout time.Duration
	Mode             ProbeMode
	DNSServers       []netip.Addr
	IPv4Only         *bool
}

type TargetProbeResult struct {
	Name       string        `json:"name"`
	URL        string        `json:"url"`
	Reachable  bool          `json:"reachable"`
	StatusCode int           `json:"statusCode,omitempty"`
	Latency    time.Duration `json:"latency"`
	ResolvedIP netip.Addr    `json:"resolvedIp,omitempty"`
	Error      string        `json:"error,omitempty"`
}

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

type ActivateRequest struct {
	Authenticated       bool
	Companion           USBCompanion
	DNSServers          []netip.Addr
	UseGatewayDNS       *bool
	OwnDomains          []string
	SuppressIPv6Default *bool
}

type DeactivateOptions struct {
	KeepUSBRule bool
}

type InstalledIPv4Route struct {
	Dev      string     `json:"dev"`
	Gateway  netip.Addr `json:"gateway"`
	PrefSrc  netip.Addr `json:"prefSrc"`
	Metric   int        `json:"metric"`
	Protocol int        `json:"protocol"`
	Onlink   bool       `json:"onlink"`
}

type InstalledIPv6Route struct {
	Metric   int `json:"metric"`
	Protocol int `json:"protocol"`
}

type ActivationState struct {
	Version        int                 `json:"version"`
	Active         bool                `json:"active"`
	Pending        bool                `json:"pending,omitempty"`
	RuleInterface  string              `json:"ruleInterface,omitempty"`
	RulePriority   int                 `json:"rulePriority,omitempty"`
	RuleTable      int                 `json:"ruleTable,omitempty"`
	Interface      string              `json:"interface,omitempty"`
	IfIndex        int                 `json:"ifindex,omitempty"`
	MAC            string              `json:"mac,omitempty"`
	LocalIP        netip.Addr          `json:"localIp,omitempty"`
	Gateway        netip.Addr          `json:"gateway,omitempty"`
	IPv4Route      *InstalledIPv4Route `json:"ipv4Route,omitempty"`
	IPv6Route      *InstalledIPv6Route `json:"ipv6Route,omitempty"`
	IPv6Suppressed bool                `json:"ipv6Suppressed,omitempty"`
	DNSApplied     bool                `json:"dnsApplied,omitempty"`
	DNSServers     []netip.Addr        `json:"dnsServers,omitempty"`
	DNSDomains     []string            `json:"dnsDomains,omitempty"`
	UpdatedAt      time.Time           `json:"updatedAt"`
}

type CleanupReport struct {
	HadStateFile       bool     `json:"hadStateFile"`
	CorruptStateFile   bool     `json:"corruptStateFile,omitempty"`
	RemovedIPv4Routes  int      `json:"removedIpv4Routes"`
	RemovedIPv6Routes  int      `json:"removedIpv6Routes"`
	RemovedHomeRoutes  int      `json:"removedHomeRoutes"`
	RemovedPolicyRules int      `json:"removedPolicyRules"`
	RevertedDNSLinks   []string `json:"revertedDnsLinks,omitempty"`
	SkippedDNSLinks    []string `json:"skippedDnsLinks,omitempty"`
	StateFileRemoved   bool     `json:"stateFileRemoved"`
}

func (r CleanupReport) WasDirty() bool {
	return r.HadStateFile || r.CorruptStateFile || r.RemovedIPv4Routes > 0 ||
		r.RemovedIPv6Routes > 0 || r.RemovedHomeRoutes > 0 || r.RemovedPolicyRules > 0 || len(r.RevertedDNSLinks) > 0 || r.StateFileRemoved
}

type HostSafetyStatus struct {
	IPv4Forwarding    bool `json:"ipv4Forwarding"`
	IPv6Forwarding    bool `json:"ipv6Forwarding"`
	USBIPv4Forwarding bool `json:"usbIpv4Forwarding"`
	USBIPv6Forwarding bool `json:"usbIpv6Forwarding"`
}

func (s HostSafetyStatus) Safe() bool {
	return !s.IPv4Forwarding && !s.IPv6Forwarding && !s.USBIPv4Forwarding && !s.USBIPv6Forwarding
}

type Config struct {
	SysRoot             string
	ProcRoot            string
	StatePath           string
	IPBinary            string
	BackupRouteMetric   int
	RouteProtocol       int
	USBRouteTable       int
	USBRulePriority     int
	OwnDomains          []string
	FallbackDNS         []netip.Addr
	EnforceNoForwarding *bool

	Runner CommandRunner
	DNS    DNSManager
	Prober Prober
	Now    func() time.Time
}

func DefaultConfig() Config {
	t := true
	return Config{
		SysRoot: DefaultSysRoot, ProcRoot: DefaultProcRoot, StatePath: DefaultStatePath, IPBinary: DefaultIPBinary,
		BackupRouteMetric: DefaultBackupRouteMetric, RouteProtocol: DefaultRouteProtocol,
		USBRouteTable: DefaultUSBRouteTable, USBRulePriority: DefaultUSBRulePriority,
		OwnDomains:          []string{"whombat.com"},
		FallbackDNS:         []netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("8.8.8.8")},
		EnforceNoForwarding: &t,
	}
}

func (c Config) withDefaults() Config {
	def := DefaultConfig()
	c.SysRoot = cmp.Or(c.SysRoot, def.SysRoot)
	c.ProcRoot = cmp.Or(c.ProcRoot, def.ProcRoot)
	c.StatePath = cmp.Or(c.StatePath, def.StatePath)
	c.IPBinary = cmp.Or(c.IPBinary, def.IPBinary)
	c.BackupRouteMetric = cmp.Or(c.BackupRouteMetric, def.BackupRouteMetric)
	c.RouteProtocol = cmp.Or(c.RouteProtocol, def.RouteProtocol)
	c.USBRouteTable = cmp.Or(c.USBRouteTable, def.USBRouteTable)
	c.USBRulePriority = cmp.Or(c.USBRulePriority, def.USBRulePriority)
	if len(c.OwnDomains) == 0 {
		c.OwnDomains = slices.Clone(def.OwnDomains)
	}
	if len(c.FallbackDNS) == 0 {
		c.FallbackDNS = slices.Clone(def.FallbackDNS)
	}
	if c.EnforceNoForwarding == nil {
		c.EnforceNoForwarding = def.EnforceNoForwarding
	}
	return c
}

var (
	reservedRouteProtos = []int{18, 42, 84, 99, 186, 187, 188, 189, 192}
	ifaceNameRe         = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$`)
	domainRe            = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$`)
	privateNets         = []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8"), netip.MustParsePrefix("172.16.0.0/12"), netip.MustParsePrefix("192.168.0.0/16")}
	cgnatPrefix         = netip.MustParsePrefix("100.64.0.0/10")
	ipv4Broadcast       = netip.AddrFrom4([4]byte{255, 255, 255, 255})
	defaultIPv6DNS      = []netip.Addr{netip.MustParseAddr("2606:4700:4700::1111"), netip.MustParseAddr("2001:4860:4860::8888")}
)

func (c Config) validate() error {
	if c.BackupRouteMetric <= 0 || c.BackupRouteMetric >= wiredDefaultMetric {
		return fmt.Errorf("%w: BackupRouteMetric %d must be in 1..%d", ErrInvalidConfig, c.BackupRouteMetric, wiredDefaultMetric-1)
	}
	if c.RouteProtocol <= 16 || c.RouteProtocol >= 255 || slices.Contains(reservedRouteProtos, c.RouteProtocol) {
		return fmt.Errorf("%w: RouteProtocol %d must be unassigned in 17..254", ErrInvalidConfig, c.RouteProtocol)
	}
	if c.USBRouteTable <= 0 || c.USBRouteTable == tailscaleRouteTable || c.USBRouteTable == homeRouteTable ||
		(c.USBRouteTable >= 253 && c.USBRouteTable <= 255) {
		return fmt.Errorf("%w: USBRouteTable %d conflicts with reserved or Tailscale tables", ErrInvalidConfig, c.USBRouteTable)
	}
	if c.USBRulePriority <= 0 || c.USBRulePriority >= ownNetworksRulePrio {
		return fmt.Errorf("%w: USBRulePriority %d must be in 1..%d", ErrInvalidConfig, c.USBRulePriority, ownNetworksRulePrio-1)
	}
	for _, d := range c.OwnDomains {
		if err := ValidateDomain(d); err != nil {
			return err
		}
	}
	for _, ip := range c.FallbackDNS {
		if !isPublicUnicastIPv4(ip) {
			return fmt.Errorf("%w: fallback DNS %q must be a valid public IPv4 address", ErrInvalidConfig, ip)
		}
	}
	return nil
}

func ValidateInterfaceName(name string) error {
	if !ifaceNameRe.MatchString(name) || strings.Contains(name, "..") {
		return fmt.Errorf("%w: %q", ErrInvalidInterface, name)
	}
	return nil
}

func ValidateDomain(d string) error {
	if d != "." && (len(d) == 0 || len(d) > 253 || !domainRe.MatchString(d)) {
		return fmt.Errorf("%w: invalid DNS domain %q", ErrInvalidConfig, d)
	}
	return nil
}

func isUsableUnicastIPv4(ip netip.Addr) bool {
	return ip.IsValid() && ip.Is4() && ip.Zone() == "" && !ip.IsUnspecified() && !ip.IsLoopback() &&
		!ip.IsMulticast() && !ip.IsLinkLocalUnicast() && !ip.IsLinkLocalMulticast() && ip != ipv4Broadcast
}
func isPrivateUnicastIPv4(ip netip.Addr) bool { return isUsableUnicastIPv4(ip) && ip.IsPrivate() }
func isPublicUnicastIPv4(ip netip.Addr) bool {
	return isUsableUnicastIPv4(ip) && !ip.IsPrivate() && !cgnatPrefix.Contains(ip)
}
func isPrivateSubnet(p netip.Prefix) bool {
	if !p.IsValid() || !p.Addr().Is4() || p.Bits() < 8 || p.Bits() > 31 {
		return false
	}
	m := p.Masked()
	return slices.ContainsFunc(privateNets, func(r netip.Prefix) bool { return r.Contains(m.Addr()) && m.Bits() >= r.Bits() })
}
func isUsableGlobalIPv6(ip netip.Addr) bool {
	return ip.IsValid() && ip.Is6() && ip.Zone() == "" && ip.IsGlobalUnicast()
}
func isUsableGatewayIPv6(ip netip.Addr) bool {
	return ip.IsValid() && ip.Is6() && ip.Zone() == "" && (ip.IsGlobalUnicast() || ip.IsLinkLocalUnicast())
}
func isAcceptedUSBDriver(d string) bool { return d == DriverCDCNCM || d == DriverRNDISHost }
func boolVal(p *bool, def bool) bool {
	if p == nil {
		return def
	}
	return *p
}
