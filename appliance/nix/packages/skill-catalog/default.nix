# The upstream skill catalog the runner offers (Whombat hermes-skills.md): the `skills/` and `optional-skills/` folders
# of the pinned Hermes Agent release (flake input `hermes`), copied as data and nothing else. No program of Hermes is
# in it and it names no store path (`allowedReferences`), so no agent, Python or dependency comes into a runtime's
# closure with it. The runtime bundle gives its runner this folder as WHOMBAT_SKILL_CATALOG (nix/packages/runtime), so
# the catalog moves with every runtime release and goes back with it.
#
#   skills/            the bundled skills, which the runner syncs into the person's skills folder
#   optional-skills/   the official skills an owner installs from Settings
#   LICENSE            Hermes Agent's MIT licence (Copyright (c) 2025 Nous Research); a skill that came from elsewhere
#                      keeps its own licence file in its folder
#   source.json        where the catalog came from: the release and its commit
#
# A skill's scripts keep their `#!/usr/bin/env …` lines: they run as the agent's commands, with the agent's tools on
# their PATH, never from here.
{
  lib,
  stdenvNoCC,
  # The pinned Hermes Agent source (flake input `hermes`, not a flake).
  src,
}:
let
  # The release this source is: the name of the catalog, and what source.json says.
  version = "1.0.2";
  pinnedRev = "750c82d8c6ea29fe0d431cd71d4baef86692eb64";
  folders = [
    "skills"
    "optional-skills"
  ];
in
assert lib.assertMsg (src.rev == pinnedRev)
  "nix/packages/skill-catalog: the flake input `hermes` is at ${src.rev}, but this package says ${version} is ${pinnedRev}: change both";
stdenvNoCC.mkDerivation {
  pname = "hermes-agent-skills";
  inherit version;

  dontUnpack = true;
  dontConfigure = true;
  dontBuild = true;
  # Data: nothing to patch, strip or rewrite.
  dontFixup = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out
    ${lib.concatMapStringsSep "\n" (f: "cp -r ${src}/${f} $out/${f}") folders}
    chmod -R u+w $out
    find $out -name __pycache__ -prune -exec rm -rf {} +
    install -m0644 ${src}/LICENSE $out/LICENSE
    cat > $out/source.json <<'EOF'
    ${builtins.toJSON {
      name = "hermes-agent";
      inherit version;
      rev = src.rev;
      url = "https://github.com/NousResearch/hermes-agent";
      license = "MIT";
      inherit folders;
    }}
    EOF
    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    for f in ${toString folders}; do
      n=$(find $out/$f -name SKILL.md | wc -l)
      [ "$n" -gt 0 ] || { echo "the catalog's $f/ has no skill"; exit 1; }
      echo "$f/: $n skills"
    done
    # Every file stays inside the catalog: no link points out of it.
    if find $out -type l | grep -q .; then
      find $out -type l
      echo "the catalog holds links"
      exit 1
    fi
    grep -qF 'Copyright (c) 2025 Nous Research' $out/LICENSE
    runHook postInstallCheck
  '';

  # Data only: nothing of the source, of Hermes or of any program comes along.
  allowedReferences = [ ];

  passthru = {
    inherit folders;
    hermesRev = src.rev;
    hermesVersion = version;
  };

  meta = {
    description = "Hermes Agent's skills and optional skills, as data for the Whombat runner";
    homepage = "https://github.com/NousResearch/hermes-agent";
    license = lib.licenses.mit;
    platforms = lib.platforms.linux;
  };
}
