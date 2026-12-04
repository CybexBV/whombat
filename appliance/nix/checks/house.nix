# The house service (Whombat House, docs/decisions/house-appliance.md): on every box,
# outside the runtime target, from the runtime profile's house/; its account, its two subvolumes, its key, its
# memory in the critical slice, the walls around its store and socket, its network chains, its readiness in
# the manager's health, and its export as the backup's `house` source.
{
  self,
  lib,
  pkgs,
  applianceFor,
  system,
}:
let
  dev = self.nixosConfigurations.self-installed-prod.config;
  hw = self.nixosConfigurations.appliance-x86_64.config;
  svc = dev.systemd.services;
  u = svc.whombat-house;
  sc = u.serviceConfig;
  tmp = dev.systemd.tmpfiles.settings."20-whombat-house";
  egress = dev.networking.nftables.tables.whombat-egress.content;
  inputRules = dev.networking.firewall.extraInputRules;
  at =
    s:
    let
      parts = lib.splitString s egress;
    in
    if lib.length parts == 2 then lib.stringLength (lib.head parts) else -1;
  ordered =
    l:
    lib.all (i: at (lib.elemAt l i) >= 0 && at (lib.elemAt l i) < at (lib.elemAt l (i + 1))) (
      lib.range 0 (lib.length l - 2)
    );
  # One chain's rules (between `chain <name> {` and its closing brace), and an order check within them: the
  # same rule text can be in other chains.
  chainBody =
    name:
    let
      parts = lib.splitString "chain ${name} {" egress;
    in
    if lib.length parts == 2 then lib.head (lib.splitString "\n}" (lib.elemAt parts 1)) else "";
  orderedIn =
    body: l:
    let
      atB =
        s:
        let
          parts = lib.splitString s body;
        in
        if lib.length parts == 2 then lib.stringLength (lib.head parts) else -1;
    in
    body != ""
    && lib.all (i: atB (lib.elemAt l i) >= 0 && atB (lib.elemAt l i) < atB (lib.elemAt l (i + 1))) (
      lib.range 0 (lib.length l - 2)
    );
  failed =
    extra:
    map (a: a.message) (lib.filter (a: !a.assertion) (applianceFor system extra).config.assertions);
  has = infix: extra: lib.any (lib.hasInfix infix) (failed extra);
  hidden = name: lib.all (d: lib.elem d svc.${name}.serviceConfig.InaccessiblePaths);
  program = "/nix/var/nix/profiles/whombat-runtime/house/bin/whombat-house";
  configOf =
    cfg:
    "$(printf '%s' ${lib.escapeShellArg cfg.systemd.services.whombat-backup.serviceConfig.ExecStart} | grep -o '/nix/store/[^ ]*-whombat-backup.json')";
in
assert dev.whombat.house.enable && hw.whombat.house.enable;
# The program from the runtime profile, linked into the runtime bundle; outside the runtime target.
assert
  sc.ExecStart == program
  && sc.Type == "notify"
  && sc.NotifyAccess == "all"
  && sc.WatchdogSec == "90s"
  && sc.Restart == "always"
  && sc.User == "whombat-house"
  && lib.hasInfix "whombat-house-apply-restore" (toString sc.ExecStartPre);
assert lib.isDerivation dev.whombat.runtime.package.passthru.house;
assert
  !(lib.elem "whombat-runtime.target" (u.wantedBy ++ u.partOf ++ u.requiredBy))
  && lib.elem "multi-user.target" u.wantedBy;
assert lib.all (c: lib.elem c u.unitConfig.ConditionPathExists) [
  program
  "/var/lib/whombat/house-native"
  "!/persist/backup/quarantine.json"
];
assert
  u.environment.WHOMBAT_HOUSE_STATE == "/persist/house"
  && u.environment.WHOMBAT_HOUSE_SOCKET == "/run/whombat-house/api.sock"
  && u.environment.WHOMBAT_HOUSE_BACKUP == "/persist/house-backup"
  && u.environment.WHOMBAT_HOUSE_LISTEN_PORTS == "21000-21049"
  && u.environment.WHOMBAT_HOUSE_BRIDGE_PORTS == "21100-21131";
assert sc.LoadCredential == [ "house.key:/persist/secrets/house.key" ];
assert
  svc.whombat-house-key.unitConfig.ConditionPathExists
  == u.unitConfig.ConditionPathExists ++ [ "!/persist/secrets/house.key" ];
# Memory: its reservation in the critical slice's sum, its own ceiling.
assert
  sc.Slice == "whombat-critical.slice"
  && dev.whombat.slices.critical.units.whombat-house == 128
  && sc.MemoryHigh == "768M"
  && sc.MemoryMax == "1G"
  && sc.MemorySwapMax == 0
  && sc.TasksMax == 128;
