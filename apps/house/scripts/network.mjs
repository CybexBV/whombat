// Prints, as JSON, what the integrations compiled into the house service need opened on the box: the UDP ports they
// listen on (`network.udpListen`, and 5353 when one browses mDNS, since the host's shared queries leave from it). The
// appliance's package build refuses a bundle that needs a port its firewall doesn't open
// (appliance/nix/packages/house/ports.nix). `node scripts/network.mjs [registry]`; the registry defaults to
// src/integrations/index.ts.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { houseBundlePlugins, loadEsbuild } from './build.mjs';

const MDNS_PORT = 5353;

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = resolve(process.argv[2] ?? resolve(pkgDir, 'src/integrations/index.ts'));
const esbuild = loadEsbuild();

const dir = mkdtempSync(join(tmpdir(), 'house-network-'));
try {
  const outfile = join(dir, 'integrations.mjs');
  await esbuild.build({
    absWorkingDir: pkgDir,
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    external: ['node:*'],
    // The same stubs as the service's bundle, so an integration's libraries load here as they do on the box.
    plugins: houseBundlePlugins(),
    banner: {
      js: "import { createRequire as __wbCreateRequire } from 'node:module';\nconst require = __wbCreateRequire(import.meta.url);",
    },
    logLevel: 'warning',
  });
  const { INTEGRATIONS } = await import(pathToFileURL(outfile).href);
  const all = new Set();
  const integrations = {};
  for (const integration of INTEGRATIONS) {
    const ports = new Set((integration.network.udpListen ?? []).map((l) => l.port));
    if ((integration.network.mdns ?? []).length > 0) ports.add(MDNS_PORT);
    for (const port of ports) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`${integration.id} declares UDP port ${port}`);
      }
      all.add(port);
    }
    integrations[integration.id] = [...ports].sort((a, b) => a - b);
  }
  const udpListen = [...all].sort((a, b) => a - b);
  process.stdout.write(`${JSON.stringify({ v: 1, udpListen, integrations })}\n`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
// An integration's module may leave a handle open; this only reads declarations.
process.exit(0);
