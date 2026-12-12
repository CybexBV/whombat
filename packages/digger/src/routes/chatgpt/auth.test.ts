import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from 'node:child_process';
import { link, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ModelTransportError } from '../../model/types.js';
import { type FakeHttpServer, startFakeHttpServer, writeJsonResponse } from '../shared/testing/fake-http.js';
import { AUTH_LOCK_FILE, withAuthStoreLock } from './auth-lock.js';
import { AUTH_STORE_FILE, ChatGptAuthStore, extractCodexAccountHeaders } from './auth-store.js';

const NOW_MS = Date.parse('2026-11-30T18:00:00Z');
const NOW_SEC = Math.floor(NOW_MS / 1000);

const dirs: string[] = [];
const servers: FakeHttpServer[] = [];
const children: ChildProcessWithoutNullStreams[] = [];

afterEach(async () => {
  while (children.length > 0) {
    const child = children.pop();
    if (child && child.exitCode === null) child.kill('SIGKILL');
  }
  while (servers.length > 0) await servers.pop()?.close();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

async function makeProfile(store: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'digger-chatgpt-auth-'));
  dirs.push(dir);
  await writeFile(join(dir, AUTH_STORE_FILE), JSON.stringify(store, null, 2), { mode: 0o600 });
  return dir;
}

/**
 * Spawns a separate Python process that takes the exact `fcntl.flock(fd, LOCK_EX)` on `auth.lock`
 * used by Hermes (`hermes_cli/auth.py`) and `codex_auth.py`, signals `LOCKED` on stdout, and holds
 * the lock until stdin receives a line (optionally writing a replacement `auth.json` first).
 */
