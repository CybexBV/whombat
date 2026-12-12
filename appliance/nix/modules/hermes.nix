# The agent's home and the activation's engine check (NX-466, NX-484, NX-546). The engine is the runtime bundle's own,
# Digger (`app/digger.mjs`), with the upstream skill catalog beside it: both arrive with a runtime release and go back
# with it, and the host names neither. What stays the host's:
#   - the person's agent home, `$WHOMBAT_HERMES_ROOT`, in the layout Hermes Agent gave it (its default profile at the
#     root, the outsiders' profile in `profiles/_feedback/`; Whombat one-person.md OP-08, OP-17): Digger keeps its own
#     files in `digger/` there and shares the memory files and skills; the sessions a box's Hermes wrote stay readable.
#     A subvolume of its own, and the backup's source `hermes` (BK-36);
#   - the unit that runs the runtime profile's own `bin/whombat-hermes-check` at every start of the runtime. The name
#     stays: a go-back to a bundle from before Digger alone runs that bundle's Hermes check through the same unit.
# Nothing here configures the engine; the runner does.
{
  config,
  lib,
  ...
}:
let
  cfg = config.whombat.hermes;
  p = config.whombat.persistDir;
  inherit (lib) mkOption types;
in
{
  options.whombat.hermes = {
    enable = mkOption {
      type = types.bool;
      default = !(config.whombat.runtime.package.passthru.whombatStandIn or false);
      defaultText = lib.literalExpression "the factory runtime is the real one (not the stand-in)";
      description = ''
        Give the runner the agent's home (WHOMBAT_HERMES_ROOT) and check the runtime's engine at every start of the
        runtime (NX-484). On with the real runtime; images and VM tests with the stand-in, which runs no turns, leave it
        out.
      '';
    };
    root = mkOption {
      type = types.str;
      default = "${p}/whombat/hermes";
      readOnly = true;
      description = ''
        WHOMBAT_HERMES_ROOT: the person's agent home (memory, sessions, skills/, Digger's digger/) with the outsiders'
        profile (profiles/_feedback/), 0700 whombat-runner, kept across activations and updates; the backup's source
        `hermes` (BK-36, NX-466).
      '';
    };
  };

  imports = [
    (lib.mkRemovedOptionModule [ "whombat" "hermes" "package" ] ''
      The image carries no Hermes Agent (NX-546): the runtime bundle's engine is Digger, and its skill catalog is the
      runtime's `passthru.skillCatalog`.'')
  ];

  config = lib.mkIf cfg.enable {
    # A subvolume of its own in Whombat's qgroup (NX-12): memory, sessions and skills grow inside the space limit that
    # keeps PostgreSQL writable, and the backup snapshots it with home and credentials inside the quiesce (BK-36).
    whombat.storage.extraSubvolumes = [ "whombat/hermes" ];
    systemd.tmpfiles.settings."20-whombat-hermes".${cfg.root}.d = {
      mode = "0700";
      user = "whombat-runner";
      group = "whombat-runner";
    };

    systemd.services.whombat-runner = {
      # Nothing of the engine: bin/whombat-runner names its own bundle's skill catalog (NX-546).
      environment.WHOMBAT_HERMES_ROOT = cfg.root;
      # ProtectSystem=strict: the runner writes the profiles and their config.yaml (sandbox.nix has the rest).
      serviceConfig.ReadWritePaths = [ cfg.root ];
    };

    # The activation's engine check (Whombat HU-05; NX-484, NX-546): at every start of the runtime (an update's
    # activation, a rollback, a boot) the runtime profile's own bin/whombat-hermes-check checks the bundled engine in a
    # throwaway profile: Digger's skills, writable temporary storage and its socket's handshake; a bundle from before
    # Digger alone checks its Hermes the same way. The manager counts this unit with the server and the runner
    # (manager.nix, `runtime.units`), so a release whose engine fails it never turns healthy and the manager goes back
    # to the known-good one by itself. A runtime without the check fails it too: the host supplies no engine. Nothing of
    # the person's is reachable from it: its own user and temporary folder, no network but its own loopback.
    systemd.services.whombat-hermes-check = {
      description = "Check the runtime's assistant engine";
      wantedBy = [ "whombat-runtime.target" ];
      partOf = [ "whombat-runtime.target" ];
      # Without the target's implicit After=, `systemctl restart whombat-runtime.target` (the helper's activation, with
      # its own time limit) doesn't wait for the check; the manager's health checks do.
      unitConfig.DefaultDependencies = false;
      after = [
        "basic.target"
        "whombat-runtime-profile-init.service"
      ];
      requires = [ "basic.target" ];
      conflicts = [ "shutdown.target" ];
      before = [ "shutdown.target" ];
      # The throwaway profile goes in a folder of the unit's own. With PrivateTmp and no default dependencies, systemd
      # (262) gives the unit a fresh /tmp only root can write, and leaves it the host's own /var/tmp (Hermes's Python
      # check quietly moved there).
      environment.TMPDIR = "/run/whombat-hermes-check";
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStart = "${config.whombat.runtime.profile}/bin/whombat-hermes-check";
        TimeoutStartSec = "5min";
        DynamicUser = true;
        RuntimeDirectory = "whombat-hermes-check";
        RuntimeDirectoryMode = "0700";
        PrivateTmp = true;
        PrivateNetwork = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        ProtectClock = true;
        ProtectHostname = true;
        ProtectProc = "invisible";
        NoNewPrivileges = true;
        LockPersonality = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        RestrictNamespaces = true;
        CapabilityBoundingSet = "";
        RestrictAddressFamilies = [
          "AF_UNIX"
          "AF_INET"
          "AF_INET6"
        ];
        SystemCallArchitectures = "native";
        UMask = "0077";
        # Beside the agent's turns, never before Whombat's core (MP-02, NX-142); a check, not a workload.
        Slice = "whombat-tasks.slice";
        MemoryMax = "1G";
        Nice = 10;
        LimitCORE = 0;
      };
    };
  };
}
