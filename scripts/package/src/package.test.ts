import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { verifySums } from '@whombat/cli/release';
import { DIGGER_PROTOCOL_VERSION } from '@whombat/core';
import { bundledDiggerEngineFiles } from '@whombat/digger/readiness';
import * as esbuild from 'esbuild';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scanDownload } from '../../../apps/runner/src/hermes-home/skill-scan';
import { PDF_WORKER_ROLE } from '../../../apps/server/src/connectors/pdf-worker';
import { ShotPool } from '../../../apps/server/src/council/shots-pool';
import { minimalPdf } from '../../../apps/server/src/test/pdf';
import {
  APP_FILES,
  addOnePasswordSdk,
  bundleOptions,
  copyAppFiles,
  ENTRIES,
  LAUNCHERS,
  launcher,
} from './build';
import { keygen, signDir } from './sign';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'whombat-package-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const build = { version: '0.0.0', gitSha: 'test', buildTime: new Date(0).toISOString() };

describe('release signing (BP-F20)', () => {
  it('keygen writes a private key only its owner reads; sign refuses an unpinned key when asked to', () => {
    const k = keygen(join(dir, 'keys'));
    expect(statSync(k.privateKey).mode & 0o777).toBe(0o600);
    expect(() => keygen(join(dir, 'keys'))).toThrow(/exists already/);
    writeFileSync(join(dir, 'SHA256SUMS'), `${'c'.repeat(64)}  whombat-runtime-0.1.0-linux-x64.tar.gz\n`);
    // The throwaway key isn't pinned in keys.ts: a bundle must not be signed with it.
    expect(() => signDir(dir, k.privateKey, true)).toThrow(/isn’t pinned/);
    expect(signDir(dir, k.privateKey).id).toBe(k.key.id);
    expect(
      verifySums(readFileSync(join(dir, 'SHA256SUMS')), readFileSync(join(dir, 'SHA256SUMS.sig')), [k.key]),
    ).toEqual(k.key);
  });
});

