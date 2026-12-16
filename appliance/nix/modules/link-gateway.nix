# A local service holds a short lease on the phone credential. Only the server
# can reach its socket. Settings and counters live on the encrypted volume.
{ config, pkgs, ... }:
let
  state = "${config.whombat.persistDir}/link-gateway";
  gateway = "${pkgs.whombat-link-gateway}/bin/whombat-link-gateway";
in
{
  systemd.tmpfiles.settings."10-whombat-persist"."${state}".d = {
    mode = "0700";
    user = "root";
    group = "root";
  };

  systemd.services.whombat-link-gateway = {
    description = "Manage the USB phone and Whombat's mobile internet backup";
    wantedBy = [ "multi-user.target" ];
    requires = [ "whombat-persist.target" ];
    after = [
      "whombat-persist.target"
      "systemd-networkd.service"
      "systemd-resolved.service"
      "dbus.service"
    ];
    before = [ "whombat-server.service" ];
    path = [ pkgs.iproute2 ];
    serviceConfig = {
      User = "root";
      Group = "whombat";
      RuntimeDirectory = "whombat-link-gateway";
      RuntimeDirectoryMode = "0755";
      # Keep the route journal and the metered marker until cleanup succeeds.
      RuntimeDirectoryPreserve = "yes";
      UMask = "0077";
      ExecStart = "${gateway} -server-uid ${toString config.whombat.ids.whombat} -state-dir ${state}";
      ExecStopPost = "${gateway} -cleanup";
      Restart = "always";
      RestartSec = "5s";
      TimeoutStopSec = "20s";
      LimitCORE = 0;
      NoNewPrivileges = true;
      CapabilityBoundingSet = [ "CAP_NET_ADMIN" ];
      RestrictAddressFamilies = [
        "AF_UNIX"
        "AF_INET"
        "AF_INET6"
        "AF_NETLINK"
      ];
      ProtectSystem = "strict";
      ReadWritePaths = [ state ];
      InaccessiblePaths = [
        "-/persist/identity"
        "-/persist/secrets"
        "-/persist/whombat"
        "-/persist/manager"
        "-/persist/postgres"
        "-/persist/backup"
      ];
      ProtectHome = true;
      ProtectKernelTunables = true;
      ProtectKernelModules = true;
      ProtectKernelLogs = true;
      ProtectControlGroups = true;
      ProtectClock = true;
      PrivateDevices = true;
      PrivateTmp = true;
      LockPersonality = true;
      RestrictNamespaces = true;
      RestrictSUIDSGID = true;
      MemoryDenyWriteExecute = true;
    };
  };
}