# Its account and places.
assert
  dev.users.users.whombat-house.uid == 974
  && dev.users.groups.whombat-house.gid == 974
  && lib.elem "whombat-house" dev.users.users.whombat.extraGroups
  && svc.whombat-server.environment.WHOMBAT_HOUSE_SOCKET == "/run/whombat-house/api.sock";
assert lib.all (v: lib.elem v dev.whombat.storage.extraSubvolumes) [
  "house"
  "house-backup"
];
assert
  tmp."/persist/house".d.mode == "0700"
  && tmp."/run/whombat-house".d.mode == "0750"
  && tmp."/run/whombat-house".d.group == "whombat-house";
assert
  sc.RestrictAddressFamilies == [
    "AF_UNIX"
    "AF_INET"
    "AF_INET6"
    "AF_NETLINK"
  ]
  && sc.NoNewPrivileges
  && sc.PrivateTmp
  && sc.CapabilityBoundingSet == "";
# USB serial sticks and no other device; stty on its PATH.
assert
  !sc.PrivateDevices
  && sc.DevicePolicy == "closed"
  && sc.DeviceAllow == [
    "char-ttyUSB rw"
    "char-ttyACM rw"
  ]
  && sc.SupplementaryGroups == [ "dialout" ]
  && lib.elem "-/dev/shm" sc.InaccessiblePaths
  && lib.any (x: lib.getName x == "coreutils") u.path;
# A stick plugged in after the start: its class exists only with its driver loaded.
assert lib.all (m: lib.elem m dev.boot.kernelModules) [
  "cdc_acm"
  "usbserial"
];
# Its own serial bridges on 127.0.0.1, besides the resolver stub; nothing else on this host.
assert
  lib.elem "127.0.0.1" sc.IPAddressAllow
  && sc.IPAddressDeny == [ "localhost" ]
  && !(lib.elem "127.0.0.0/8" sc.IPAddressAllow);
# An undone restore starts it again: after the schema step failed, and when an unfinished one is put back at boot.
assert
  let
    script = svc."whombat-backup-restore@".script;
    failedBranch = lib.head (
      lib.splitString "exit 1" (lib.last (lib.splitString "if [ -n \"$failed\" ]; then" script))
    );
  in
  lib.hasInfix "systemctl start --no-block whombat-house.service" failedBranch
  && lib.elem "whombat-house.service" svc.whombat-backup-restore-recover.before;
assert lib.all (n: hidden n [ "-/run/whombat-house" ]) [
  "whombat-agent-net"
  "whombat-containers"
  "whombat-hosts"
  "whombat-runner"
  "whombat-backup"
];
assert lib.all (n: hidden n [ "-/persist/house" ]) [
  "whombat-containers"
  "whombat-hosts"
  "whombat-runner"
  "whombat-backup"
];
# Readiness in updates: the manager counts the check (below), the check waits for the service.
assert
  lib.elem "whombat-runtime.target" svc.whombat-house-check.wantedBy
  && lib.elem "whombat-house.service" svc.whombat-house-check.after;
# The marker, and the end of a restore's quarantine, start it.
assert
  dev.systemd.paths.whombat-house-marker.pathConfig.PathChanged == [
    "/var/lib/whombat/house-native"
    "/persist/backup/quarantine.json"
  ];
# The network: its uid's chain first, its rules in order, the input side from the home network.
assert ordered [
  "meta skuid 974 jump house_out"
  "oifname \"lo\" accept"
];
# Its serial bridges are its own: every other uid is refused them before loopback is let through.
assert ordered [
  "meta skuid 974 jump house_out"
  "oifname \"lo\" tcp dport 21100-21131 meta skuid != 974 counter reject"
  "oifname \"lo\" accept"
];
assert orderedIn (chainBody "house_out") [
  "ct state established,related accept"
  "oifname \"lo\" ip daddr { 127.0.0.53, 127.0.0.54 } meta l4proto { tcp, udp } th dport 53 accept"
  "oifname \"lo\" ip daddr 127.0.0.1 tcp dport 21100-21131 accept"
  "oifname \"lo\" counter reject with icmpx admin-prohibited comment \"house: nothing else on this host\""
  "ip daddr { 169.254.169.254, 100.100.100.200 } counter reject"
  "ip6 daddr fd00:ec2::254 counter reject"
  "tcp dport 443 jump house_public"
  "counter drop comment \"house: fail closed\""
];
# (One `jump house_from_lan` per pattern of the home network's interfaces.)
assert
  orderedIn (chainBody "house_from_home") [
    "iifname \"lo\" counter reject"
    "counter drop comment \"house: the home network's interfaces only\""
  ]
  && lib.hasInfix "jump house_from_lan" (chainBody "house_from_home");
