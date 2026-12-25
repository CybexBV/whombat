# The appliance's Go binaries, all from the module github.com/CybexBV/whombat/appliance in appliance/
# (the manager, the helper, the release tools, provisioning and the rest), with one set of Go modules.
# `version` is flake.nix's `<appliance semver>-0.dev` (NX-105, UP-X09); release builds override the manager's and the helper's
# with the commit's release version (`applianceRelease`).
#
# The contracts' Go module is this repository's contracts/go, used through go.mod's `replace … => ../contracts/go`:
# every source below holds it beside appliance/, and the module is in `modRoot`.
#
# The Go modules are downloaded as Go's module cache (`proxyVendor`), not as a vendor folder: a vendor folder would
# also hold the replaced contracts module, so its hash would change with every change to the contracts. This one
# follows appliance/go.mod and go.sum alone. It is in nix/fixed-hashes.json with the digest of those two files
# (appliance/scripts/ci/fixed-hashes.sh --refresh applianceGo), and the download's name carries the digest.
{
  lib,
  buildGoModule,
  makeWrapper,
  systemd,
  cryptsetup,
  nftables,
  iproute2,
  util-linux,
  dbus,
  hwdata,
  sources,
  nixpkgsRev,
  version,
}:
let
  fixed = sources.fixedHash "applianceGo" {
    files = [
      "appliance/go.mod"
      "appliance/go.sum"
      "contracts/go/go.mod"
      "contracts/go/go.sum"
    ];
    params.nixpkgs = nixpkgsRev;
  };
  vendorHash = fixed.hash;
  modRoot = "appliance";
  proxyVendor = true;
  # Every package builds from the directories its packages import (`go list -deps`), so a commit that changes the
  # manager doesn't change the recovery tool, the console or the backup service, nor the recovery UKI and the system
  # paths that carry them: a host release downloads only what changed (UP-X14, NX-134). The Go modules are downloaded
  # once for the whole module (`vendorHash` covers all of them) and are shared. A missing directory fails the build with
  # Go's “cannot find package”: add it to the package's `dirs`. A package that runs its tests here (`extra.doCheck`) is
  # built from its folders with their tests, and `vectors` are the contracts' test vectors those tests read
  # (contracts/go/testdata/vectors/<name>); a package that doesn't is built without any test file, so a changed test
  # rebuilds only what runs it. The download of the modules reads go.mod and go.sum and no Go file.
  srcOf = sources.applianceGo;
  modules =
    (buildGoModule {
      pname = "whombat-go";
      inherit
        version
        vendorHash
        modRoot
        proxyVendor
        ;
      overrideModAttrs = _: _: { name = "whombat-go-modules-${fixed.tag}"; };
      src = sources.applianceGoModules;
    }).goModules;
  mk =
    {
      pname,
      subPackages,
      dirs,
      description,
      vectors ? [ ],
      extra ? { },
    }:
    (buildGoModule (
      {
        inherit
          pname
          version
          vendorHash
          modRoot
          proxyVendor
          subPackages
          ;
        src = srcOf {
          inherit vectors;
          tests = extra.doCheck or false;
        } dirs;
        env.CGO_ENABLED = "0";
        ldflags = [
          "-s"
          "-w"
        ];
        # Unit tests of the whole module run in W1-MG's/our CI (`go test ./...`); the provisioning
        # tests also run in `whombat-provision` below.
        doCheck = false;
        meta = {
          inherit description;
          platforms = lib.platforms.linux;
        };
      }
      // extra
    )).overrideAttrs
      { goModules = modules; };
  # Consolidated multi-call binary for the 10 Unix-socket helper daemons. All 10
  # names are symlinked to whombat-daemons in $out/bin so they share one Go runtime,
  # stdlib, and embedded contracts schema set in the Nix store and page cache.
  whombat-daemons = mk {
    pname = "whombat-daemons";
    dirs = [
      "cmd/whombat-daemons"
      "bluetooth"
      "console"
      "helper/pkg"
      "kioskudev"
      "network"
      "presence"
      "support"
      "vaultwall"
      "voice"
    ];
    vectors = [ "local.json" ];
    subPackages = [ "cmd/whombat-daemons" ];
    description = "Whombat appliance helper daemons (multi-call binary for console, voice, presence, bluetooth, support, link-gateway, dns-fallback, vault-wall and kiosk-udev)";
    extra = {
      doCheck = true;
      nativeCheckInputs = [
        dbus
        nftables
        util-linux
      ];
      checkPhase = ''
        runHook preCheck
        go test ./cmd/whombat-daemons/...
        go test ./network/...
        go test $(go list -e ./console/... | grep -v -e /console/internal/installer -e /console/cmd/whombat-installer-ui)
        WHOMBAT_TEST_NFT=${nftables}/bin/nft go test ./vaultwall/...
        go test ./voice/... ./presence/... ./bluetooth/... ./kioskudev/...
        go test ./support/cmd/... ./support/cli/... ./support/internal/api/... ./support/internal/cakeys/... \
          ./support/internal/grant/... ./support/internal/records/... ./support/internal/relay/... \
          ./support/internal/managerclient/... ./support/internal/reap/... ./support/internal/wire/...
        runHook postCheck
      '';
      postInstall = ''
        for name in \
          whombat-bluetooth \
          whombat-console \
          whombat-dns-fallback \
          whombat-kiosk-udev \
          whombat-link-gateway \
          whombat-presence \
          whombat-support \
          whombat-vault-wall \
          whombat-voice \
          whombat-voice-models; do
          ln -s whombat-daemons "$out/bin/$name"
        done
        install -Dm644 voice/NOTICES.md "$out/share/whombat-voice/NOTICES.md"
        install -Dm644 presence/NOTICES.md "$out/share/whombat-presence/NOTICES.md"
      '';
    };
  };
