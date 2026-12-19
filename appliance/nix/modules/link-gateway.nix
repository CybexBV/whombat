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

  # The network daemon keeps PrivateDevices. A fresh worker has access to
  # the Pixel's USB device only while a debugging connection is requested.
  users.groups.whombat-adb.gid = config.whombat.ids.whombat-adb;
  services.udev.extraRules = ''
    SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="18d1", ATTR{product}=="Pixel 9 Pro XL", GROUP="whombat-adb", MODE="0660"
  '';
  environment.systemPackages = [
    (pkgs.writeShellScriptBin "whombat-adb-session" ''
      exec ${gateway} -adb-session
    '')
  ];
  systemd.sockets.whombat-adb-worker = {
    description = "Local USB debugging transport for Link Gateway";
    wantedBy = [ "sockets.target" ];
    socketConfig = {
      ListenStream = "/run/whombat-adb-worker.sock";
      SocketUser = "root";
      SocketMode = "0600";
      Accept = true;
      MaxConnections = 1;
      RemoveOnStop = true;
    };
  };
  systemd.services."whombat-adb-worker@" = {
    description = "Connect one authorized computer to the Pixel's USB debugging interface";
    environment = {
      GOMEMLIMIT = "48MiB";
      GOGC = "50";
      GOMAXPROCS = "4";
    };
    serviceConfig = {
      ExecStart = "${gateway} -adb-worker";
      StandardInput = "socket";
      StandardOutput = "null";
      StandardError = "journal";
      RuntimeMaxSec = "11min";
      TimeoutStopSec = "5s";
      DynamicUser = true;
      User = "whombat-adb-worker";
      SupplementaryGroups = [ "whombat-adb" ];
      DevicePolicy = "closed";
      DeviceAllow = [ "char-usb_device rw" ];
      CapabilityBoundingSet = "";
      NoNewPrivileges = true;
      PrivateNetwork = true;
      RestrictAddressFamilies = [ "AF_UNIX" ];
      ProtectSystem = "strict";
      InaccessiblePaths = [ "/persist" ];
      ProtectHome = true;
      ProtectKernelTunables = true;
      ProtectKernelModules = true;
      ProtectKernelLogs = true;
      ProtectControlGroups = true;
      LockPersonality = true;
      RestrictNamespaces = true;
      RestrictSUIDSGID = true;
      MemoryDenyWriteExecute = true;
      LimitCORE = 0;
      MemoryMax = "64M";
    };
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
    environment = {
      GOMEMLIMIT = "48MiB";
      GOGC = "50";
      GOMAXPROCS = "4";
    };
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
