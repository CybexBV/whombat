# The house service (Whombat House: docs/house/plan.md "The house service"; its appliance decisions in
# docs/decisions/house-appliance.md): the program of Whombat House's native integrations and, later, the house
# automations that keep running while the server, Dusty or the internet are down.
#
# - The program: house/bin/whombat-house of the runtime profile (the runtime bundle links pkgs.whombat-house as
#   `house/`). It is outside whombat-runtime.target: a server update doesn't restart it. The update helper restarts it
#   when the profile's `house/` changed (an update, a rollback) and after a restore.
# - When it runs: only where its program exists, the house has a native source (the marker the server asks the manager
#   to write) and no restore quarantine stands. A path unit starts it when the marker appears and stops it when the
#   marker goes.
# - Its account (uid/gid 974), its store on /persist/house and its export for the box's checkpoints on
#   /persist/house-backup (each a subvolume of its own), its socket /run/whombat-house/api.sock (0660 in its group,
#   which only the server's user joins), its sealing key /persist/secrets/house.key (made at its first start, given to
#   it as the credential `house.key`). A restore stages the checkpoint's store, which the unit puts in place as it
#   starts.
# - Devices: USB serial sticks only (ttyUSB, ttyACM; Zigbee and Z-Wave), through the dialout group of the unit.
# - Memory: in whombat-critical.slice, with a reservation of its own in the slice's sum on every box (MemoryMin 128M),
#   MemoryHigh 768M, MemoryMax 1G.
# - The network: a chain of its own in the egress table for its uid that ends by dropping the rest (the home network,
#   the resolver, public 443), and on the input side its discovery ports (nix/packages/house/ports.nix, checked against
#   the integrations when the package is built) and its listener block, from the home network only.
# - Updates: once the marker exists, whombat-house-check (in the manager's healthy units) passes only when the house
#   service is active, which for its Type=notify unit means it said it is ready.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.whombat.house;
  inherit (lib) mkOption types;
  p = config.whombat.persistDir;
  ids = config.whombat.ids;
  profile = config.whombat.runtime.profile;
  backupOn = config.whombat.backup.enable;
  systemctl = "${config.systemd.package}/bin/systemctl";

  stateDir = "${p}/house";
  backupDir = "${p}/house-backup";
  runDir = "/run/whombat-house";
  socket = "${runDir}/api.sock";
  keyFile = "${p}/secrets/house.key";
  markerDir = "/var/lib/whombat";
  marker = "${markerDir}/house-native";
  quarantine = "${p}/backup/quarantine.json";
  program = "${profile}/house/bin/whombat-house";

  listen = cfg.listenPorts;
  listenRange = "${toString listen.from}-${toString listen.to}";
  discovery = lib.concatMapStringsSep ", " toString (
    lib.sort lib.lessThan (lib.unique cfg.discoveryPorts)
  );
  lanInterfaces = config.whombat.network.lanInterfaces;
  # The home network's sources: RFC 1918 and link-local; ULA and IPv6 link-local. Not CGNAT (100.64.0.0/10): on a
  # Whombat that is Tailscale's, never the home network.
  home4 = "10.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16";
  home6 = "fc00::/7, fe80::/10";
  # What it may reach on the home network's interfaces: those, multicast and the broadcast address.
  homeOut4 = "${home4}, 224.0.0.0/4, 255.255.255.255";
  homeOut6 = "${home6}, ff00::/8";

  # Whether a unit restart is due: the marker and the program, and no quarantine standing.
  conditions = [
    "${p}/identity/device.json"
    program
    marker
  ]
  ++ lib.optional backupOn "!${quarantine}";

  # The update's health check for the house service: passes at once when the house has no native source,
  # while the restore quarantine stands (the service mustn't run then) or on a box without it; otherwise only once the
  # unit is active, which for Type=notify means the program said READY=1. A unit that is restarting is waited for.
  checkScript = pkgs.writeShellScript "whombat-house-check" ''
    set -u
    if [ ! -e ${marker} ]; then
      echo "the house has no native source: the house service doesn't run"
      exit 0
    fi
    ${lib.optionalString backupOn ''
      if [ -e ${quarantine} ]; then
        echo "a restore's quarantine stands: the house service waits for it to end"
        exit 0
      fi
    ''}
    if [ ! -x ${program} ]; then
      echo "the house has native sources, but the runtime has no house service (${program})" >&2
      exit 1
    fi
    deadline=$(( $(date +%s) + ${toString cfg.readyTimeoutSec} ))
    while :; do
      state=$(${systemctl} show --property=ActiveState --value -- whombat-house.service)
      if [ "$state" = active ]; then
        echo "the house service is ready"
        exit 0
      fi
      if [ "$(date +%s)" -ge "$deadline" ]; then
        echo "the house service isn't ready after ${toString cfg.readyTimeoutSec} s (it is $state)" >&2
        exit 1
      fi
      sleep 2
    done
  '';

  # A restore hands the checkpoint's store back as restore-staged.db (backup/internal/house); it takes the store's place
  # before the program opens it. The unit starts only once the restore's quarantine ended, and an undone restore
  # removes the file, so only a restore the person kept gets here. The old store's journal goes first: SQLite would
  # apply it to the restored database.
  applyRestore = pkgs.writeShellScript "whombat-house-apply-restore" ''
    set -eu
    cd ${stateDir}
    [ -e restore-staged.db ] || exit 0
    ${pkgs.coreutils}/bin/rm -f -- house.db-wal house.db-shm house.db-journal
    ${pkgs.coreutils}/bin/mv -f -- restore-staged.db house.db
    ${pkgs.coreutils}/bin/sync -f -- house.db
    echo "the house's store from the backup is in place"
  '';

  # The marker came or went: start the house service (its conditions decide whether it runs) or stop it.
  markerScript = pkgs.writeShellScript "whombat-house-marker" ''
    set -u
    if [ -e ${marker} ]; then
      exec ${systemctl} start --no-block -- whombat-house.service
    fi
    exec ${systemctl} stop --no-block -- whombat-house.service
  '';
