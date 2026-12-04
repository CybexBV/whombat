import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadHouseConfig, parseBridgePorts, parseListenPorts } from './config.js';
import { sdNotifier } from './sd-notify.js';

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

describe('config and sd_notify', () => {
  it('parses environment variables and listen port blocks', () => {
    expect(parseListenPorts('44900-44999')).toEqual({ first: 44900, last: 44999 });
    expect(parseListenPorts(undefined)).toBeNull();
    expect(parseBridgePorts('21100-21131')).toEqual({ first: 21100, last: 21131 });
    expect(() => parseListenPorts('80-90')).toThrow();
    expect(() => parseListenPorts('45000-44900')).toThrow();

    const prod = loadHouseConfig({
      NODE_ENV: 'production',
      WHOMBAT_HOUSE_STATE: '/persist/house',
      WHOMBAT_HOUSE_SOCKET: '/run/whombat-house/api.sock',
      WHOMBAT_HOUSE_BACKUP: '/persist/house-backup',
      CREDENTIALS_DIRECTORY: '/run/credentials/whombat-house.service',
      WHOMBAT_HOUSE_LISTEN_PORTS: '44900-44999',
      WHOMBAT_HOUSE_BRIDGE_PORTS: '21100-21131',
    });
    expect(prod).toMatchObject({
      production: true,
      stateDir: '/persist/house',
      socketPath: '/run/whombat-house/api.sock',
      backupDir: '/persist/house-backup',
      keyFile: '/run/credentials/whombat-house.service/house.key',
      createKeyIfMissing: false,
      listenPorts: { first: 44900, last: 44999 },
      bridgePorts: { first: 21100, last: 21131 },
    });

    expect(() => loadHouseConfig({ NODE_ENV: 'production' })).toThrow(/WHOMBAT_HOUSE_STATE/);
  });

  it('sends READY=1 and STOPPING=1 only when NOTIFY_SOCKET is set', async () => {
    expect(sdNotifier({})).toBeNull();
    const sent: string[][] = [];
    const n = sdNotifier(
      { NOTIFY_SOCKET: '/run/systemd/notify', WATCHDOG_USEC: '20000000' },
      { send: async (vars) => void sent.push(vars) },
    );
    expect(n?.intervalMs).toBe(10_000);
    await n?.ready('listening');
    await n?.stopping();
    expect(sent).toEqual([['READY=1', 'STATUS=listening'], ['STOPPING=1']]);
  });
});

describe('bundled dist/main.js process', () => {
  it('builds a self-contained bundle, signals READY=1 once store+socket are open, answers RPCs, and exits cleanly on SIGTERM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'house-bin-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const bundlePath = join(dir, 'main.js');
    execFileSync(process.execPath, [join(pkgDir, 'scripts', 'build.mjs'), bundlePath], {
      stdio: 'pipe',
    });
    expect(existsSync(bundlePath)).toBe(true);

    const notifyLog = join(dir, 'notify.log');
    const fakeNotify = join(dir, 'fake-systemd-notify.sh');
    writeFileSync(fakeNotify, `#!/usr/bin/env bash\necho "$@" >> "${notifyLog}"\n`, { mode: 0o755 });
    chmodSync(fakeNotify, 0o755);

    const stateDir = join(dir, 'state');
    const backupDir = join(dir, 'backup');
    const socketPath = join(dir, 'api.sock');
    const keyFile = join(dir, 'house.key');

    const child = spawn(process.execPath, [bundlePath], {
      env: {
        ...process.env,
        NODE_ENV: 'development',
        WHOMBAT_HOUSE_STATE: stateDir,
        WHOMBAT_HOUSE_SOCKET: socketPath,
        WHOMBAT_HOUSE_BACKUP: backupDir,
        WHOMBAT_HOUSE_KEY_FILE: keyFile,
        WHOMBAT_HOUSE_LISTEN_PORTS: '44900-44999',
        NOTIFY_SOCKET: join(dir, 'systemd-notify.sock'),
        WHOMBAT_SYSTEMD_NOTIFY: fakeNotify,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    cleanups.push(async () => {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await new Promise<void>((r) => child.once('exit', () => r()));
      }
    });

    // Wait for READY=1 to be recorded by our fake systemd-notify helper.
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      if (existsSync(notifyLog) && readFileSync(notifyLog, 'utf8').includes('READY=1')) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(existsSync(notifyLog)).toBe(true);
    expect(readFileSync(notifyLog, 'utf8')).toContain('READY=1');
    expect(existsSync(socketPath)).toBe(true);
    expect(existsSync(join(stateDir, 'house.db'))).toBe(true);

    // Speak JSON-lines over the live Unix socket: hello, status, export.
    const conn = createConnection(socketPath);
    await new Promise<void>((resolve, reject) => {
      conn.once('connect', resolve);
      conn.once('error', reject);
    });
    let buffer = '';
    const ask = (method: string, params: unknown) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const id = `q-${Math.random().toString(36).slice(2, 8)}`;
        const onData = (chunk: Buffer) => {
          buffer += chunk.toString('utf8');
          const nl = buffer.indexOf('\n');
          if (nl === -1) return;
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          conn.off('data', onData);
          resolve(JSON.parse(line) as Record<string, unknown>);
        };
        conn.on('data', onData);
        conn.write(`${JSON.stringify({ kind: 'req', id, v: 1, method, params })}\n`);
      });

    const token = `whh_${'m'.repeat(40)}`;
    expect(await ask('hello', { token, quarantined: false })).toMatchObject({
      ok: true,
      result: { ready: true },
    });
    expect(await ask('status', {})).toMatchObject({
      ok: true,
      result: { ready: true, paused: false, storeVersion: 3, storeFloor: 1 },
    });
    const exported = (await ask('export', {})) as { ok: boolean; result: { path: string; dir: string } };
    expect(exported).toMatchObject({ ok: true, result: { path: backupDir } });
    expect(existsSync(join(backupDir, exported.result.dir, 'house.db'))).toBe(true);
    expect(existsSync(join(backupDir, exported.result.dir, 'house.key'))).toBe(true);
    conn.end();

    // SIGTERM triggers STOPPING=1 and clean exit 0.
    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
    child.kill('SIGTERM');
    expect(await exited).toBe(0);
    expect(readFileSync(notifyLog, 'utf8')).toContain('STOPPING=1');
  });
});
