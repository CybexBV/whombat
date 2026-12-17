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
# The server connects over a credential-checked local socket. The network
# service has no write access to the rest of the encrypted volume.
assert
  let
    gateway = c.systemd.services.whombat-link-gateway;
    unit = gateway.serviceConfig;
  in
  lib.elem "multi-user.target" gateway.wantedBy
  && lib.elem "whombat-persist.target" gateway.requires
  && unit.User == "root"
  && unit.Group == "whombat"
  && unit.RuntimeDirectoryMode == "0755"
  && unit.RuntimeDirectoryPreserve == "yes"
  && unit.CapabilityBoundingSet == [ "CAP_NET_ADMIN" ]
  && unit.PrivateDevices
  && unit.ProtectSystem == "strict"
  && unit.ReadWritePaths == [ "/persist/link-gateway" ]
  && lib.hasInfix "-server-uid ${toString c.whombat.ids.whombat}" unit.ExecStart
  && lib.hasSuffix " -cleanup" unit.ExecStopPost
  && !(installer.systemd.services ? whombat-link-gateway);
# Only root reaches the separate USB worker. It cannot reach the network or stored keys.
assert
  let
    socket = c.systemd.sockets.whombat-adb-worker.socketConfig;
    worker = c.systemd.services."whombat-adb-worker@".serviceConfig;
  in
  socket.SocketMode == "0600"
  && socket.Accept
  && socket.MaxConnections == 1
  && worker.DynamicUser
  && worker.PrivateNetwork
  && worker.DevicePolicy == "closed"
  && worker.DeviceAllow == [ "char-usb_device rw" ]
  && worker.InaccessiblePaths == [ "/persist" ]
  && !(installer.systemd.sockets ? whombat-adb-worker);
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