in
{
  options.whombat.house = {
    enable = mkOption {
      type = types.bool;
      default = true;
      description = ''
        The house service's unit, account, storage, network and checks (Whombat House). On every box: it runs
        only once the house has a native source, and its memory reservation is counted everywhere.
      '';
    };
    listenPorts = {
      from = mkOption {
        type = types.port;
        default = 21000;
        description = ''
          The first port of the house service's fixed listener block (WHOMBAT_HOUSE_LISTEN_PORTS): callbacks and event
          pushes from devices on the home network (TCP and UDP). The block's first port is the one SSDP searches leave
          from; the integrations get the others. Outside the agent's containers' ports and below Linux's ephemeral
          ports.
        '';
      };
      to = mkOption {
        type = types.port;
        default = 21049;
        description = "The last port of the house service's listener block.";
      };
    };
    discoveryPorts = mkOption {
      type = types.listOf types.port;
      # The house package's build checks every compiled integration's ports against this list.
      default = import ../packages/house/ports.nix;
      description = ''
        UDP ports the integrations compiled into the house service listen on for discovery and device pushes (their
        `udpListen`, and 5353 for mDNS): open inbound on the home network's interfaces from its addresses only. SSDP
        searches leave from the listener block's first port.
      '';
    };
    readyTimeoutSec = mkOption {
      type = types.ints.positive;
      default = 180;
      description = "How long the update's health check waits for the house service to say it is ready.";
    };
    socket = mkOption {
      type = types.str;
      default = socket;
      readOnly = true;
      description = "The house service's API socket (WHOMBAT_HOUSE_SOCKET of it and of the server): 0660, group whombat-house.";
    };
    stateDir = mkOption {
      type = types.str;
      default = stateDir;
      readOnly = true;
      description = "Its store (WHOMBAT_HOUSE_STATE), a /persist subvolume of its own, 0700.";
    };
    backupDir = mkOption {
      type = types.str;
      default = backupDir;
      readOnly = true;
      description = ''
        Where it writes its export for the box's checkpoints (WHOMBAT_HOUSE_BACKUP): a /persist subvolume of its own,
        the backup's `house` source.
      '';
    };
    marker = mkOption {
      type = types.str;
      default = marker;
      readOnly = true;
      description = "The marker the manager writes while the house has a native source; the unit starts only with it.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions =
      let
        pp = config.whombat.containers.publishPorts;
        clash = port: port >= listen.from && port <= listen.to;
      in
      [
        {
          # No CAP_NET_BIND_SERVICE; below 32768, where Linux takes its ephemeral ports.
          assertion = listen.from >= 1024 && listen.from <= listen.to && listen.to < 32768;
          message = "whombat.house.listenPorts: from ≤ to, within 1024–32767";
        }
        {
          assertion = !config.whombat.containers.enable || listen.to < pp.from || listen.from > pp.to;
          message = "whombat.house.listenPorts must stay outside whombat.containers.publishPorts";
        }
        {
          assertion =
            !(lib.any clash (
              [
                config.whombat.network.directPort
                config.whombat.sandbox.serverPort
              ]
              ++ lib.optional config.whombat.hosts.enable config.whombat.hosts.agentPort
              ++ cfg.discoveryPorts
            ));
          message = "whombat.house.listenPorts overlaps another port of the box";
        }
      ];

    # ---- The account (fixed ids: /persist is owned by them) -------------------------------------------------------
    users.users.whombat-house = {
      isSystemUser = true;
      uid = ids.whombat-house;
      group = "whombat-house";
      home = "/var/empty";
      createHome = false;
      shell = "/run/current-system/sw/bin/nologin";
    };
    users.groups.whombat-house.gid = ids.whombat-house;
    # The server, and only the server, reaches the socket through the group.
    users.users.whombat.extraGroups = [ "whombat-house" ];

    # ---- Storage: its store and its export, each a subvolume of its own in Whombat's qgroup -------------------------
    # The export is a subvolume of its own so the backup's snapshot driver takes it like the other sources; in root's
    # /persist the house user can't remove or replace either directory.
    whombat.storage.extraSubvolumes = [
      "house"
      "house-backup"
    ];
    systemd.tmpfiles.settings."20-whombat-house" = {
      ${stateDir}.d = {
        mode = "0700";
        user = "whombat-house";
        group = "whombat-house";
      };
      ${backupDir}.d = {
        mode = "0700";
        user = "whombat-house";
        group = "whombat-house";
      };
      # Made at boot, not by the unit: the other units' InaccessiblePaths= hide it only when it exists as they start.
      ${runDir}.d = {
        mode = "0750";
        user = "whombat-house";
        group = "whombat-house";
      };
      # The manager writes the marker here (house-native, 0644).
      ${markerDir}.d = {
        mode = "0755";
        user = "whombat-manager";
        group = "whombat-manager";
      };
    };

    # ---- Memory: in the critical slice's sum on every box -------------------------------------------------
    whombat.slices.critical.units.whombat-house = lib.mkDefault 128;

    # ---- Its sealing key, made once, before its first start --------------------------------------------------------
    # 32 random bytes, root's 0600, in /persist/secrets (in every checkpoint with the master key). Only when the house
    # service is about to run: a box without native devices never gets one.
    systemd.services.whombat-house-key = {
      description = "Make the house service's sealing key";
      before = [ "whombat-house.service" ];
      after = [ "whombat-persist.target" ];
      requires = [ "whombat-persist.target" ];
      unitConfig.ConditionPathExists = conditions ++ [ "!${keyFile}" ];
      path = [ pkgs.coreutils ];
      serviceConfig = {
        Type = "oneshot";
        UMask = "0077";
      };
      script = ''
        set -eu
        head -c 32 /dev/urandom > ${keyFile}.tmp
        sync ${keyFile}.tmp
        mv ${keyFile}.tmp ${keyFile}
      '';
    };

    # ---- The service --------------------------------------------------------------------------------------------------
    systemd.services.whombat-house = {
      description = "Whombat house service (Whombat House's native integrations)";
      # Not the runtime target: a server update doesn't restart it.
      wantedBy = [ "multi-user.target" ];
      # stty sets a USB stick's speed and raw mode before the program reads and writes it.
      path = [ pkgs.coreutils ];
      requires = [
        "whombat-persist.target"
        "nftables.service"
        "whombat-house-key.service"
      ];
      wants = [ "network-online.target" ];
      after = [
        "whombat-persist.target"
        "whombat-persist-layout.service"
        "nftables.service"
        "network-online.target"
        "whombat-house-key.service"
        "whombat-runtime-profile-init.service"
      ];
      unitConfig = {
        ConditionPathExists = conditions;
        RequiresMountsFor = [ p ];
        StartLimitIntervalSec = 0;
      };
      environment = {
        NODE_ENV = "production";
        WHOMBAT_HOUSE_STATE = stateDir;
        WHOMBAT_HOUSE_SOCKET = socket;
        WHOMBAT_HOUSE_BACKUP = backupDir;
        WHOMBAT_HOUSE_LISTEN_PORTS = listenRange;
      };
      serviceConfig = {
        Type = "notify";
        # The program says READY=1 through a child (systemd-notify): Node has no datagram Unix sockets of its own.
        NotifyAccess = "all";
        ExecStartPre = applyRestore;
        ExecStart = program;
        User = "whombat-house";
        Group = "whombat-house";
        Slice = "whombat-critical.slice";
        # As Whombat's other core services when memory runs out (the lights mustn't go first); its own ceiling keeps a
        # runaway integration from taking more.
        OOMScoreAdjust = -900;
        MemoryHigh = "768M";
        MemoryMax = "1G";
        Restart = "always";
        RestartSec = "2s";
        RestartSteps = 6;
        RestartMaxDelaySec = "60s";
        # Its store's migrations run before it says it is ready.
        TimeoutStartSec = "3min";
        TimeoutStopSec = "20s";
        KillMode = "mixed";
        LoadCredential = [ "house.key:${keyFile}" ];
        # Of /persist only its own two directories (its store and its export); its socket's directory in /run.
        TemporaryFileSystem = [ "${p}:ro" ];
        BindPaths = [
          stateDir
          backupDir
        ];
        ReadWritePaths = [
          stateDir
          backupDir
          runDir
        ];
        # None of Whombat's other sockets or credentials, and no shared memory (the host's /dev is visible for its sticks).
        InaccessiblePaths = [
          "-/run/postgresql"
          "-/run/whombat"
          "-/run/whombat-manager"
          "-/run/whombat-backup"
          "-/run/whombat-update-helper"
          "-/run/whombat-vault"
          "-/run/whombat-clients"
          "-/run/whombat-agent-net"
          "-/run/whombat-containers"
          "-/run/whombat-hosts"
          "-/run/whombat-runner"
          "-/var/lib"
          "-/boot"
          "-/dev/shm"
        ];
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        # USB serial sticks (Zigbee, Z-Wave), and only those: the device policy lets in nothing but ttyUSB and ttyACM
        # nodes and the standard pseudo devices, so a built-in serial port stays out. The nodes are root:dialout 0660
        # (udev), and only this unit has the group. The host's /dev, so a stick plugged in later shows up, with its
        # /dev/serial/by-id name.
        PrivateDevices = false;
        DevicePolicy = "closed";
        DeviceAllow = [
          "char-ttyUSB rw"
          "char-ttyACM rw"
        ];
        SupplementaryGroups = [ "dialout" ];
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        ProtectClock = true;
        ProtectHostname = true;
        ProtectProc = "invisible";
        ProcSubset = "pid";
        LockPersonality = true;
        # Node's JIT needs writable and executable memory.
        MemoryDenyWriteExecute = false;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        RestrictNamespaces = true;
        RemoveIPC = true;
        SystemCallArchitectures = "native";
        SystemCallFilter = [
          "@system-service"
          "~@privileged @resources"
        ];
        CapabilityBoundingSet = "";
        AmbientCapabilities = "";
        # Its socket and the home network; netlink to see the network change (its addresses, a cable or Wi-Fi).
        RestrictAddressFamilies = [
          "AF_UNIX"
          "AF_INET"
          "AF_INET6"
          "AF_NETLINK"
        ];
        # Nothing on this host but the resolver stub (its egress chain refuses the rest too, by any address).
        IPAddressDeny = [ "localhost" ];
        IPAddressAllow = [
          "127.0.0.53"
          "127.0.0.54"
        ];
        # The socket is the program's to make 0660; everything else it writes stays its own.
        UMask = "0077";
        LimitNOFILE = 16384;
        LimitCORE = 0;
      };
    };

    # ---- The marker: the server asks the manager to write it while the house has a native source -------------------
    systemd.paths.whombat-house-marker = {
      description = "Start or stop the house service as the house gets or loses its native sources";
      wantedBy = [ "paths.target" ];
      pathConfig = {
        PathChanged = marker;
        Unit = "whombat-house-marker.service";
      };
    };
    systemd.services.whombat-house-marker = {
      description = "Start or stop the house service for its marker";
      serviceConfig = {
        Type = "oneshot";
        ExecStart = markerScript;
      };
    };
    # The manager's way to the marker (its only writable place outside its own state).
    systemd.services.whombat-manager.serviceConfig.ReadWritePaths = [ markerDir ];
    systemd.services.whombat-manager-recovery.serviceConfig.ReadWritePaths = [ markerDir ];

    # ---- Readiness in updates ------------------------------------------------------------------------------
    # At every start of the runtime (an update's activation, a rollback, a boot) and counted by the manager with the
    # server and the runner (manager.nix `runtime.units`): a release whose house service doesn't come up never turns
    # healthy, and the manager goes back to the one before, whose `house/` the runtime profile still holds.
    systemd.services.whombat-house-check = {
      description = "Check that the house service is ready";
      wantedBy = [ "whombat-runtime.target" ];
      partOf = [ "whombat-runtime.target" ];
      # Without the target's implicit After=, `systemctl restart whombat-runtime.target` doesn't wait for the check;
      # the manager's health checks do. After the house service: a restart of it the helper queued first is waited for.
      unitConfig.DefaultDependencies = false;
      after = [
        "basic.target"
        "whombat-runtime-profile-init.service"
        "whombat-house.service"
      ];
      requires = [ "basic.target" ];
      conflicts = [ "shutdown.target" ];
      before = [ "shutdown.target" ];
      path = [ pkgs.coreutils ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStart = checkScript;
        TimeoutStartSec = "${toString (cfg.readyTimeoutSec + 60)}s";
        DynamicUser = true;
        PrivateTmp = true;
        PrivateNetwork = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        ProtectClock = true;
        ProtectHostname = true;
        NoNewPrivileges = true;
        LockPersonality = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        RestrictNamespaces = true;
        CapabilityBoundingSet = "";
        RestrictAddressFamilies = [ "AF_UNIX" ];
        SystemCallArchitectures = "native";
        UMask = "0077";
        Slice = "whombat-tasks.slice";
        MemoryMax = "64M";
      };
    };

    # ---- The Whombat server: the socket -------------------------------------------------------------------
    systemd.services.whombat-server = {
      environment.WHOMBAT_HOUSE_SOCKET = socket;
      serviceConfig.SupplementaryGroups = [ "whombat-house" ];
    };

    # ---- Hidden from everything else that could reach it ---------------------------------------------------
    # The agent's commands, the containers, the hosts service, the backup and the sandbox (the runner) never see the
    # store or the socket. (The backup reads only the export: backup.nix.)
    systemd.services.whombat-runner.serviceConfig.InaccessiblePaths = [
      "-${stateDir}"
      "-${backupDir}"
      "-${runDir}"
    ];

    # ---- The network ------------------------------------------------------------------------------------------
    # Inbound: its discovery ports and its listener block, on the home network's interfaces from its addresses only.
    networking.firewall.extraInputRules = lib.concatMapStrings (i: ''
      iifname "${i}" ip saddr { ${home4} } udp dport { ${discovery} } accept comment "house service: discovery"
      iifname "${i}" ip6 saddr { ${home6} } udp dport { ${discovery} } accept comment "house service: discovery"
      iifname "${i}" ip saddr { ${home4} } meta l4proto { tcp, udp } th dport ${listenRange} accept comment "house service: listeners"
      iifname "${i}" ip6 saddr { ${home6} } meta l4proto { tcp, udp } th dport ${listenRange} accept comment "house service: listeners"
    '') lanInterfaces;
    networking.nftables.tables.whombat-egress.content = lib.mkAfter ''
      # ---- The house service (Whombat House) ---------------------------------------------------------------------
      # The home network's addresses the house service takes new packets from.
      set house_home4 { type ipv4_addr; flags interval; elements = { ${home4} } }
      set house_home6 { type ipv6_addr; flags interval; elements = { ${home6} } }
      # Its ports take new packets from the home network only, before the NixOS firewall and whatever another rule
      # opens: never from this host (the agent's commands and the containers reach this host's addresses on lo), never
      # from another interface (Tailscale, the containers' bridge), never from an address outside the home network's.
      chain house_input {
        type filter hook input priority filter - 1; policy accept;
        udp dport { ${discovery} } ct state new jump house_from_home
        meta l4proto { tcp, udp } th dport ${listenRange} ct state new jump house_from_home
      }
      chain house_from_home {
        iifname "lo" counter reject with icmpx admin-prohibited comment "house: not from this host"
        ${lib.concatMapStringsSep "\n        " (i: ''iifname "${i}" jump house_from_lan'') lanInterfaces}
        counter drop comment "house: the home network's interfaces only"
      }
      chain house_from_lan {
        ip saddr @house_home4 return
        ip6 saddr @house_home6 return
        counter drop comment "house: the home network's addresses only"
      }

      # Everything its uid sends, this host's loopback included (network.nix `uidChains`): the home network, the
      # resolver stub and public addresses on 443, and nothing else.
      chain house_out {
        ct state established,related accept
        oifname "lo" ip daddr { 127.0.0.53, 127.0.0.54 } meta l4proto { tcp, udp } th dport 53 accept comment "house: the resolver stub"
        oifname "lo" counter reject with icmpx admin-prohibited comment "house: nothing else on this host"
        ip daddr { 169.254.169.254, 100.100.100.200 } counter reject with icmpx admin-prohibited comment "house: never a cloud metadata address"
        ip6 daddr fd00:ec2::254 counter reject with icmpx admin-prohibited comment "house: never a cloud metadata address"
        ${lib.concatMapStringsSep "\n        " (i: ''oifname "${i}" jump house_lan'') lanInterfaces}
        tcp dport 443 jump house_public
        counter drop comment "house: fail closed"
      }
      # The home network: its private and link-local addresses, multicast and broadcast, on its own interfaces.
      chain house_lan {
        ip daddr { ${homeOut4} } accept comment "house: the home network"
        ip6 daddr { ${homeOut6} } accept comment "house: the home network"
      }
      # 443 to public addresses only (a non-public address returns, and the chain above drops it).
      chain house_public {
        ip daddr @nonpublic4 return
        ip6 daddr != 2000::/3 return
        ip6 daddr @nonpublic6 return
        accept comment "house: a public address on 443"
      }
    '';
    whombat.network.uidChains = [
      {
        uid = ids.whombat-house;
        chain = "house_out";
      }
    ];
  };
}
