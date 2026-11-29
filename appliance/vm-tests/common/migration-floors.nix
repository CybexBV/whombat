# The floors of the newest schema of a tree's migration chain: the oldest schemas whose binaries still read and write
# it, as schema numbers. As the server works them out (apps/server/src/db/compat.ts), they are the highest over the
# whole chain, not the last migration's alone: an expand after a contract keeps the contract's floors. A migration
# without its own floors (legacy, or not declared) is its own floor. Plain builtins, so it evaluates without nixpkgs:
#
#   nix eval --json --expr 'import ./appliance/vm-tests/common/migration-floors.nix ./.'
src:
let
  d = src + "/apps/server/src/db/migrations";
  compat = builtins.fromJSON (builtins.readFile (d + "/compat.json"));
  tags = map (e: e.tag) (builtins.fromJSON (builtins.readFile (d + "/meta/_journal.json"))).entries;
  base = compat.schemaBase or 0;
  count = builtins.length tags;
  numbers = builtins.listToAttrs (
    builtins.genList (i: {
      name = builtins.elemAt tags i;
      value = base + i + 1;
    }) count
  );
  numberOf = tag: numbers.${tag} or (throw "migration-floors: ${tag} isn't a migration of this chain");
  declares =
    e:
    builtins.elem (e.class or null) [
      "expand"
      "backfill"
      "contract"
      "incompatible"
    ]
    && e ? readers
    && e ? writers;
  floorsAt =
    i:
    let
      own = base + i + 1;
      e = compat.migrations.${builtins.elemAt tags i} or { };
    in
    if declares e then
      {
        readers = numberOf e.readers;
        writers = numberOf e.writers;
      }
    else
      {
        readers = own;
        writers = own;
      };
  all = builtins.genList floorsAt count;
  highest = side: builtins.foldl' (n: f: if f.${side} > n then f.${side} else n) 0 all;
in
{
  readers = highest "readers";
  writers = highest "writers";
}
