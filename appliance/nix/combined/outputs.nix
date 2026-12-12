# The flake's outputs for Whombat and Whombat Home on one machine (docs/runbooks/install-combined.md): the host (a small
# system with each product in a virtual machine of its own), its installer, and the check of both.
{
  lib,
  mkBare,
  self,
  lanzaboote,
}:
rec {
  hostFor =
    system: extra:
    mkBare system (
      [
        lanzaboote.nixosModules.lanzaboote
        ../profiles/combined-host.nix
      ]
      ++ extra
    );
  host = hostFor "x86_64-linux" [ ];

  isoFile =
    installer: "${installer.config.system.build.isoImage}/iso/${installer.config.image.fileName}";

  # The combined installer: the host, and the installer ISOs it gives each guest. Whombat's defaults to this tree's (a
  # release build passes its release's ISO); Whombat Home's comes from Whombat Home's own build, or at install time
  # (--home-iso), so this public tree depends on nothing outside it.
  #   (whombat.lib.combinedInstaller { homeIso = "<Whombat Home's installer ISO>"; }).config.system.build.isoImage
  installer =
    {
      system ? "x86_64-linux",
      host ? hostFor system [ ],
      whombatIso ? isoFile self.nixosConfigurations.installer-prod,
      homeIso ? null,
      name ? "whombat-combined-installer",
      extraModules ? [ ],
    }:
    mkBare system (
      [
        ../profiles/combined-installer-iso.nix
        {
          whombat.combinedInstaller = {
            inherit host whombatIso homeIso;
          };
          image.baseName = lib.mkForce name;
        }
      ]
      ++ extraModules
    );

  # This tree's installer, with Whombat Home's ISO given at install time.
  defaultInstaller = installer { };

  # What the host is and isn't, evaluated; checks.combined-install is the VM test.
  check =
    pkgs:
    import ../checks/combined.nix {
      inherit lib pkgs mkBare;
      host = host.config;
      installer = defaultInstaller.config;
      whombatInstaller = self.nixosConfigurations.installer-prod.config;
      factoryInstaller = self.nixosConfigurations.installer-factory.config;
    };
}
