# The box's graphics drivers (NX-531): one build of mesa for the screen (cage and Chromium draw with the graphics chip)
# and for speech (whisper.cpp's Vulkan backend, NX-472), with no LLVM. nixpkgs' mesa links libLLVM (566 MB) for
# llvmpipe, lavapipe and AMD's LLVM back end; nothing here needs it.
#
# - OpenGL (gallium, through EGL and GBM on Wayland only): radeonsi (AMD GCN and newer, with ACO), r600 (older AMD
#   on `radeon`), iris (Intel Broadwell and newer), crocus (Intel from Gen 4 to Haswell), virgl (a VM's virtio-gpu
#   with 3D from the host), zink (OpenGL over Vulkan: NVIDIA Turing and newer through NVK).
# - Vulkan: RADV (AMD), ANV (Intel), NVK (NVIDIA Turing and newer).
# - Left out: llvmpipe, softpipe and lavapipe (a screen without a usable chip draws in software in Chromium and pixman
#   instead), nouveau's own OpenGL driver (Chromium refuses it), svga (Chromium refuses VMware's and VirtualBox's
#   adapters), the ARM drivers, video decoding, OpenCL, X11 and the Vulkan layers.
# - Intel's and NVIDIA's drivers compile some shaders while mesa builds (mesa_clc, vtn_bindgen2). Those tools need
#   LLVM; nixpkgs' mesa ships them (its `cross_tools`, from the binary cache) and they run here at build time only.
{
  lib,
  stdenv,
  mesa,
  vulkan-loader,
}:
let
  llvm = mesa.passthru.llvmPackages.libllvm;
  galliumDrivers = [
    "radeonsi"
    "r600"
    "iris"
    "crocus"
    "virgl"
    "zink"
  ];
  vulkanDrivers = [
    "amd"
    "intel"
    "nouveau"
  ];
in
(mesa.override {
  inherit galliumDrivers vulkanDrivers;
  vulkanLayers = [ ];
  eglPlatforms = [ "wayland" ];
  withValgrind = false;
  enablePatentEncumberedCodecs = false;
}).overrideAttrs
  (old: {
    pname = "whombat-graphics";
    outputs = [ "out" ];
    # nixpkgs' patch is rusticl's (OpenCL, not built).
    patches = [ ];
    # Only what is named below: nixpkgs turns every optional feature on, X11's among them.
    mesonAutoFeatures = "disabled";
    mesonFlags = [
      "--sysconfdir=/etc"
      (lib.mesonOption "platforms" "wayland")
      (lib.mesonOption "gallium-drivers" (lib.concatStringsSep "," galliumDrivers))
      (lib.mesonOption "vulkan-drivers" (lib.concatStringsSep "," vulkanDrivers))
      (lib.mesonOption "vulkan-layers" "")
      (lib.mesonOption "video-codecs" "")
      (lib.mesonOption "glx" "disabled")
      (lib.mesonBool "opengl" true)
      (lib.mesonEnable "egl" true)
      (lib.mesonEnable "gbm" true)
      (lib.mesonBool "libgbm-external" true)
      (lib.mesonEnable "glvnd" true)
      (lib.mesonEnable "gles1" false)
      (lib.mesonEnable "gles2" true)
      (lib.mesonEnable "llvm" false)
      (lib.mesonBool "amd-use-llvm" false)
      (lib.mesonBool "draw-use-llvm" false)
      (lib.mesonOption "mesa-clc" "system")
      (lib.mesonOption "precomp-compiler" "system")
      (lib.mesonBool "gallium-rusticl" false)
      (lib.mesonBool "teflon" false)
      (lib.mesonBool "build-tests" false)
      (lib.mesonEnable "valgrind" false)
      (lib.mesonEnable "libunwind" false)
      (lib.mesonEnable "lmsensors" false)
      (lib.mesonEnable "intel-rt" false)
      (lib.mesonEnable "microsoft-clc" false)
      (lib.mesonEnable "android-libbacktrace" false)
      (lib.mesonEnable "gallium-mediafoundation" false)
      (lib.mesonEnable "zstd" true)
      (lib.mesonEnable "xmlconfig" true)
      (lib.mesonEnable "expat" true)
      (lib.mesonEnable "shader-cache" true)
    ];
    nativeBuildInputs = old.nativeBuildInputs ++ [ mesa.cross_tools ];
    # nixpkgs' moves files into outputs this build doesn't have.
    postInstall = "";
    postFixup = ''
      # The EGL driver's manifest names the library by its full path (libglvnd reads it from /run/opengl-driver).
      for js in $out/share/glvnd/egl_vendor.d/*.json; do
        substituteInPlace "$js" --replace-fail '"libEGL_' '"'"$out/lib/libEGL_"
      done
      # Drivers only: nothing builds against this.
      rm -rf $out/include $out/lib/pkgconfig
      find $out -type d -empty -delete
      # zink loads libvulkan.so.1.
      patchelf --add-rpath ${vulkan-loader}/lib $out/lib/libgallium*.so
      # What the screen and speech need, each where they look for it.
      test -e $out/lib/gbm/dri_gbm.so
      test -e $out/lib/libEGL_mesa.so.0
      test -e $out/share/glvnd/egl_vendor.d/50_mesa.json
      for icd in radeon intel nouveau; do test -e $out/share/vulkan/icd.d/''${icd}_icd.x86_64.json; done
    '';
    passthru = {
      inherit galliumDrivers vulkanDrivers;
      # VK_DRIVER_FILES for the voice service: AMD's and Intel's (NX-472).
      driverFiles =
        drivers:
        "${drivers}/share/vulkan/icd.d/radeon_icd.x86_64.json:${drivers}/share/vulkan/icd.d/intel_icd.x86_64.json";
    };
    disallowedRequisites = [
      llvm
      mesa
      mesa.cross_tools
    ];
    meta = old.meta // {
      description = "mesa's OpenGL (EGL, GBM) and Vulkan drivers for AMD, Intel, NVIDIA (NVK) and virtio-gpu, without LLVM";
      platforms = [ "x86_64-linux" ];
    };
  })