describe('the release bundles load (MR-72, MR-76)', () => {
  // A bundle that fails while loading its modules (a native addon it can't find, an export read before esbuild's lazy
  // initialiser ran) fails every start. Each entry point must get as far as its own configuration check.
  it('server, runner, CLI and Digger get past their imports', async () => {
    // Built and started side by side: esbuild and the child processes run in parallel, the test only waits.
    await Promise.all(
      (['server', 'runner', 'cli', 'agent-net', 'digger'] as const).map((app) =>
        esbuild.build({
          ...bundleOptions(ENTRIES[app], join(dir, 'app', `${app}.mjs`), build),
          logLevel: 'error',
        }),
      ),
    );
    const env = (more: Record<string, string>) => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', ...more });
    const run = (app: string, more: Record<string, string>) =>
      started(process.execPath, [join(dir, 'app', `${app}.mjs`)], env(more));
    // `bin/whombat --help` through the bundle's launcher: the appliance's Nix build checks for this line.
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'whombat'), launcher('whombat', LAUNCHERS.whombat));
    const [server, runner, agentNet, cli] = await Promise.all([
      run('server', { NODE_ENV: 'production', WHOMBAT_MODE: 'managed' }),
      run('runner', { RUNNER_TOKEN_FILE: 'runner-token' }),
      // The commands' network daemon (one-person.md OP-S106): a socket that isn't a full path stops it at once.
      run('agent-net', { WHOMBAT_AGENT_NET_SOCKET: 'relative.sock' }),
      started(
        'sh',
        [join(dir, 'bin', 'whombat'), '--help'],
        env({ HOME: dir, WHOMBAT_NODE: process.execPath }),
      ),
      // Digger engine bundle: starts standalone, with no node_modules beside it, and answers hello with ready.
      diggerHello(join(dir, 'app', 'digger.mjs')),
    ]);
    expect(server.stderr).toMatch(/Invalid server configuration/);
    expect(runner.stderr).toMatch(/Invalid runner configuration/);
    expect(agentNet.stderr).toMatch(/WHOMBAT_AGENT_NET_SOCKET/);
    expect(cli.status, cli.stderr).toBe(0);
    expect(cli.stdout).toMatch(/Usage: whombat/);
    // Every file a bundle opens next to itself is shipped there (MR-77: the runner's sandbox shim was not, and every
    // managed turn failed with MODULE_NOT_FOUND while the sandbox probe, which doesn't start it, passed).
    const check = () =>
      started(
        process.execPath,
        [join(dir, 'app', 'digger.mjs'), '--check'],
        env({ HOME: dir, TMPDIR: tmpdir() }),
      );
    const incomplete = await check();
    expect(incomplete.status).not.toBe(0);
    expect(incomplete.stderr).toContain('SKILL.md');
    copyAppFiles(join(dir, 'app'));
    const installed = await check();
    expect(installed.status, installed.stderr).toBe(0);
    expect(installed.stdout).toMatch(/Digger .* ready/);
    expect(existsSync(join(dir, '.hermes'))).toBe(false);
    const siblings = new Set<string>();
    for (const app of ['server', 'runner', 'cli', 'agent-net'] as const) {
      const text = readFileSync(join(dir, 'app', `${app}.mjs`), 'utf8');
      for (const m of text.matchAll(/new URL\(\s*["']\.\/([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g))
        siblings.add(m[1] as string);
    }
    expect([...siblings]).toContain('shim.mjs');
    // A person's pod's payload (hermes-native.md HN-W01): the runner starts it with Node inside the pod.
    expect([...siblings]).toContain('pod-init.mjs');
    // Digger engine bundle, started inside the pod beside pod-init.mjs.
    expect([...siblings]).toContain('digger.mjs');
    // The agent's commands (one-person.md OP-07): the launcher, the holder, a task sandbox's init, the helpers.
    for (const name of [
      'whombat-command.mjs',
      'commands-host.mjs',
      'commands-init.mjs',
      'commands-net.mjs',
      'whombat-gh.mjs',
      'whombat-git.mjs',
      'whombat-helper.mjs',
      'whombat-connect.mjs',
      'whombat-askpass.mjs',
    ])
      expect([...siblings]).toContain(name);
    for (const name of siblings) expect(existsSync(join(dir, 'app', name)), `app/${name}`).toBe(true);
    // What the runner checks before it gives the bundled Digger a turn: the bundle and Whombat's own skills beside it.
    for (const file of bundledDiggerEngineFiles(join(dir, 'app', 'digger.mjs')))
      expect(existsSync(file), file).toBe(true);
    // The helpers import their neighbours (`./frames.mjs`, `./line-client.mjs`): whatever a shipped file imports from
    // beside it is shipped too, and the helpers load from `app/` alone.
    for (const name of Object.keys(APP_FILES)) {
      const text = readFileSync(join(dir, 'app', name), 'utf8');
      for (const m of text.matchAll(/^(?:import|export)\s[^;]*?\sfrom\s+["']\.\/([^"']+)["']/gm))
        expect(existsSync(join(dir, 'app', m[1] as string)), `${name} imports ./${m[1]}`).toBe(true);
    }
    const helpers = ['whombat-gh.mjs', 'whombat-git.mjs', 'whombat-helper.mjs'].map((n) =>
      join(dir, 'app', n),
    );
    const load = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `for (const f of ${JSON.stringify(helpers)}) await import(f);`],
      { cwd: dir, encoding: 'utf8', timeout: 60_000 },
    );
    expect(load.status, load.stderr).toBe(0);
  }, 180_000);
});

describe('the PDF reader in the release', () => {
  // PDF.js makes a DOMMatrix as it loads; Node has none and the release ships no canvas package, so the worker brings
  // its own. Bundled, it must load and read a PDF's text with nothing beside it.
  it('reads a PDF’s text from the bundle alone', async () => {
    const out = join(dir, 'app', 'pdf-worker.mjs');
    await esbuild.build({ ...bundleOptions(ENTRIES['pdf-worker'], out, build), logLevel: 'error' });
    const reply = await new Promise<unknown>((resolve, reject) => {
      const worker = new Worker(out, {
        workerData: {
          role: PDF_WORKER_ROLE,
          bytes: new Uint8Array(minimalPdf(['Payment notice', 'EUR 45.00'])),
          maxPages: 5,
          maxChars: 1000,
        },
      });
      worker.once('message', (m) => {
        resolve(m);
        void worker.terminate();
      });
      worker.once('error', reject);
    });
    expect(reply).toEqual({
      ok: true,
      pages: 1,
      text: 'Payment notice\nEUR 45.00',
      pageTexts: ['Payment notice\nEUR 45.00'],
      pageRows: ['Payment notice\nEUR 45.00'],
      truncated: false,
    });
  }, 120_000);
});

