// Package uplink implements the Linux network plumbing for Whombat-only cellular backup
// via a permanently USB-tethered Google Pixel companion phone.
//
// This package owns discovery, traffic sampling, interface-bound public HTTPS reachability
// checks, safe backup default-route and DNS activation/deactivation, host forwarding guards,
// and crash/stale-state cleanup. It intentionally contains no daemon loop, timer, or failover
// state machine: a later link-gateway daemon package drives this API.
//
// # Integration Lifecycle (for the next daemon package)
//
//  1. Startup cleanup: Call Controller.CleanupStaleState(ctx) unconditionally on daemon start
//     (even before opt-in is loaded) so routes, policy rules, or USB runtime DNS left behind
//     by an earlier crash or SIGKILL are swept cleanly without touching primary or Tailscale links.
//  2. Discovery (read-only): Call Controller.DiscoverUSB(ctx) or Controller.DiscoverReadyUSB(ctx)
//     to locate the single genuine Google USB tethering interface (sysfs vendor 18d1, kernel driver
//     cdc_ncm or rndis_host) and parse its systemd-networkd DHCPv4 lease (local IPv4 and gateway).
//     Zero interfaces returns ErrNoUSBCompanion; more than one returns ErrAmbiguousUSBCompanion.
//  3. Primary identification (read-only): Call Controller.DiscoverPrimary(ctx) (or pass an
//     explicit physical primary interface) to identify the active physical primary uplink
//     (wired metric 100 or Wi-Fi metric 600). Backup routes tagged with RouteProtocol (186) and
//     companion USB links are excluded so the primary remains discoverable even while backup is active.
//  4. Connectivity probes (15 s cadence in the daemon):
//     - Call Controller.ProbePrimary(ctx, primaryIface, opts) to verify public HTTPS reachability
//     strictly over the physical primary via SO_BINDTODEVICE (works even while backup is active).
//     - Only after user opt-in / authenticated pairing, call Controller.ProbeUSB(ctx, companion, opts)
//     to verify public HTTPS reachability over the USB companion. When backup is inactive, ProbeUSB
//     uses a dedicated policy routing table (default 186) matched strictly by packet fwmark
//     (default 0x00004c47, priority 5190) plus SO_BINDTODEVICE, so main table routes and normal
//     host traffic are completely untouched. Set ProbeOptions.KeepProbeRoute=true in steady-state
//     15 s polling to avoid repeated netlink churn, and call Controller.ClearUSBProbeRoute(ctx)
//     when disarming or on USB unplug.
//  5. Traffic accounting: Call Controller.SampleTraffic(iface) on each tick and pass consecutive
//     samples to ComputeTrafficDelta to track cellular Rx/Tx bytes safely across USB replugs and
//     counter resets.
//  6. Backup activation: Call Controller.Activate(ctx, ActivateRequest{Authenticated: true, ...}).
//     Activate re-verifies sysfs identity, lease validity, live interface IPv4, and disabled kernel
//     forwarding (ErrForwardingEnabled), writes crash-recovery intent to /run/whombat-link-gateway/uplink-state.json,
//     installs the backup IPv4 default route (metric 50, proto 186) in main, optionally installs an
//     IPv6 unreachable default route (metric 50, proto 186) so dual-stack connections do not stall on
//     a dead primary while LAN/Tailscale IPv6 stay intact, and configures runtime DNS on the USB link
//     via systemd-networkd D-Bus (~. and ~whombat.com routing-only domains plus DefaultRoute=true).
//     Any partial failure triggers immediate rollback.
//  7. Backup deactivation: Call Controller.Deactivate(ctx, opts) to revert USB runtime DNS, remove
//     all proto 186 backup routes from main, and optionally clear standby probe plumbing.
//
// # Interaction with Existing Appliance Networking
//
//   - NixOS module: appliance/nix/modules/link-gateway-network.nix installs
//     04-whombat-link-gateway-usb.network (sorting before /run/systemd/network/05-whombat-cable-off.network
//     and 90-whombat-default.network), disables kernel/interface forwarding, and drops all forwarded
//     packets in table inet whombat-link-gateway.
//   - Tailscale: Policy rules use priority 5190 (< 5200 whombat-own-networks-first), routing table 186
//     (!= 52), and packet mark 0x00004c47 (zero overlap with Tailscale's 0x80000/0xff0000 mark).
//     LAN subnets remain matched by rule 5200 (lookup main suppress_prefixlength 0).
//   - DNS fallback (whombat-dns-fallback): In standby, the USB link has DefaultRoute=false so
//     whombat-dns-fallback ignores it. While active, the USB link has runtime DNS/domains
//     (ConfigSource=="runtime"), which whombat-dns-fallback respects without modifying or reverting.
//   - Firewall (whombat-egress): Outbound TCP 443 and UDP/TCP 53 are already allowed for host UIDs,
//     so HTTPS probes and interface-bound DNS work without relaxing egress rules.
//
// # Required System Tools, D-Bus Interfaces, and Service Capabilities (for the daemon NixOS unit)
//
//   - External binaries: ip (iproute2, e.g. ${pkgs.iproute2}/bin/ip, configured via Config.IPBinary).
//     No shell (/bin/sh), resolvectl, or networkctl binary is invoked by this package.
//   - D-Bus endpoints: System bus (/run/dbus/system_bus_socket), destination org.freedesktop.network1
//     object /org/freedesktop/network1 interface org.freedesktop.network1.Manager (methods:
//     DescribeLink, SetLinkDNSEx, SetLinkDomains, SetLinkDefaultRoute, RevertLinkDNS).
//     Note: systemd-resolved rejects direct SetLinkDNS on networkd-managed links with LinkBusy,
//     so DNS mutations go through systemd-networkd over D-Bus.
//   - Linux capabilities:
//   - CAP_NET_ADMIN: required for ip route/rule mutations, SO_MARK on probe sockets, and
//     systemd-networkd D-Bus DNS authorization.
//   - CAP_NET_RAW: optional on Linux >= 5.7 for SO_BINDTODEVICE on non-VRF devices, but harmless
//     to omit when running on Whombat's kernel (7.3.x). Keep CapabilityBoundingSet and
//     AmbientCapabilities limited to CAP_NET_ADMIN (plus CAP_NET_RAW only if VRF binding is ever added).
//   - Recommended systemd hardening for the future daemon unit:
//   - Dedicated fixed system UID/GID (or root if paired with other privileged helpers, though a
//     dedicated non-root user with AmbientCapabilities=CAP_NET_ADMIN and NoNewPrivileges=true
//     is sufficient for all uplink operations as long as D-Bus policy or polkit/CAP_NET_ADMIN
//     authorizes org.freedesktop.network1 calls; networkd authorizes CAP_NET_ADMIN peers on
//     system bus).
//   - RuntimeDirectory=whombat-link-gateway, RuntimeDirectoryMode=0700 (holds uplink-state.json).
//   - ReadOnlyPaths=/sys /proc/sys/net /run/systemd/netif
//   - ProtectSystem=strict, ProtectHome=true, PrivateTmp=true, PrivateDevices=true,
//     ProtectKernelTunables=true, ProtectKernelModules=true, ProtectControlGroups=true,
//     RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK.
package uplink
