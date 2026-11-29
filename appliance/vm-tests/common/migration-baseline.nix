# The release the migration test updates from (update-migration; gate 5 of the upgrade gates):
# `{ url, rev, pnpmDepsHash }`, or null when there is none. `url` is a Git address, `rev` a commit of it that holds a
# Whombat tree (on `ref`, default main), `pnpmDepsHash` the hash of that commit's pnpm store, as nix/packages/runtime
# fetches it.
#
# It is migration-baseline.json beside this file: a Production release of this public repository (whombat-20261127.3,
# schema 118), whose schema meets the floors of every migration since, so the update to this tree migrates without a
# checkpoint. When a migration raises the floors above it, an ordinary commit names a newer release there. An empty
# file (`{}`) leaves the test out of the checks.
#
# WHOMBAT_MIGRATION_BASELINE names another file of the same shape instead (the maintainers' upgrade gates send theirs).
# Only an evaluation that may read its surroundings sees it (`nix … --impure`); every other reads the variable as empty
# and so the file here.
let
  named = builtins.getEnv "WHOMBAT_MIGRATION_BASELINE";
  file = if named != "" then /. + named else ./migration-baseline.json;
  baseline = builtins.fromJSON (builtins.readFile file);
in
if baseline ? rev then baseline else null