async function holdHermesAuthLock(
  profileDir: string,
  writeBeforeUnlock?: Record<string, unknown>,
): Promise<{ release(): Promise<void> }> {
  const lockPath = join(profileDir, AUTH_LOCK_FILE);
  const authPath = join(profileDir, AUTH_STORE_FILE);
  const payload = writeBeforeUnlock ? JSON.stringify(writeBeforeUnlock) : '';

  const script = `
import fcntl, os, sys
lock_path, auth_path, payload = sys.argv[1], sys.argv[2], sys.argv[3]
fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o600)
fcntl.flock(fd, fcntl.LOCK_EX)
sys.stdout.write("LOCKED\\n")
sys.stdout.flush()
sys.stdin.readline()
if payload:
    tmp = auth_path + ".hermes-tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(payload)
    os.replace(tmp, auth_path)
fcntl.flock(fd, fcntl.LOCK_UN)
os.close(fd)
sys.stdout.write("UNLOCKED\\n")
sys.stdout.flush()
`;

  const child = spawn('python3', ['-c', script, lockPath, authPath, payload], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.push(child);

  await new Promise<void>((resolve, reject) => {
    let out = '';
    const onData = (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (out.includes('LOCKED')) {
        child.stdout.off('data', onData);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.once('error', reject);
    child.once('exit', (code) => {
      if (!out.includes('LOCKED')) {
        reject(new Error(`Python lock holder exited early with ${String(code)}`));
      }
    });
  });

  return {
    release: async () => {
      const closed = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.stdin.write('go\n');
      child.stdin.end();
      await closed;
    },
  };
}

describe('ChatGptAuthStore and shared Hermes auth.lock', () => {
  it('blocks Digger refresh while Hermes holds auth.lock, then adopts Hermes-refreshed tokens without refreshing again', async () => {
    const expiringAccess = makeJwt({
      exp: NOW_SEC + 30,
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct_123' },
    });
    const hermesFreshAccess = makeJwt({
      exp: NOW_SEC + 3600,
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct_123' },
    });

    const profileDir = await makeProfile({
      version: 1,
      providers: {
        'openai-codex': {
          auth_mode: 'chatgpt',
          last_refresh: '2026-11-30T17:00:00Z',
          tokens: { access_token: expiringAccess, refresh_token: 'rt_old' },
        },
      },
    });

    const tokenServer = await startFakeHttpServer((_req, res) => {
      writeJsonResponse(res, 200, {
        access_token: 'should-never-be-called',
        refresh_token: 'rt_digger_should_not_mint',
      });
    });
    servers.push(tokenServer);

    // Hermes holds auth.lock and writes its rotated token pair just before releasing.
    const holder = await holdHermesAuthLock(profileDir, {
      version: 1,
      providers: {
        'openai-codex': {
          auth_mode: 'chatgpt',
          last_refresh: '2026-11-30T18:00:00Z',
          tokens: { access_token: hermesFreshAccess, refresh_token: 'rt_hermes_rotated' },
        },
      },
    });

    const store = new ChatGptAuthStore({
      profileDir,
      tokenUrl: `${tokenServer.baseUrl}/oauth/token`,
      lockWaitMs: 5_000,
      now: () => NOW_MS,
    });

    let settled = false;
    const resolvePromise = store.resolve().then((res) => {
      settled = true;
      return res;
    });

    // Verify Digger stays blocked while Python/Hermes holds auth.lock: an immediate non-blocking
    // check cannot acquire the lock and Digger's promise has not settled or hit the token server.
    await expect(withAuthStoreLock(profileDir, async () => undefined, { waitMs: 0 })).rejects.toMatchObject({
      code: 'busy',
    });
    expect(settled).toBe(false);
    expect(tokenServer.requests).toHaveLength(0);

    // Release Hermes's lock (after writing Hermes's freshly rotated tokens to auth.json).
    await holder.release();

    const resolved = await resolvePromise;
    expect(settled).toBe(true);
    expect(resolved.accessToken).toBe(hermesFreshAccess);
    expect(resolved.adoptedFromDisk).toBe(true);
    expect(resolved.refreshed).toBe(false);
    // Crucial: Digger NEVER called the OAuth refresh endpoint for a token Hermes just refreshed.
    expect(tokenServer.requests).toHaveLength(0);
  });

  it('refreshes an expiring token under auth.lock, writes atomically 0600, and syncs device_code pool aliases', async () => {
    const oldAccess = makeJwt({
      exp: NOW_SEC - 10,
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct_abc', chatgpt_data_residency: 'eu' },
    });
    const newAccess = makeJwt({
      exp: NOW_SEC + 7200,
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct_abc', chatgpt_data_residency: 'eu' },
    });

    const profileDir = await makeProfile({
      version: 1,
      providers: {
        'openai-codex': {
          auth_mode: 'chatgpt',
          last_refresh: '2026-11-30T16:00:00Z',
          tokens: { access_token: oldAccess, refresh_token: 'rt_1' },
        },
        other: { kept: true },
      },
      credential_pool: {
        'openai-codex': [
          { id: 'p1', source: 'device_code', access_token: oldAccess, refresh_token: 'rt_1' },
          { id: 'p2', source: 'manual:api_key', access_token: 'independent-key' },
        ],
      },
    });

    const tokenServer = await startFakeHttpServer((_req, res) => {
      writeJsonResponse(res, 200, { access_token: newAccess, refresh_token: 'rt_2' });
    });
    servers.push(tokenServer);

    const store = new ChatGptAuthStore({
      profileDir,
      tokenUrl: `${tokenServer.baseUrl}/oauth/token`,
      now: () => NOW_MS,
    });

    const resolved = await store.resolve();
    expect(resolved.accessToken).toBe(newAccess);
    expect(resolved.refreshed).toBe(true);
    expect(resolved.adoptedFromDisk).toBe(false);
    expect(tokenServer.requests).toHaveLength(1);
    expect(tokenServer.requests[0]?.rawBody).toContain('grant_type=refresh_token');
    expect(tokenServer.requests[0]?.rawBody).toContain('refresh_token=rt_1');

    const authPath = join(profileDir, AUTH_STORE_FILE);
    const info = await stat(authPath);
    expect(info.mode & 0o777).toBe(0o600);

    const persisted = JSON.parse(await readFile(authPath, 'utf8')) as {
      providers: {
        'openai-codex': { tokens: { access_token: string; refresh_token: string } };
        other: { kept: boolean };
      };
      credential_pool: {
        'openai-codex': Array<{ id: string; access_token: string; refresh_token?: string }>;
      };
    };
    expect(persisted.providers['openai-codex'].tokens).toEqual({
      access_token: newAccess,
      refresh_token: 'rt_2',
    });
    expect(persisted.providers.other).toEqual({ kept: true });
    expect(persisted.credential_pool['openai-codex'][0]?.access_token).toBe(newAccess);
    expect(persisted.credential_pool['openai-codex'][1]?.access_token).toBe('independent-key');

    expect(extractCodexAccountHeaders(newAccess)).toEqual({
      'ChatGPT-Account-ID': 'acct_abc',
      'x-openai-internal-codex-residency': 'eu',
    });
  });

  it('never refreshes on reactive 401 when auth.json already holds a fresher token written by Hermes', async () => {
    const staleAccess = makeJwt({ exp: NOW_SEC + 600 });
    const hermesNewAccess = makeJwt({ exp: NOW_SEC + 3600 });
    const profileDir = await makeProfile({
      version: 1,
      providers: {
        'openai-codex': {
          auth_mode: 'chatgpt',
          last_refresh: '2026-11-30T18:00:00Z',
          tokens: { access_token: hermesNewAccess, refresh_token: 'rt_new' },
        },
      },
    });

    const tokenServer = await startFakeHttpServer((_req, res) => {
      writeJsonResponse(res, 500, { error: 'should not be called' });
    });
    servers.push(tokenServer);

    const store = new ChatGptAuthStore({
      profileDir,
      tokenUrl: `${tokenServer.baseUrl}/oauth/token`,
      now: () => NOW_MS,
    });

    const resolved = await store.resolve({ forceRefresh: true, failedAccessToken: staleAccess });
    expect(resolved.accessToken).toBe(hermesNewAccess);
    expect(resolved.adoptedFromDisk).toBe(true);
    expect(resolved.refreshed).toBe(false);
    expect(tokenServer.requests).toHaveLength(0);
  });

  it('fails as busy when auth.lock stays held past lockWaitMs, and removes planted symlink/hardlink at auth.lock', async () => {
    const expiringAccess = makeJwt({ exp: NOW_SEC - 10 });
    const profileDir = await makeProfile({
      version: 1,
      providers: {
        'openai-codex': {
          tokens: { access_token: expiringAccess, refresh_token: 'rt_1' },
        },
      },
    });

    // Test planted symlink at auth.lock is replaced instead of followed.
    const victimPath = join(profileDir, 'victim.txt');
    await writeFile(victimPath, 'untouched', { mode: 0o600 });
    await symlink(victimPath, join(profileDir, AUTH_LOCK_FILE));
    await withAuthStoreLock(profileDir, async () => undefined, { waitMs: 500 });
    expect(await readFile(victimPath, 'utf8')).toBe('untouched');

    // Test hard link at auth.lock is unlinked and replaced with a single-link plain file.
    await rm(join(profileDir, AUTH_LOCK_FILE));
    await link(victimPath, join(profileDir, AUTH_LOCK_FILE));
    await withAuthStoreLock(profileDir, async () => undefined, { waitMs: 500 });
    const lockInfo = await stat(join(profileDir, AUTH_LOCK_FILE));
    expect(lockInfo.nlink).toBe(1);

    // Test timeout while held by Python/Hermes.
    const holder = await holdHermesAuthLock(profileDir);
    try {
      const store = new ChatGptAuthStore({
        profileDir,
        tokenUrl: 'http://127.0.0.1:1/never',
        lockWaitMs: 60,
        now: () => NOW_MS,
      });
      await expect(store.resolve()).rejects.toMatchObject({
        code: 'timeout',
        retryable: true,
      });
    } finally {
      await holder.release();
    }
  });

  it('falls back to lent/manual pool access tokens without attempting OAuth refresh and maps refresh failures', async () => {
    const profileDir = await makeProfile({
      credential_pool: {
        'openai-codex': [
          {
            id: 'lent01',
            auth_type: 'api_key',
            source: 'manual',
            access_token: 'lent-access-token',
            base_url: 'https://chatgpt.com/backend-api/codex',
          },
        ],
      },
    });

    const store = new ChatGptAuthStore({ profileDir, now: () => NOW_MS });
    const cred = await store.resolve();
    expect(cred).toMatchObject({
      accessToken: 'lent-access-token',
      refreshable: false,
      source: 'pool',
    });

    // Missing store -> logged_out / auth_revoked.
    const emptyDir = await mkdtemp(join(tmpdir(), 'digger-chatgpt-empty-'));
    dirs.push(emptyDir);
    const emptyStore = new ChatGptAuthStore({ profileDir: emptyDir, now: () => NOW_MS });
    try {
      await emptyStore.resolve();
      expect.unreachable('should fail');
    } catch (err) {
      expect(err).toBeInstanceOf(ModelTransportError);
      expect((err as ModelTransportError).code).toBe('logged_out');
      expect((err as ModelTransportError).credentialState).toBe('auth_revoked');
    }
  });

  it('keeps the rotated pair when Stop comes after the refresh was sent', async () => {
    const oldAccess = makeJwt({ exp: NOW_SEC - 10 });
    const newAccess = makeJwt({ exp: NOW_SEC + 7200 });
    const profileDir = await makeProfile({
      version: 1,
      providers: {
        'openai-codex': { auth_mode: 'chatgpt', tokens: { access_token: oldAccess, refresh_token: 'rt_1' } },
      },
    });
    const stop = new AbortController();
    let posts = 0;
    // OpenAI takes the request (and with it the single-use refresh token); Stop arrives before its answer does.
    const fetchImpl: typeof globalThis.fetch = async (_url, init) => {
      posts += 1;
      stop.abort();
      await Promise.resolve();
      if (init?.signal?.aborted) throw init.signal.reason ?? new Error('aborted');
      return new Response(JSON.stringify({ access_token: newAccess, refresh_token: 'rt_2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const store = new ChatGptAuthStore({ profileDir, fetch: fetchImpl, now: () => NOW_MS });

    const resolved = await store.resolve({ signal: stop.signal });
    expect(posts).toBe(1);
    expect(resolved).toMatchObject({ accessToken: newAccess, refreshed: true });
    const persisted = JSON.parse(await readFile(join(profileDir, AUTH_STORE_FILE), 'utf8')) as {
      providers: { 'openai-codex': { tokens: { access_token: string; refresh_token: string } } };
    };
    expect(persisted.providers['openai-codex'].tokens).toEqual({
      access_token: newAccess,
      refresh_token: 'rt_2',
    });
  });

  it('lets Stop end the wait for auth.lock without sending a refresh', async () => {
    const oldAccess = makeJwt({ exp: NOW_SEC - 10 });
    const profileDir = await makeProfile({
      version: 1,
      providers: {
        'openai-codex': { auth_mode: 'chatgpt', tokens: { access_token: oldAccess, refresh_token: 'rt_1' } },
      },
    });
    const hermes = await holdHermesAuthLock(profileDir);
    let posts = 0;
    const fetchImpl: typeof globalThis.fetch = async () => {
      posts += 1;
      return new Response('{}', { status: 500 });
    };
    const store = new ChatGptAuthStore({ profileDir, fetch: fetchImpl, now: () => NOW_MS });
    const stop = new AbortController();
    const pending = store.resolve({ signal: stop.signal });
    stop.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled', retryable: false });
    expect(posts).toBe(0);
    await hermes.release();
  });

  it('reads outside the sandbox only a plain auth.json: never a link, a second name or a FIFO', async () => {
    const token = makeJwt({ exp: NOW_SEC + 86_400 });
    const real = await makeProfile({
      version: 1,
      providers: { 'openai-codex': { tokens: { access_token: token, refresh_token: 'rt_1' } } },
    });
    const outside = (profileDir: string) =>
      new ChatGptAuthStore({ profileDir, noFollow: true, now: () => NOW_MS }).resolve();
    expect((await outside(real)).accessToken).toBe(token);

    const linked = await mkdtemp(join(tmpdir(), 'digger-chatgpt-auth-'));
    dirs.push(linked);
    await symlink(join(real, AUTH_STORE_FILE), join(linked, AUTH_STORE_FILE));
    // Inside a sandbox a link is followed as before; outside it, refused as no sign-in.
    expect(
      (await new ChatGptAuthStore({ profileDir: linked, now: () => NOW_MS }).resolve()).accessToken,
    ).toBe(token);
    await expect(outside(linked)).rejects.toMatchObject({
      code: 'logged_out',
      credentialState: 'auth_revoked',
    });

    const twoNames = await mkdtemp(join(tmpdir(), 'digger-chatgpt-auth-'));
    dirs.push(twoNames);
    await link(join(real, AUTH_STORE_FILE), join(twoNames, AUTH_STORE_FILE));
    await expect(outside(twoNames)).rejects.toMatchObject({ code: 'logged_out' });

    const fifo = await mkdtemp(join(tmpdir(), 'digger-chatgpt-auth-'));
    dirs.push(fifo);
    execFileSync('mkfifo', [join(fifo, AUTH_STORE_FILE)]);
    await expect(outside(fifo)).rejects.toMatchObject({ code: 'logged_out' });
  });
});
