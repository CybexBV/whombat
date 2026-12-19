type Ssh2Module = typeof import('ssh2');

let cached: Promise<Ssh2Module> | null = null;

/** Loads ssh2 on first SSH use so its Poly1305 WebAssembly heap is not allocated while idle. */
export function loadSsh2(): Promise<Ssh2Module> {
  cached ??= import('ssh2').then((mod) => {
    const resolved = (mod as { default?: Ssh2Module }).default ?? mod;
    return resolved as Ssh2Module;
  });
  return cached;
}