it('checks a downloaded skill in the packaged runner worker and refuses a missing scanner', async () => {
  const out = join(dir, 'app', 'skill-scan-worker.mjs');
  const skill = join(dir, 'sample');
  mkdirSync(skill);
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: sample\ndescription: Check notes.\n---\n# Notes\n');
  const check = () =>
    scanDownload(skill, { source: 'official', trustLevel: 'builtin' }, new AbortController().signal, dir);
  await expect(check()).rejects.toThrow();
  await esbuild.build({ ...bundleOptions(ENTRIES['skill-scan-worker'], out, build), logLevel: 'error' });
  await expect(check()).resolves.toMatchObject({ skillName: 'sample', verdict: 'safe' });
}, 120_000);

describe('the council’s picture worker in the release', () => {
  // The worker's own message loop, as a box runs it: its bundle, started by the server's pool with nothing beside it.
  it('reads a picture’s size and refuses what isn’t one', async () => {
    const out = join(dir, 'app', 'shots-worker.mjs');
    await esbuild.build({ ...bundleOptions(ENTRIES['shots-worker'], out, build), logLevel: 'error' });
    const pool = new ShotPool({ url: pathToFileURL(out), execArgv: [] });
    try {
      // A 3 × 2 PNG.
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAEklEQVR4nGM4ceLEfxhmQOYAAAK8FAsy83glAAAAAElFTkSuQmCC',
        'base64',
      );
      await expect(pool.runner.check(png, 'image/png')).resolves.toEqual({ width: 3, height: 2 });
      await expect(pool.runner.check(Buffer.from('not a picture'), 'image/png')).rejects.toMatchObject({
        kind: 'refused',
      });
    } finally {
      await pool.close();
    }
  }, 120_000);
});

describe('the 1Password worker in the release (onepassword-sync.md)', () => {
  // The SDK's core reads its WASM from beside itself: bundled, it couldn't find it. Shipped in node_modules next to the
  // bundles, the worker loads it with no network at all (a `probe` only loads the SDK).
  it('loads 1Password’s SDK and its WASM from the packaged layout', async () => {
    await esbuild.build({
      ...bundleOptions(ENTRIES['onepassword-worker'], join(dir, 'app', 'onepassword-worker.mjs'), build),
      logLevel: 'error',
    });
    const text = readFileSync(join(dir, 'app', 'onepassword-worker.mjs'), 'utf8');
    // Kept outside the bundle: the worker imports the package by its name.
    expect(text).toMatch(/import\(["']@1password\/sdk["']\)/);
    addOnePasswordSdk(join(dir, 'node_modules'));
    expect(existsSync(join(dir, 'node_modules', '@1password', 'sdk-core', 'nodejs', 'core_bg.wasm'))).toBe(
      true,
    );
    const run = spawnSync(
      process.execPath,
      [join(dir, 'app', 'onepassword-worker.mjs'), '--whombat-onepassword-worker'],
      {
        cwd: dir,
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
        input: `${JSON.stringify({ id: 1, call: 'probe' })}\n`,
        encoding: 'utf8',
        timeout: 60_000,
      },
    );
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim().split('\n')[0] as string)).toEqual({
      id: 1,
      ok: true,
      result: { loaded: true },
    });
  }, 120_000);
});

/** Runs a command in the test's folder to its end without blocking the others, with a minute's limit. */
function started(
  command: string,
  args: string[],
  env: Record<string, string>,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.once('error', reject);
    child.once('close', (status) => resolve({ status, stdout, stderr }));
  });
}

/** Starts the bundled Digger on a socket of its own and checks it answers hello with ready. */
async function diggerHello(out: string): Promise<void> {
  const sock = join(dir, 'dg.sock');
  const child = spawn(process.execPath, [out, '--socket', sock], {
    cwd: dir,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const readyLine = await new Promise<string>((resolve, reject) => {
      let buf = '';
      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl >= 0) resolve(buf.slice(0, nl));
      });
      child.once('exit', (code) => reject(new Error(`digger exited early (${code})`)));
    });
    expect(JSON.parse(readyLine)).toMatchObject({ ready: true, socket: sock });

    const reply = await new Promise<string>((resolve, reject) => {
      const client = connect(sock);
      let buf = '';
      client.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl >= 0) {
          client.destroy();
          resolve(buf.slice(0, nl));
        }
      });
      client.on('error', reject);
      client.write(`${JSON.stringify({ type: 'hello', v: DIGGER_PROTOCOL_VERSION })}\n`);
    });
    expect(JSON.parse(reply)).toMatchObject({ type: 'ready', v: DIGGER_PROTOCOL_VERSION });
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => child.once('exit', () => resolve()));
  }
}
