# The Whombat appliance host (NixOS). Every module is on by default once imported; profiles
# (nix/profiles/*) choose the boot/storage flavour. Decisions: docs/decisions/nixos.md (NX-nn).
# The platform's modules (../platform, shared with Whombat Home) sit next to the modules that turn them on: a list
# option such as boot.kernelParams then keeps its order.
{
  imports = [
    ./options.nix
    ./environment.nix
    ../platform/host.nix
    ./base.nix
    ./kernel.nix
    ./users.nix
    ./persist.nix
    ./storage.nix
    ./postgres.nix
    ./slices.nix
    ./runtime.nix
    ./manager.nix
    ../platform/boot.nix
    ./boot.nix
    ./network.nix
    ./dns.nix
    ./wifi.nix
    ./sandbox.nix
    ./provisioning.nix
    ./backup.nix
    ./providers.nix
    ./hermes.nix
    ./console.nix
    ./kiosk.nix
    ./power.nix
    ./image-info.nix
    ./notices.nix
    ./vault-wall.nix
    ./agent.nix
    ./containers.nix
    ./hosts.nix
    ./voice.nix
    ./presence.nix
    ./bluetooth.nix
    ./support.nix
    ./tailscale.nix
    ./link-gateway.nix
    ./link-gateway-network.nix
  ];
}