assert orderedIn (chainBody "house_from_lan") [
  "ip saddr @house_home4 return"
  "ip6 saddr @house_home6 return"
  "counter drop"
];
# Exactly the list the house package is checked against; no discovery rule at all while the list is empty.
assert
  let
    open = (import ../packages/house/ports.nix).udp;
  in
  if open == [ ] then
    !(lib.hasInfix "ct state new jump house_from_home" (
      lib.replaceStrings [ "th dport 21000-21049 ct state new jump house_from_home" ] [ "" ] egress
    ))
    && !(lib.hasInfix "house service: discovery" inputRules)
  else
    at "udp dport { ${lib.concatMapStringsSep ", " toString (lib.sort lib.lessThan open)} } ct state new jump house_from_home"
    > 0;
assert at "meta l4proto { tcp, udp } th dport 21000-21049 ct state new jump house_from_home" > 0;
assert lib.hasInfix "th dport 21000-21049 accept comment \"house service: listeners" inputRules;
# The listener block stays clear of the box's other ports.
assert has "outside whombat.containers.publishPorts" [
  {
    whombat.house.listenPorts = {
      from = 20050;
      to = 20150;
    };
  }
];
assert has "within 1024–32767" [
  {
    whombat.house.listenPorts = {
      from = 40000;
      to = 40049;
    };
  }
];
assert has "whombat.house.bridgePorts overlaps whombat.house.listenPorts" [
  {
    whombat.house.bridgePorts = {
      from = 21040;
      to = 21060;
    };
  }
];
# A fixed port among the ephemeral ones (made up: no integration has one today) is reserved; one that isn't fails
# the build.
assert
  (applianceFor system [
    { whombat.house.discoveryPorts = [ 5353 40000 ]; }
  ]).config.boot.kernel.sysctl."net.ipv4.ip_local_reserved_ports" == "40000";
assert has "isn't in net.ipv4.ip_local_reserved_ports" [
  {
    whombat.house.discoveryPorts = [ 40000 ];
    boot.kernel.sysctl."net.ipv4.ip_local_reserved_ports" = lib.mkForce "35000";
  }
];
pkgs.runCommand "house-config-check" { nativeBuildInputs = [ pkgs.jq ]; } ''
  # The backup takes its export as a source and hands a restore back to its user.
  jq -e '.house == {uid: 974, gid: 974}' "${configOf dev}"
  jq -e '.runtime.units | index("whombat-house-check.service")' ${dev.environment.etc."whombat/manager.json".source}
  # The readiness check and the restore's apply step.
  bash -n ${svc.whombat-house-check.serviceConfig.ExecStart}
  grep -qF 'restore-staged.db' ${sc.ExecStartPre}
  grep -qF 'mv -f -- restore-staged.db house.db' ${sc.ExecStartPre}
  # The integrations' folders come with their store, unpacked as the service's user before the store moves.
  grep -qF 'tar -x --no-same-owner -f restore-staged-data.tar -C data.restoring' ${sc.ExecStartPre}
  folders=$(grep -n -F 'mv -- data.restoring data' ${sc.ExecStartPre} | cut -d: -f1)
  store=$(grep -n -F 'mv -f -- restore-staged.db house.db' ${sc.ExecStartPre} | cut -d: -f1)
  [ -n "$folders" ] && [ -n "$store" ] && [ "$folders" -lt "$store" ]
  # The house service's own package: the bundle, its ESM marker and the entry point.
  test -f ${dev.whombat.runtime.package.passthru.house}/main.js
  test -x ${dev.whombat.runtime.package.passthru.house}/bin/whombat-house
  grep -qx '{"type":"module"}' ${dev.whombat.runtime.package.passthru.house}/package.json
  # Exactly the UDP ports its integrations listen on are open on this box.
  jq -e --argjson open '${builtins.toJSON dev.whombat.house.discoveryPorts}' \
    '.v == 1 and (.udpListen - $open == []) and ($open - .udpListen == [])' \
    ${dev.whombat.runtime.package.passthru.house}/share/whombat-house/network.json
  # What the update helper compares: the bundle's sha256 and Node's path.
  jq -e '(.bundleSha256 | test("^[0-9a-f]{64}$")) and (.node | startswith("/nix/store/"))' \
    ${dev.whombat.runtime.package.passthru.house}/share/whombat-house/house.json
  [ "$(jq -r .bundleSha256 ${dev.whombat.runtime.package.passthru.house}/share/whombat-house/house.json)" = \
    "$(sha256sum ${dev.whombat.runtime.package.passthru.house}/main.js | cut -d' ' -f1)" ]
  touch $out
''
