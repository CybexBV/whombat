# Standby networking and non-forwarding guardrails for a USB-tethered Google Pixel companion used as
# Whombat-only cellular backup.
#
# - Scoped strictly to Google USB vendor 18d1 with kernel drivers cdc_ncm or rndis_host so ordinary
#   wired interfaces, Wi-Fi, and unrelated USB Ethernet adapters are never disturbed.
# - The networkd unit (04-whombat-link-gateway-usb) sorts before /run/systemd/network/05-whombat-cable-off.network
#   (Wi-Fi-only mode) and 90-whombat-default.network (ordinary wired DHCP at metric 100), so Android USB interfaces
#   named usb0 or en* stay in passive DHCPv4 standby regardless of interface naming or Wi-Fi-only mode.
# - Standby acquires only an IPv4 lease (local IP and saved ROUTER in networkd's lease file) with no routes,
#   no DNS, no domains, no NTP, and no IPv6 router advertisements. No route or DNS takeover happens before
#   an authenticated daemon activates backup.
# - Packet forwarding is disabled at kernel, interface, and nftables layers so neither LAN hosts nor Tailscale
#   peers can route or exit through the phone.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.whombat.linkGateway.network;
  inherit (lib) mkOption types;
  driverGlob = lib.concatStringsSep "|" cfg.usbDrivers;
  udevRules = pkgs.writeTextFile {
    name = "whombat-link-gateway-usb-udev-rules";
    destination = "/lib/udev/rules.d/85-whombat-link-gateway-usb.rules";
    text = ''
      # Tag Google USB tethering interfaces (vendor 18d1, cdc_ncm or rndis_host) without renaming or
      # disturbing unrelated USB Ethernet adapters.
      ACTION=="add|change", SUBSYSTEM=="net", ENV{ID_BUS}=="usb", ENV{ID_VENDOR_ID}=="${cfg.usbVendorId}", ENV{ID_NET_DRIVER}=="${driverGlob}", ENV{WHOMBAT_LINK_GATEWAY_USB}="1"
    '';
  };
in
{
  options.whombat.linkGateway.network = {
    enable = mkOption {
      type = types.bool;
      default = true;
      description = ''
        Passive DHCPv4-only standby networking and non-forwarding guardrails for a USB-tethered Google Pixel
        companion used as Whombat-only cellular backup. Matches only USB vendor 18d1 with cdc_ncm or rndis_host
        and has no effect when no tethered Google Pixel is attached.
      '';
    };
    usbVendorId = mkOption {
      type = types.str;
      default = "18d1";
      readOnly = true;
      description = "Google USB vendor ID matched for the companion phone's USB tethering interface.";
    };
    usbDrivers = mkOption {
      type = types.listOf types.str;
      default = [
        "cdc_ncm"
        "rndis_host"
      ];
      readOnly = true;
      description = "Kernel network drivers accepted for the companion phone's USB tethering interface.";
    };
    standbyRouteMetric = mkOption {
      type = types.ints.between 1000 4294967295;
      default = 2000;
      description = ''
        Defense-in-depth DHCPv4 route metric if a route were ever synthesized; UseRoutes and UseGateway remain
        disabled in standby so no routes are added before authenticated activation.
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    services.udev.packages = [ udevRules ];

    # Leave policy routing rules created by Tailscale and the future uplink controller intact across networkd reloads.
    systemd.network.config.networkConfig.ManageForeignRoutingPolicyRules = lib.mkDefault false;

    # Sorts before 05-whombat-cable-off.network, 10-whombat.network, and 90-whombat-default.network.
    systemd.network.networks."04-whombat-link-gateway-usb" = {
      matchConfig = {
        Driver = lib.concatStringsSep " " cfg.usbDrivers;
        Kind = "!*";
        Property = [
          "ID_BUS=usb"
          "ID_VENDOR_ID=${cfg.usbVendorId}"
        ];
      };
      linkConfig = {
        # Optional companion link must never delay boot or network-online.target.
        RequiredForOnline = "no";
      };
      networkConfig = {
        # Acquire only an IPv4 lease and keep the link in passive standby until authenticated activation.
        DHCP = "ipv4";
        IPv6AcceptRA = false;
        LinkLocalAddressing = "no";
        LLMNR = false;
        MulticastDNS = false;
        DNSDefaultRoute = false;
        IPv4Forwarding = false;
        IPv6Forwarding = false;
        KeepConfiguration = "no";
      };
      dhcpV4Config = {
        # Never install routes, gateway, DNS, domains, NTP, or hostname from the phone.
        # networkd still writes ADDRESS, NETMASK, and ROUTER to /run/systemd/netif/leases/<ifindex>.
        UseRoutes = false;
        UseGateway = false;
        UseDNS = false;
        UseDomains = false;
        UseNTP = false;
        UseHostname = false;
        UseTimezone = false;
        UseSIP = false;
        SendHostname = false;
        RouteMetric = cfg.standbyRouteMetric;
      };
    };

    # Keep kernel forwarding off so LAN hosts and Tailscale peers cannot share or exit through the phone.
    boot.kernel.sysctl = {
      "net.ipv4.ip_forward" = lib.mkDefault 0;
      "net.ipv6.conf.all.forwarding" = lib.mkDefault 0;
      "net.ipv6.conf.default.forwarding" = lib.mkDefault 0;
    };

    # Defense in depth: drop all forwarded packets across interfaces even if forwarding sysctls change.
    networking.nftables.tables.whombat-link-gateway = {
      family = "inet";
      content = ''
        chain forward {
          type filter hook forward priority filter; policy drop;
          counter drop comment "link-gateway: no traffic forwarding or exit via phone"
        }
      '';
    };
  };
}
