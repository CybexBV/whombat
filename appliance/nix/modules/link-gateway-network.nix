# The phone can be called en*, just like a cable. Claim it before the Wi-Fi-only
# rule (05) and keep its DHCP routes in a table used only by bound USB sockets.
{ lib, ... }:
{
  systemd.network.config.networkConfig.ManageForeignRoutingPolicyRules = lib.mkDefault false;
  systemd.network.networks."04-whombat-link-gateway-usb" = {
    matchConfig = {
      Driver = "cdc_ncm rndis_host";
      Property = "ID_BUS=usb ID_VENDOR_ID=18d1";
    };
    linkConfig = {
      RequiredForOnline = "no";
      Group = 45678;
    };
    networkConfig = {
      DHCP = "ipv4";
      IPv6AcceptRA = false;
      LinkLocalAddressing = "no";
      LLMNR = false;
      MulticastDNS = false;
      DNSDefaultRoute = false;
      IPv4Forwarding = false;
      IPv6Forwarding = false;
    };
    dhcpV4Config = {
      # Only the advertised router, never arbitrary classless routes. The
      # network service reads the lease address and router from this table.
      UseRoutes = false;
      UseGateway = true;
      RouteTable = 45678;
      UseDNS = false;
      UseDomains = false;
      UseNTP = false;
      UseHostname = false;
      UseTimezone = false;
      UseSIP = false;
      SendHostname = false;
    };
  };

  # The root network service talks to the Pixel only through its USB link.
  whombat.network.extraOutputRules = ''
    meta oifgroup 45678 meta skuid 0 tcp dport 48620 accept comment "Link Gateway over USB"
  '';

  # No LAN or Tailscale client can use the phone. Keep its USB subnet out of
  # the private LAN listener and container port exceptions on en* interfaces.
  networking.nftables.tables.whombat-link-gateway = {
    family = "inet";
    content = ''
      chain forward {
        type filter hook forward priority filter - 10; policy accept;
        meta iifgroup 45678 drop
        meta oifgroup 45678 drop
      }
      # The ordinary private-network grants must not expose phone services
      # or send traffic for a disconnected home network through the tether.
      chain output {
        type filter hook output priority filter - 10; policy accept;
        meta oifgroup 45678 meta skuid 0 tcp dport 48620 accept
        meta oifgroup 45678 tcp dport 48620 drop
        meta oifgroup 45678 udp sport 68 udp dport 67 accept
        meta oifgroup 45678 meta l4proto { tcp, udp } th dport 53 accept
        meta oifgroup 45678 ip daddr { 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16 } drop
      }
      chain input {
        type filter hook input priority filter - 10; policy accept;
        meta iifgroup 45678 ct state established,related accept
        meta iifgroup 45678 udp sport 67 udp dport 68 accept
        meta iifgroup 45678 drop
      }
    '';
  };
}
