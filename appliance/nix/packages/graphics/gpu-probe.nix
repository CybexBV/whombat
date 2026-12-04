# whombat-gpu-probe (gpu-probe.c): whether a render node's chip draws, shader included, through GBM, EGL and OpenGL ES
# 2, as the kiosk will use it (NX-531). It links libglvnd's EGL and GLES and nixpkgs' libgbm, which find the box's
# drivers in /run/opengl-driver at run time.
{
  lib,
  stdenv,
  libgbm,
  libglvnd,
  pkg-config,
}:
stdenv.mkDerivation {
  pname = "whombat-gpu-probe";
  version = "1";
  src = ./gpu-probe.c;
  dontUnpack = true;
  nativeBuildInputs = [ pkg-config ];
  buildInputs = [
    libgbm
    libglvnd
  ];
  buildPhase = ''
    runHook preBuild
    $CC -std=gnu11 -O2 -Wall -Werror -o whombat-gpu-probe $src $(pkg-config --cflags --libs gbm egl glesv2)
    runHook postBuild
  '';
  installPhase = ''
    runHook preInstall
    install -Dm755 whombat-gpu-probe $out/bin/whombat-gpu-probe
    runHook postInstall
  '';
  meta = {
    description = "Whether a render node's graphics chip draws through GBM, EGL and OpenGL ES 2";
    license = lib.licenses.agpl3Only;
    platforms = lib.platforms.linux;
    mainProgram = "whombat-gpu-probe";
  };
}
