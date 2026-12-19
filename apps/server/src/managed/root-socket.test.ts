/**
 * The runtime's root socket over a real unix socket: only its own user and root may open it, and it answers JSON for
 * the paths it has and nothing else. What its finance paths do is in `finance/mail/trial.int.test.ts` and
 * `finance/bank-link.int.test.ts`.
 */
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Services } from '../services';
import { type OwnAddressService, setOwnAddressFor } from './own-address/state';
import { RootSocket } from './root-socket';
import { SessionRouteCounts, setSessionRouteCountsFor } from './session/route-counts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Enough of the services for paths that never reach the database. */
const services = {
  clock: () => new Date(),
  log: { info() {}, warn() {}, error() {} },
  config: { WHOMBAT_APP_URL: 'https://app.whombat.com' },
} as unknown as Services;

async function open(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'wb-root-'));
  const path = join(dir, 'root.sock');
  const socket = new RootSocket(services);
  await socket.listen(path);
  cleanups.push(async () => {
    await socket.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return path;
}

function ask(socketPath: string, method: string, path: string, body?: string) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const req = request({ socketPath, method, path }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }),
      );
    });
    req.on('error', reject);
    req.end(body);
  });
}

describe('the root socket', () => {
  it('opens only to the runtime’s own user and root', async () => {
    const path = await open();
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('answers its own paths in JSON and refuses everything else', async () => {
    const path = await open();
    expect(await ask(path, 'GET', '/finance/mail-trials')).toEqual({ status: 200, body: { trials: [] } });
    expect((await ask(path, 'GET', '/finance/mail-trials/fmt_nobody')).status).toBe(404);
    expect((await ask(path, 'POST', '/finance/mail-trials', '{"like":"fmt_nobody"}')).status).toBe(404);
    expect((await ask(path, 'POST', '/finance/bank-links')).status).toBe(405);
    expect((await ask(path, 'PUT', '/finance/bank-links/pilot')).status).toBe(405);
    expect((await ask(path, 'POST', '/finance/bank-links/pilot', '{"on":"yes"}')).status).toBe(400);
    expect((await ask(path, 'GET', '/finance/bank-links/other')).status).toBe(404);
    expect((await ask(path, 'POST', '/finance/mail-trials', '{not json')).status).toBe(400);
    expect((await ask(path, 'POST', '/finance/mail-trials', '{"connectionId":1}')).status).toBe(400);
    expect((await ask(path, 'DELETE', '/finance/mail-trials')).status).toBe(405);
    expect((await ask(path, 'POST', '/finance/todo')).status).toBe(405);
    expect((await ask(path, 'GET', '/finance/todo?group=later')).status).toBe(400);
    expect((await ask(path, 'POST', '/chat/threads/msg_123')).status).toBe(405);
    expect((await ask(path, 'GET', '/chat/threads/not-a-msg')).status).toBe(400);
    expect((await ask(path, 'GET', '/chat/other')).status).toBe(404);
    expect((await ask(path, 'POST', '/trackers/findings')).status).toBe(405);
    expect((await ask(path, 'GET', '/trackers/findings')).status).toBe(400);
    expect((await ask(path, 'GET', '/trackers/findings?connectionId=bad')).status).toBe(400);
    expect((await ask(path, 'GET', '/trackers/other')).status).toBe(404);
    expect((await ask(path, 'GET', '/automations/plans')).status).toBe(405);
    expect((await ask(path, 'POST', '/automations/plans', '{}')).status).toBe(400);
    expect(
      (await ask(path, 'POST', '/automations/plans', '{"recipe":{},"conversationId":"bad"}')).status,
    ).toBe(400);
    expect((await ask(path, 'POST', '/automations/other')).status).toBe(404);
    expect((await ask(path, 'POST', '/feedback/integrations')).status).toBe(405);
    expect((await ask(path, 'GET', '/feedback/integrations/not-an-id')).status).toBe(400);
    expect((await ask(path, 'PUT', '/feedback/integrations/fbi_lumio')).status).toBe(405);
    expect((await ask(path, 'POST', '/feedback/reports')).status).toBe(405);
    expect((await ask(path, 'GET', '/feedback/reports?integrationId=bad')).status).toBe(400);
    expect((await ask(path, 'GET', '/feedback/reports?limit=500')).status).toBe(400);
    expect((await ask(path, 'GET', '/feedback/reports?reporter=ada')).status).toBe(400);
    expect((await ask(path, 'POST', '/feedback/reports/not-an-id/handoff', '{}')).status).toBe(400);
    expect((await ask(path, 'GET', '/feedback/reports/fbr_one/handoff')).status).toBe(405);
    expect((await ask(path, 'POST', '/feedback/reports/fbr_one/handoff', '{"note":5}')).status).toBe(400);
    expect((await ask(path, 'POST', '/feedback/reports/fbr_one/redact', '{}')).status).toBe(404);
    expect((await ask(path, 'GET', '/feedback/other')).status).toBe(404);
    expect((await ask(path, 'GET', '/vault/items')).status).toBe(404);
  });

  it('says how many sessions opened per way in, without anything about who', async () => {
    const path = await open();
    expect((await ask(path, 'GET', '/sessions/routes')).status).toBe(404);
    const counts = new SessionRouteCounts({ info() {} });
    counts.opened('open', { platform: 'web', build: '3.359.0' });
    setSessionRouteCountsFor(services, counts);
    const got = await ask(path, 'GET', '/sessions/routes');
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ today: { routes: { open: 1, door: 0 } }, lastDay: null });
    expect((await ask(path, 'POST', '/sessions/routes')).status).toBe(405);
  });

  it('closes and opens the old address as the owner would, and says how it is', async () => {
    const path = await open();
    expect((await ask(path, 'GET', '/own-address')).status).toBe(404);
    let closed = false;
    let decided: 'owner' | null = null;
    const own = {
      hasAddress: () => true,
      setClosed: async (next: boolean) => {
        closed = next;
        decided = 'owner';
      },
      summary: async () => ({ host: 'linden.whombat.app', closed, onlyHere: 1 }),
      autoCloseStatus: async () =>
        decided ? { state: 'decided', by: decided } : { state: 'waiting', waitingFor: 1 },
    };
    setOwnAddressFor(services, own as unknown as OwnAddressService);
    expect((await ask(path, 'GET', '/own-address')).body).toMatchObject({
      ownAddress: { closed: false },
      appOrigin: 'https://app.whombat.com',
      autoClose: { state: 'waiting', waitingFor: 1 },
    });
    const shut = await ask(path, 'POST', '/own-address', '{"closed":true}');
    expect(shut.status).toBe(200);
    expect(shut.body).toMatchObject({
      ownAddress: { host: 'linden.whombat.app', closed: true, onlyHere: 1 },
      appOrigin: 'https://app.whombat.com',
      autoClose: { state: 'decided', by: 'owner' },
    });
    expect((await ask(path, 'POST', '/own-address', '{"closed":"yes"}')).status).toBe(400);
    expect((await ask(path, 'DELETE', '/own-address')).status).toBe(405);
  });
});
