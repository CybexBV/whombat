# The Vault's home networks (VT-59, NX-40): the server gets the list file and its directory (the runner
# neither), the wall is a dynamic user with CAP_NET_ADMIN only in the host's network namespace, the egress
# table opens the sets to the server's uid only, and the binary refuses a never-listable network.
{
  self,
  lib,
  pkgs,
}:
let
  c = self.nixosConfigurations.appliance-x86_64.config;
  sc = c.systemd.services.whombat-vault-wall.serviceConfig;
  server = c.systemd.services.whombat-server.serviceConfig;
  runner = c.systemd.services.whombat-runner.serviceConfig;
  dir = c.systemd.tmpfiles.settings."20-whombat-vault"."/run/whombat-vault".d;
  egress = c.networking.nftables.tables.whombat-egress.content;
  uid = toString c.whombat.ids.whombat;
  vaultLines = lib.filter (lib.hasInfix "@vault") (lib.splitString "\n" egress);
  sshJumps = map lib.trim (lib.filter (lib.hasInfix "jump vault_ssh") (lib.splitString "\n" egress));
  sshWith =
    ports:
    (self.nixosConfigurations.appliance-x86_64.extendModules {
      modules = [ { whombat.vault.sshPorts = ports; } ];
    }).config;
  sshOk = ports: lib.all (a: a.assertion) (sshWith ports).assertions;
in
assert c.whombat.vaultWall.file == "/run/whombat-vault/networks.json";
assert lib.elem "WHOMBAT_VAULT_NETWORKS_FILE=/run/whombat-vault/networks.json" server.Environment;
assert lib.elem "/run/whombat-vault" server.ReadWritePaths;
assert !(lib.any (lib.hasPrefix "WHOMBAT_VAULT") runner.Environment);
assert !(lib.elem "/run/whombat-vault" runner.ReadWritePaths);
assert dir.mode == "0755" && dir.user == "whombat" && dir.group == "whombat";
assert
  sc.DynamicUser
  && sc.CapabilityBoundingSet == [ "CAP_NET_ADMIN" ]
  && sc.AmbientCapabilities == [ "CAP_NET_ADMIN" ]
  && !(sc ? PrivateNetwork)
  && !(sc ? PrivateUsers)
  && !(sc ? User);
# Two `return`s, the server's two rules and the agent's two (its commands' proxy and its containers, NX-460:
# `agent_wall`, which only their uids reach).
assert lib.length vaultLines == 6;
assert lib.all (
  l: lib.hasInfix "meta skuid ${uid} " l || lib.hasInfix " return" l || lib.hasInfix "(agent)" l
) vaultLines;
assert lib.length (lib.filter (lib.hasInfix "(agent)") vaultLines) == 2;
# SSH from the Vault (VT-S14, IN-150, NX-128): one list, default [22], in the server's environment and in the
# one jump to `vault_ssh` (the server's uid only; the chain returns every non-public address); 1 to 16
# distinct ports, exported sorted.
assert c.whombat.vault.sshPorts == [ 22 ];
assert lib.elem "WHOMBAT_VAULT_SSH_PORTS=22" server.Environment;
assert sshJumps == [ "meta skuid ${uid} tcp dport { 22 } jump vault_ssh" ];
# Mail (Whombat CM-23, NX-156): the server's uid reaches public IMAP and SMTP submission ports, never 25.
assert lib.hasInfix "meta skuid ${uid} tcp dport { 143, 465, 587, 993 } jump mail" egress;
assert
  let
    lines = map lib.trim (lib.splitString "\n" egress);
    at = lib.lists.findFirstIndex (l: l == "chain mail {") null lines;
  in
  at != null
  &&
    lib.sublist (at + 1) 4 lines == [
      "ip daddr @nonpublic4 return"
      "ip6 daddr != 2000::/3 return"
      "ip6 daddr @nonpublic6 return"
      "accept comment \"IMAP and SMTP submission to a public address (runtime server)\""
    ];
assert !(lib.hasInfix "dport { 25" egress);
assert
  lib.hasInfix "ip daddr @nonpublic4 return" egress
  && lib.hasInfix "ip6 daddr != 2000::/3 return" egress;
assert
  let
    c2 = sshWith [
      2222
      22
    ];
  in
  lib.elem "WHOMBAT_VAULT_SSH_PORTS=22,2222" c2.systemd.services.whombat-server.serviceConfig.Environment
  && lib.hasInfix "meta skuid ${uid} tcp dport { 2222, 22 } jump vault_ssh" c2.networking.nftables.tables.whombat-egress.content;
assert lib.all (p: !(sshOk p)) [
  [ ]
  [
    22
    22
  ]
  (lib.range 2201 2217)
];
assert sshOk (lib.range 2201 2216);
pkgs.runCommand "vault-wall-config-check" { } ''
  bin=${c.whombat.vaultWall.package}/bin/whombat-vault-wall
  printf '{"version":1,"networks":[{"cidr":"192.168.1.0/24","ports":[8123]}]}' > ok.json
  $bin --check ok.json | grep -qxF '  192.168.1.0/24 . 8123'
  printf '{"version":1,"networks":[{"cidr":"169.254.169.254/32","ports":[80]}]}' > bad.json
  if $bin --check bad.json 2>err; then echo "a link-local network was accepted"; exit 1; fi
  grep -q link-local err
  touch $out
''
