# Both engines drive the same Chromium through the runner's relay. The browser package
# takes only Whombat's version and digest, so it can also be installed on its own.
{
  lib,
  stdenv,
  autoPatchelfHook,
  fetchurl,
  pin,
}:
stdenv.mkDerivation {
  pname = "agent-browser";
  inherit (pin) version;
  src = fetchurl {
    inherit (pin.artifacts.any) url sha256;
  };
  sourceRoot = "package";
  nativeBuildInputs = [ autoPatchelfHook ];
  dontConfigure = true;
  dontBuild = true;
  installPhase = ''
    install -Dm0755 bin/agent-browser-linux-${
      if stdenv.hostPlatform.isAarch64 then "arm64" else "x64"
    } $out/bin/agent-browser
    install -Dm0644 LICENSE $out/share/licenses/agent-browser/LICENSE
  '';
  doInstallCheck = true;
  installCheckPhase = ''
    $out/bin/agent-browser --version | grep -qxF 'agent-browser ${pin.version}'
  '';
  meta = {
    description = "Browser automation CLI that Whombat's browser tools drive";
    homepage = "https://github.com/vercel-labs/agent-browser";
    license = lib.licenses.asl20;
    mainProgram = "agent-browser";
  };
}
