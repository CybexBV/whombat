# The box's graphics drivers load (NX-531): every library cage, Chromium and speech open from whombat-graphics links
# (no missing library or symbol), and whombat-gpu-probe starts and reaches GBM. Nothing here has a graphics chip, so
# this proves the files, not the drawing. `nix build .#checks.x86_64-linux.graphics-load`.
{
  runCommand,
  stdenv,
  libgbm,
  patchelf,
  vulkan-loader,
  whombat-graphics,
  whombat-gpu-probe,
}:
runCommand "graphics-load-check" {
  nativeBuildInputs = [
    stdenv.cc
    patchelf
  ];
} ''
  set -euo pipefail
  cat > load.c <<'C'
  #include <dlfcn.h>
  #include <stdio.h>
  // Each argument opened with every symbol resolved now; a leading + opens it for the ones after it (libgbm's
  // backend uses libgbm's own symbols).
  int main(int argc, char **argv) {
    int bad = 0;
    for (int i = 1; i < argc; i++) {
      const char *p = argv[i][0] == '+' ? argv[i] + 1 : argv[i];
      if (!dlopen(p, RTLD_NOW | (argv[i][0] == '+' ? RTLD_GLOBAL : RTLD_LOCAL))) {
        fprintf(stderr, "FAIL: %s\n", dlerror());
        bad = 1;
      } else {
        printf("ok: %s\n", p);
      }
    }
    return bad;
  }
  C
  cc -o load load.c -ldl
  g=${whombat-graphics}
  ./load +${libgbm}/lib/libgbm.so.1 $g/lib/gbm/dri_gbm.so $g/lib/libEGL_mesa.so.0 $g/lib/libgallium-*.so \
    $g/lib/libvulkan_radeon.so $g/lib/libvulkan_intel.so $g/lib/libvulkan_nouveau.so
  # zink opens libvulkan.so.1 only when it draws (NVIDIA): libgallium finds it on its own path.
  for l in $g/lib/libgallium-*.so; do
    patchelf --print-rpath "$l" | tr ':' '\n' | grep -qx '${vulkan-loader}/lib' || { echo "FAIL: $l has no Vulkan loader"; exit 1; }
    test -e ${vulkan-loader}/lib/libvulkan.so.1
  done
  echo "ok: libgallium finds libvulkan.so.1"
  # The ICD manifests name libraries that are there.
  for js in $g/share/vulkan/icd.d/*.json $g/share/glvnd/egl_vendor.d/*.json; do
    lib=$(sed -n 's/.*"library_path" *: *"\([^"]*\)".*/\1/p' "$js")
    [ -e "$lib" ] || { echo "FAIL: $js names $lib"; exit 1; }
    echo "ok: $js"
  done
  # The probe starts and asks GBM (no chip here: it must say so, not crash).
  if GBM_BACKENDS_PATH=$g/lib/gbm ${whombat-gpu-probe}/bin/whombat-gpu-probe /dev/null 2> probe.err; then
    echo "FAIL: the probe drew without a chip"; exit 1
  fi
  grep -q "no GBM device" probe.err || { echo "FAIL: the probe said: $(cat probe.err)"; exit 1; }
  echo "ok: whombat-gpu-probe"
  touch $out
''