in
{
  inherit whombat-daemons;
  whombat-link-gateway = whombat-daemons;
  whombat-dns-fallback = whombat-daemons;
  whombat-console = whombat-daemons;
  whombat-vault-wall = whombat-daemons;
  whombat-voice = whombat-daemons;
  whombat-presence = whombat-daemons;
  whombat-bluetooth = whombat-daemons;
  whombat-support = whombat-daemons;
  whombat-kiosk-udev = whombat-daemons;

  whombat-update-helper = mk {
    pname = "whombat-update-helper";
    dirs = [ "helper" ];
    subPackages = [ "helper/cmd/whombat-update-helper" ];
    description = "Whombat root update helper (typed operations only) and the TPM policy tool";
    extra.postInstall = ''
      ln -s whombat-update-helper "$out/bin/whombat-tpm-policy"
    '';
  };
  whombat-manager = mk {
    pname = "whombat-manager";
    dirs = [ "helper" "manager" "internal/environment" "internal/linkspaces" "internal/reach" ];
    subPackages = [ "manager/cmd/whombat-manager" ];
    description = "Whombat device manager and its known-good recovery launcher";
    # The hardware report's names (pci.ids, usb.ids): a store path in the binary, not a configuration field
    # (an older known-good manager must still read the configuration). hwdata is in the closure already (libpciaccess).
    extra = {
      ldflags = [
        "-s"
        "-w"
        "-X github.com/CybexBV/whombat/appliance/manager/internal/hardware.HwdataDir=${hwdata}/share/hwdata"
      ];
      postInstall = ''
        ln -s whombat-manager "$out/bin/whombat-manager-recovery"
      '';
    };
  };
  whombat-release-tools = mk {
    pname = "whombat-release-tools";
    dirs = [ "helper" "manager" "release-tools" ];
    subPackages = [ "release-tools/cmd/tufrepo" ];
    description = "Development TUF repository tool and client channel publisher";
    extra.postInstall = ''
      ln -s tufrepo "$out/bin/clientchannel"
    '';
  };
  whombat-backup = mk {
    pname = "whombat-backup";
    dirs = [ "backup" "helper/pkg/metered" "internal/linkspaces" ];
    subPackages = [ "backup/cmd/whombat-backup" ];
    description = "Whombat backup service and snapshot helper";
    extra.postInstall = ''
      ln -s whombat-backup "$out/bin/whombat-backup-snapd"
    '';
  };
  whombat-recovery = mk {
    pname = "whombat-recovery";
    dirs = [ "backup" "recovery" ];
    subPackages = [ "recovery/cmd/whombat-recovery" ];
    description = "Whombat recovery/export tool (works without the appliance or the cloud)";
  };
  # The graphical installer's server on the installer ISO.
  whombat-installer-ui = mk {
    pname = "whombat-installer-ui";
    dirs = [ "console" "helper/pkg/wifi" "helper/pkg/atomicfile" "internal/reach" ];
    subPackages = [ "console/cmd/whombat-installer-ui" ];
    description = "Whombat installer: pre-flight checks, disks and whombat-install behind the graphical installer";
    extra = {
      doCheck = true;
      checkPhase = ''
        runHook preCheck
        go test ./console/internal/installer/...
        runHook postCheck
      '';
    };
  };
  whombat-provision = mk {
    pname = "whombat-provision";
    dirs = [ "provisioning" "internal" "helper/pkg/atomicfile" ];
    vectors = [ "claim.json" ];
    subPackages = [ "provisioning/cmd/whombat-provision" ];
    description = "Whombat appliance factory provisioning";
    extra = {
      nativeBuildInputs = [ makeWrapper ];
      doCheck = true;
      checkPhase = ''
        runHook preCheck
        go test ./provisioning/... ./internal/...
        runHook postCheck
      '';
      postInstall = ''
        wrapProgram $out/bin/whombat-provision --prefix PATH : ${
          lib.makeBinPath [
            systemd
            cryptsetup
          ]
        }
      '';
    };
  };
  # Test-only fake control endpoint used by NixOS VM tests; split out so production
  # images ship only whombat-provision.
  whombat-fake-control = mk {
    pname = "whombat-fake-control";
    dirs = [ "provisioning/cmd/whombat-fake-control" ];
    subPackages = [ "provisioning/cmd/whombat-fake-control" ];
    description = "Test stand-in for control's devices.register endpoint (VM tests only)";
  };
}
