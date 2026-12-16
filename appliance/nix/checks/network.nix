{
  lib,
  c,
  installer,
}:
# NX-342: Wi-Fi without power saving, USB sticks switched to Wi-Fi, switched on at every start; the installer
# too.
assert lib.all
  (
    cfg:
    cfg.networking.wireless.iwd.settings.DriverQuirks.PowerSaveDisable == "*"
    && cfg.hardware.usb-modeswitch.enable
    && lib.elem "multi-user.target" cfg.systemd.services.whombat-wifi-on.wantedBy
  )
  [
    c
    installer
  ];
# The USB phone keeps a private path even in Wi-Fi-only mode.
assert
  let
    phone = c.systemd.network.networks."04-whombat-link-gateway-usb";
    firewall = c.networking.nftables.tables.whombat-link-gateway.content;
  in
  phone.linkConfig.Group == 45678
  && phone.dhcpV4Config.RouteTable == 45678
  && phone.dhcpV4Config.UseGateway
  && !phone.dhcpV4Config.UseRoutes
  && !phone.dhcpV4Config.UseDNS
  && !phone.networkConfig.IPv6AcceptRA
  && lib.hasInfix "meta oifgroup 45678 meta skuid 0 tcp dport 48620 accept" c.whombat.network.extraOutputRules
  && lib.hasInfix "meta oifgroup 45678 tcp dport 48620 drop" firewall
  && lib.hasInfix "meta oifgroup 45678 drop" firewall
  && lib.hasInfix "meta iifgroup 45678 drop" firewall;
# Installer and installed system share working secondary DNS, including when DHCP's server fails.
assert lib.all
  (
    cfg:
    cfg.services.resolved.enable
    && lib.hasInfix "8.8.8.8" cfg.services.resolved.settings.Resolve.FallbackDNS
    && cfg.systemd.timers.whombat-dns-fallback.timerConfig.OnUnitInactiveSec == "60s"
  )
  [
    c
    installer
  ];
# NX-509: the box's own domains on the installer's Wi-Fi as on the appliance's, and its DNS fallback knows them.
assert lib.all
  (
    cfg:
    cfg.systemd.network.networks."91-whombat-wifi".domains == [ "~whombat.com" ]
    && cfg.systemd.services.whombat-dns-fallback.environment.WHOMBAT_OWN_DNS_DOMAINS == "whombat.com"
  )
  [
    c
    installer
  ];
true
