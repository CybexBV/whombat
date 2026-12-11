# The host policy every Whombat product's box keeps: its Nix store only takes prebuilt closures, and nobody logs in.
#
# Whombat (appliance/nix/modules/base.nix) and Whombat Home import this file unchanged, so it reads nothing of either
# product. Each product keeps its own: which Nix signing keys it trusts, its journal limits, its clock, its console
# text and its assertions.
{ config, lib, ... }:
{
  options.appliancePlatform.host.enable = lib.mkEnableOption "the appliance host policy: an offline Nix store and no logins";

  config = lib.mkIf config.appliancePlatform.host.enable {
    # The box never builds, fetches or evaluates Nix. Updates arrive as verified, prebuilt closures that root imports.
    nix = {
      channel.enable = false;
      nixPath = lib.mkForce [ ];
      registry = lib.mkForce { };
      # The product's updater owns retention: it removes old generations and collects the store after an update.
      gc.automatic = false;
      optimise.automatic = false;
      settings = {
        # Nothing is built on the box and nothing is downloaded into its store.
        max-jobs = 0;
        substituters = lib.mkForce [ ];
        trusted-substituters = lib.mkForce [ ];
        # Only root (the updater) talks to the store; the product's services never do.
        allowed-users = lib.mkForce [ "root" ];
        trusted-users = lib.mkForce [ "root" ];
        experimental-features = lib.mkForce [ ];
        allow-import-from-derivation = false;
        # Builds stay impossible even if max-jobs were raised on a command line.
        builders = lib.mkForce "";
      };
    };

    # Nobody logs in: no SSH, no passwords, not even root's on the console, no sudo, and the accounts are fixed when the
    # image is built. Recovery is the product's own signed recovery environment.
    services.openssh.enable = lib.mkForce false;
    users.mutableUsers = false;
    users.allowNoPasswordLogin = true;
    users.users.root = {
      hashedPassword = lib.mkDefault "!";
      openssh.authorizedKeys.keys = lib.mkForce [ ];
    };
    security.sudo.enable = false;
    security.sudo-rs.enable = false;

    # A core dump can hold decrypted data: never write one.
    systemd.coredump.enable = false;
  };
}
