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
  && u.environment.WHOMBAT_HOUSE_LISTEN_PORTS == "21000-21049";
assert sc.LoadCredential == [ "house.key:/persist/secrets/house.key" ];
assert
  svc.whombat-house-key.unitConfig.ConditionPathExists
  == u.unitConfig.ConditionPathExists ++ [ "!/persist/secrets/house.key" ];
# Memory: its reservation in the critical slice's sum, its own ceiling.
assert
  sc.Slice == "whombat-critical.slice"
  && dev.whombat.slices.critical.units.whombat-house == 128
  && sc.MemoryHigh == "768M"
  && sc.MemoryMax == "1G";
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
assert dev.systemd.paths.whombat-house-marker.pathConfig.PathChanged == "/var/lib/whombat/house-native";
# The network: its uid's chain first, its rules in order, the input side from the home network.
assert ordered [
  "meta skuid 974 jump house_out"
  "oifname \"lo\" accept"
];
assert orderedIn (chainBody "house_out") [
  "ct state established,related accept"
  "oifname \"lo\" ip daddr { 127.0.0.53, 127.0.0.54 } meta l4proto { tcp, udp } th dport 53 accept"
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
# Exactly the list the house package is checked against.
assert
  at "udp dport { ${
    lib.concatMapStringsSep ", " toString (lib.sort lib.lessThan (import ../packages/house/ports.nix))
  } } ct state new jump house_from_home" > 0;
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
pkgs.runCommand "house-config-check" { nativeBuildInputs = [ pkgs.jq ]; } ''
  # The backup takes its export as a source and hands a restore back to its user.
  jq -e '.house == {uid: 974, gid: 974}' "${configOf dev}"
  jq -e '.runtime.units | index("whombat-house-check.service")' ${dev.environment.etc."whombat/manager.json".source}
  # The readiness check and the restore's apply step.
  bash -n ${svc.whombat-house-check.serviceConfig.ExecStart}
  grep -qF 'restore-staged.db' ${sc.ExecStartPre}
  grep -qF 'mv -f -- restore-staged.db house.db' ${sc.ExecStartPre}
  # The house service's own package: the bundle, its ESM marker and the entry point.
  test -f ${dev.whombat.runtime.package.passthru.house}/main.js
  test -x ${dev.whombat.runtime.package.passthru.house}/bin/whombat-house
  grep -qx '{"type":"module"}' ${dev.whombat.runtime.package.passthru.house}/package.json
  # Every UDP port its integrations listen on is open on this box.
  jq -e --argjson open '${builtins.toJSON dev.whombat.house.discoveryPorts}' '.v == 1 and (.udpListen - $open == [])' \
    ${dev.whombat.runtime.package.passthru.house}/share/whombat-house/network.json
  touch $out
''
