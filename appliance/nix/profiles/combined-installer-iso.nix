# The combined installer's ISO (docs/runbooks/install-combined.md): boots into memory with the combined host and the
# products' installer ISOs on it, and whombat-combined-install (combined-installer-base.nix) on its console.
{
  config,
  lib,
  modulesPath,
  ...
}:
let
  cfg = config.whombat.combinedInstaller;
in
{
  imports = [
    (modulesPath + "/installer/cd-dvd/installation-cd-minimal.nix")
    ./combined-installer-base.nix
  ];

  isoImage.edition = lib.mkForce "whombat-combined-installer";
  isoImage.volumeID = lib.mkForce cfg.mediumLabel;
  image.baseName = lib.mkOverride 60 "whombat-combined-installer";
  system.nixos.distroName = lib.mkForce "Whombat combined";
  system.nixos.label = lib.mkForce "Installer";
  isoImage.appendToMenuLabel = lib.mkForce "";
  boot.loader.grub.memtest86.enable = lib.mkForce false;
  boot.supportedFilesystems.zfs = lib.mkForce false;
  services.openssh.enable = lib.mkForce false;
  networking.networkmanager.enable = lib.mkForce false;
  networking.wireless.enable = lib.mkForce false;
  # What to type, on the console the installer opens on.
  services.getty.helpLine = lib.mkForce ''

    Whombat and Whombat Home on one machine. Check this machine first:
      sudo whombat-combined-install --check
    then install (everything on the disk is erased):
      sudo whombat-combined-install --disk /dev/<disk> --yes-erase-disk${
        lib.optionalString (cfg.homeIso == null) " --home-iso auto"
      }
    ${lib.optionalString (
      cfg.homeIso == null
    ) "(--home-iso auto takes Whombat Home's installer from a second USB stick.)"}
  '';
}
