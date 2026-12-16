// Package uplink implements the Linux network plumbing for Whombat-only cellular backup
// via a USB-tethered Google Pixel companion phone. It contains no daemon loop or failover
// state machine: the link-gateway daemon drives Controller directly.
//
// # Home / systemd-networkd Model
//
// systemd 262.2 networkd does not create /run/systemd/netif/leases/<ifindex>. Instead, NixOS
// configures the Pixel USB link with DHCPv4 UseRoutes=false, UseGateway=true, RouteTable=45678
// and no global policy rules: networkd assigns a dynamic noprefixroute private IPv4 address on
// the USB interface and installs only a DHCPv4 default route in table 45678 (no main routes).
//
// # Daemon Lifecycle
//
//  1. Startup cleanup: Call CleanupStaleState(ctx) unconditionally on daemon start to remove any
//     owned backup routes, stale/detached USB oif rules, or USB runtime DNS left by a crash or unplug.
//  2. Discovery: Call DiscoverUSB(ctx) or DiscoverReadyUSB(ctx) to verify the unique Google (18d1)
//     cdc_ncm/rndis_host interface in sysfs and validate the single DHCPv4 default route in table
//     45678 against the interface's live private IPv4 subnet (rejecting ambiguous or tampered entries).
//  3. Pre-auth preparation: Call PrepareUSB(ctx, comp) to idempotently add ONLY
//     `ip -4 rule add priority 5190 oif <verified usb> lookup 45678` (cleaning stale owned rules).
//     Unbound host traffic is unaffected; sockets bound via SO_BINDTODEVICE(<usb>) reach the phone
//     before auth and run USB connectivity probes.
//  4. Probes & accounting: Call DiscoverPrimary(ctx), ProbePrimary(ctx, iface, opts) (works while
//     USB backup is active; probes IPv4 when available so IPv6-only outages do not look down, and
//     supports IPv6-only primaries), ProbeUSB(ctx, comp, opts), SampleTraffic(iface), and
//     ComputeTrafficDelta.
//  5. Activation: Call Activate(ctx, ActivateRequest{Authenticated: true, ...}). Re-verifies sysfs,
//     table-45678 DHCP route, live IP, and disabled forwarding; ensures the USB oif rule; writes
//     write-ahead state to /run/whombat-link-gateway/uplink-state.json; requires rules 5280/5281, then
//     exclusively adds (`ip route add`, never replace) owned metric-50 proto-242 IPv4 default (`onlink`)
//     and optional IPv6 unreachable default in table 45679 (skipped if IPv6 unavailable), so any primary
//     metric loses to them; refuses any other default there. The same IPv4 default in main is best
//     effort, for Tailscale's own packets. Sets USB runtime DNS via org.freedesktop.network1
//     (phone gateway when appropriate + explicit public backstops, ~. and ~whombat.com, DefaultRoute=true).
//     Before the default routes it points the private ranges (10/8, 172.16/12, 192.168/16, 100.64/10,
//     fc00::/7) at the primary's own router in table 45679, asked after Tailscale's rules (home.go), so
//     other home networks stay reachable. Call SyncHomeRoutes(ctx) periodically while active to follow
//     the primary (DHCP renewal, cable plugged or pulled, routes dropped by networkd) and to put back
//     lost backup defaults on the same authenticated phone.
//  6. Deactivation: Call Deactivate(ctx, opts) to revert USB DNS, delete only exact recorded routes
//     (never flush), remove the home rules and routes once the default routes are gone, and remove the
//     USB oif rule unless opts.KeepUSBRule is set on a live companion.
//
// # System Dependencies
//
//   - Binary: ip (iproute2, via Config.IPBinary). No shell, resolvectl, or networkctl.
//   - D-Bus: org.freedesktop.network1 /org/freedesktop/network1 org.freedesktop.network1.Manager
//     (DescribeLink, SetLinkDNSEx, SetLinkDomains, SetLinkDefaultRoute, RevertLinkDNS).
//   - Capability: CAP_NET_ADMIN (route/rule mutations and networkd D-Bus DNS authorization).
package uplink
