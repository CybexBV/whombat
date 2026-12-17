/**
 * The owner's browser ADB session with the Link Gateway Pixel, through a real owner session against stand-ins of the
 * box's daemon: its control socket (`testing.ts`) and its browser socket, made when the test's arming callback runs
 * as the daemon makes it. Needs Postgres for who may use it: the owner, a member and their devices, the connection's
 * row and sealed code, and the pairing changing between arming and opening.
 */
import { mkdtempSync, unlinkSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CreateConnectionBody, LINK_GATEWAY_CATALOG_ID } from '@whombat/core';
import { ConsoleMessageDecoder, encodeConsoleMessages } from '@whombat/protocol/console';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { callTarget } from '../connections/call-target';
import { createConnection } from '../connections/connect';
import { emitConnectionLifecycle } from '../connections/lifecycle';
import type { ConnectionViewer } from '../connections/store';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections, principals } from '../db/schema/index';
import { forAssistant } from '../managed/acting-assistant';
import { STREAM_RESET } from '../managed/ports';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import {
  armLinkGatewayBrowser,
  closeLinkGatewayBrowser,
  LINK_GATEWAY_BROWSER_TEXT,
  type LinkGatewayBrowserLimits,
  linkGatewayBrowserBusy,
  linkGatewayBrowserTarget,
} from './browser';
import { exampleStatus, type FakeLinkGateway, startFakeLinkGateway } from './testing';

const DIR = mkdtempSync(join(tmpdir(), 'lgb-'));
const CONTROL = join(DIR, 'control.sock');
const BROWSER = join(DIR, 'browser.sock');
const CLI = join(DIR, 'adb.sock');
const CODE = '3f9a0c47b2e81d65a4c39e07d1f2b856';

const m = useManagedRuntime({ seed: true, env: { WHOMBAT_LINK_GATEWAY_SOCKET: CONTROL } });
const services = () => m.t.services;

let fake: FakeLinkGateway;
let cli: Server;
let cliConnections = 0;
let row: CatalogConnectionRow;
let owner: TestSessionClient;
let ownerEndpoint = '';
let mara: ConnectionViewer;

/** The daemon's browser socket for one arming: one connection, its byte, then whatever the test sends. */
interface Window {
  peer: Socket | null;
  up: Buffer[];
  connections: number;
  server: Server | null;
}
let windows: Window[] = [];

/** The arming callback as the daemon answers it: the browser socket appears, takes one connection and says `0x01`. */
function daemonArms(options: { silent?: boolean } = {}) {
  const calls: string[] = [];
  const arm = async (secret: string) => {
    calls.push(secret);
    const w: Window = { peer: null, up: [], connections: 0, server: null };
    windows.push(w);
    try {
      unlinkSync(BROWSER);
    } catch {
      // None left from an earlier window.
    }
    const server = createServer((peer) => {
      w.connections += 1;
      server.close();
      w.peer = peer;
      peer.on('error', () => {});
      peer.on('data', (c: Buffer) => w.up.push(c));
      if (!options.silent) peer.write(Buffer.from([1]));
    });
    w.server = server;
    await new Promise<void>((resolve) => server.listen(BROWSER, resolve));
    return { opened: true as const };
  };
  return { arm, calls };
}

const press = (viewer?: ConnectionViewer, endpointId?: string) => ({
  services: services(),
  row,
  ...(viewer ? { pressedBy: viewer } : {}),
  ...(endpointId ? { endpointId } : {}),
});

function newToken(): { token: string; target: string } {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
  return { token, target: linkGatewayBrowserTarget(token) };
}

async function arm(
  options: { endpointId?: string; limits?: Partial<LinkGatewayBrowserLimits>; silent?: boolean } = {},
) {
  const { token, target } = newToken();
  const daemon = daemonArms(options.silent ? { silent: true } : {});
  const armed = await armLinkGatewayBrowser(
    press(mara, options.endpointId),
    target,
    daemon.arm,
    options.limits ? { limits: options.limits } : {},
  );
  return { token, target, armed, daemon, window: windows.at(-1) as Window };
}

const spec = (sessionId: string, token: string) => ({
  kind: 'console' as const,
  burrow: 'burrow-hq',
  sessionId,
  token,
});

function messagesOf(c: TestSessionClient, stream: number): Buffer {
  const d = new ConsoleMessageDecoder();
  return Buffer.concat((c.streamData.get(stream) ?? []).flatMap((p) => d.push(p)));
}

async function until<T>(fn: () => T | undefined | null | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const gone = (w: Window) => until(() => w.peer && (w.peer.destroyed || w.peer.readableEnded));

/** The error an arming threw: its code, details and words. */
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: { code?: string; message?: string; extra?: { details?: { code?: string } } }) => ({
      code: e.code,
      details: e.extra?.details?.code,
      message: e.message,
    }),
  );

beforeAll(async () => {
  m.runtime.trust.ways = () => TEST_WAYS;
  fake = await startFakeLinkGateway(CONTROL);
  fake.pixelCode = CODE;
  cli = createServer((s) => {
    cliConnections += 1;
    s.destroy();
  });
  await new Promise<void>((resolve) => cli.listen(CLI, resolve));
  const [p] = await services().db.select().from(principals).where(eq(principals.id, IDS.mara));
  if (!p?.accountId) throw new Error('no Mara');
  mara = { accountId: p.accountId, burrowId: m.t.burrowId, principal: p };
  ({ row } = await createConnection(
    services(),
    mara,
    CreateConnectionBody.parse({ catalogId: LINK_GATEWAY_CATALOG_ID, secret: CODE }),
  ));
  const device = await m.enroll(IDS.mara);
  ownerEndpoint = device.endpointId;
  owner = await m.client(device);
  return async () => {
    await fake.close();
    await new Promise((r) => cli.close(r));
  };
});

beforeEach(() => {
  fake.adb = { enabled: true, state: 'ready', session: 'closed', remaining_s: 0 };
  fake.phone = 'ready';
  fake.raw = {};
  fake.lease = CODE;
  windows = [];
});

afterEach(async () => {
  closeLinkGatewayBrowser(services());
  for (const w of windows) {
    w.peer?.destroy();
    w.server?.close();
  }
  expect(cliConnections).toBe(0);
});

afterAll(() => closeLinkGatewayBrowser(services()));

describe('the owner’s browser ADB session', () => {
  it('requires the page pairing stamp even in the live owner session', async () => {
    const { target } = newToken();
    const result = await owner.request('things.action', {
      params: { burrow: 'burrow-hq', thing: `connection:${row.id}` },
      body: { action: 'adb_browser', target },
    });
    expect(result).toMatchObject({ t: 'error', code: 'conflict' });
    expect(fake.calls.some((c) => c.op === 'adb')).toBe(false);
  });

  it('binds a signed browser action to its opening session, even across two sessions of the same owner', async () => {
    const other = await m.client(await m.enroll(IDS.mara));
    for (const client of [other, owner]) {
      const { token, target } = newToken();
      await daemonArms().arm(CODE);
      fake.raw.adb = {
        status: 200,
        body: JSON.stringify({ adb: { ...fake.adb, session: 'waiting', remaining_s: 60 } }),
      };
      const request = await owner.request('things.action', {
        params: { burrow: 'burrow-hq', thing: `connection:${row.id}` },
        body: { action: 'adb_browser', target, pixelPairing: callTarget(row) },
      });
      expect(request).toMatchObject({ t: 'result', output: { changeId: expect.any(String) } });
      expect(JSON.stringify(request)).not.toContain(token);
      const { stream, answer } = await client.open(spec(`pixel-${target}`, token));
      if (client === owner) {
        expect(answer).toMatchObject({ t: 'opened', meta: { protocol: 'adb' } });
        client.frame({ type: 'reset', streamId: stream, code: STREAM_RESET.cancelled });
      } else {
        expect(answer).toMatchObject({ t: 'error', code: 'stream_refused' });
      }
      await gone(windows.at(-1) as Window);
      await until(() => !linkGatewayBrowserBusy(services()));
    }
  });

  it('won’t pass bytes if a browser tries its token before the signed record commits', async () => {
    const { token, target } = newToken();
    const daemon = daemonArms();
    let recorded = false;
    const grant = await armLinkGatewayBrowser(
      { ...press(mara), recorded: () => recorded },
      target,
      daemon.arm,
    );
    const ticket = spec(grant.sessionId, token);
    expect((await owner.open(ticket)).answer).toMatchObject({ t: 'error', code: 'stream_refused' });
    expect(windows.at(-1)?.up).toEqual([]);
    recorded = true;
    expect((await owner.open(ticket)).answer).toMatchObject({ t: 'opened' });
  });

  it('opens once for the owner, carries raw ADB both ways and never touches the CLI socket', async () => {
    const { token, target, armed, daemon, window } = await arm();
    expect(armed).toEqual({
      sessionId: `pixel-${target}`,
      expiresInS: 30,
      sessionS: 600,
      armed: { opened: true },
    });
    // The daemon was asked with this connection's code, and the server is already connected.
    expect(daemon.calls).toEqual([CODE]);
    expect(window.connections).toBe(1);
    expect(linkGatewayBrowserBusy(services())).toBe(true);

    const { stream, answer } = await owner.open(spec(armed.sessionId, token));
    expect(answer).toEqual({ t: 'opened', stream, meta: { kind: 'console', protocol: 'adb' } });
    const peer = window.peer as Socket;
    const binary = Buffer.from(Array.from({ length: 256 }, (_, i) => 255 - i));
    owner.write(stream, encodeConsoleMessages([Buffer.from('CNXN\0\0\0\x01'), binary]));
    await until(() => Buffer.concat(window.up).length === 8 + 256);
    expect(Buffer.concat(window.up)).toEqual(Buffer.concat([Buffer.from('CNXN\0\0\0\x01'), binary]));
    peer.write(binary);
    await until(() => messagesOf(owner, stream).length === 256);
    expect(messagesOf(owner, stream)).toEqual(binary);

    // The same ticket again is refused, and doesn't touch the open session.
    const again = await owner.open(spec(armed.sessionId, token));
    expect(again.answer).toMatchObject({
      t: 'error',
      code: 'stream_refused',
      details: { code: 'console_refused' },
    });
    expect(peer.destroyed).toBe(false);

    // Leaving closes the daemon's side and frees the slot.
    owner.frame({ type: 'reset', streamId: stream, code: STREAM_RESET.cancelled });
    await gone(window);
    await until(() => !linkGatewayBrowserBusy(services()));
  });

  it.each(['tiers', 'credential', 'removed'] as const)(
    'closes the live stream when this connection changes (%s)',
    async (type) => {
      const { token, armed, window } = await arm();
      expect((await owner.open(spec(armed.sessionId, token))).answer).toMatchObject({ t: 'opened' });
      await emitConnectionLifecycle(services(), { type, connectionId: 'another-connection' });
      expect(linkGatewayBrowserBusy(services())).toBe(true);
      await emitConnectionLifecycle(services(), { type, connectionId: row.id });
      await gone(window);
      expect(linkGatewayBrowserBusy(services())).toBe(false);
    },
  );

  it('ignores a wrong token or an injected id, and keeps the grant for the owner', async () => {
    const { token, armed, window } = await arm();
    const other = newToken();
    for (const [sessionId, t] of [
      [armed.sessionId, other.token],
      [`pixel-${other.target}`, other.token],
      ['pixel-../../adb.sock', token],
      [`${armed.sessionId}\n`, token],
      [armed.sessionId, token.toUpperCase()],
    ] as const) {
      const { answer } = await owner.open(spec(sessionId, t));
      // Never sent to the hosts service: refused as a browser console.
      expect(answer, sessionId).toMatchObject({
        t: 'error',
        code: 'stream_refused',
        details: { code: 'console_refused' },
      });
    }
    expect(window.peer?.destroyed).toBe(false);
    const { answer } = await owner.open(spec(armed.sessionId, token));
    expect(answer).toMatchObject({ t: 'opened' });
  });

  it('is never opened by a member, and a member can’t arm it', async () => {
    const { token, armed, window } = await arm();
    const invited = (await owner.request('members.invite', {
      name: 'Noor',
      access: 'talk',
      role: 'admin',
    })) as unknown as {
      t: string;
      output?: { secret: string };
    };
    expect(invited).toMatchObject({ t: 'result' });
    const memberDevice = await m.client(testIdentity());
    const joined = (await memberDevice.request('enroll.invite.accept', {
      secret: invited.output?.secret,
      name: 'Noor',
      endpoint: { label: 'Noor’s phone', platform: 'web' },
    })) as unknown as { output: { accountId: string } };
    const { answer } = await memberDevice.open(spec(armed.sessionId, token));
    expect(answer).toMatchObject({ t: 'error', code: 'stream_refused' });
    expect(answer).not.toMatchObject({ t: 'opened' });
    expect(window.peer?.destroyed).toBe(false);

    // Arming as the member, even with the owner's grant gone, is refused before the daemon is asked.
    closeLinkGatewayBrowser(services());
    const [member] = await services()
      .db.select()
      .from(principals)
      .where(eq(principals.accountId, joined.output.accountId));
    if (!member) throw new Error('no member');
    const daemon = daemonArms();
    const viewer = { accountId: joined.output.accountId, burrowId: m.t.burrowId, principal: member };
    expect(await refusal(armLinkGatewayBrowser(press(viewer), newToken().target, daemon.arm))).toMatchObject({
      code: 'not_allowed',
      details: 'owner_only',
    });
    expect(daemon.calls).toEqual([]);
  });

  it('refuses the assistant, a missing press and a malformed target before the daemon is asked', async () => {
    const daemon = daemonArms();
    const { target } = newToken();
    const asAssistant = forAssistant(IDS.dusty, () => armLinkGatewayBrowser(press(mara), target, daemon.arm));
    expect(await refusal(asAssistant)).toMatchObject({ code: 'not_allowed', details: 'owner_only' });
    expect(await refusal(armLinkGatewayBrowser(press(), target, daemon.arm))).toMatchObject({
      code: 'not_allowed',
    });
    // Another person's viewer, borrowing the owner's account.
    const pretend = { ...mara, principal: { ...mara.principal, id: IDS.dusty } };
    expect(await refusal(armLinkGatewayBrowser(press(pretend), target, daemon.arm))).toMatchObject({
      code: 'not_allowed',
    });
    for (const bad of [target.toUpperCase(), target.slice(1), `${target}0`, '../adb.sock', 42, null])
      expect(await refusal(armLinkGatewayBrowser(press(mara), bad, daemon.arm)), String(bad)).toMatchObject({
        code: 'bad_request',
      });
    expect(daemon.calls).toEqual([]);
    expect(linkGatewayBrowserBusy(services())).toBe(false);
  });

  it('asks for a fresh, safe reading first and fails closed', async () => {
    const daemon = daemonArms();
    const t = LINK_GATEWAY_BROWSER_TEXT;
    const tryArm = () => refusal(armLinkGatewayBrowser(press(mara), newToken().target, daemon.arm));
    fake.phone = 'unreachable';
    expect(await tryArm()).toMatchObject({ code: 'conflict', message: t.stale });
    fake.phone = 'ready';
    const status = exampleStatus();
    const report = status.phone.report as NonNullable<typeof status.phone.report>;
    fake.raw.status = {
      status: 200,
      body: JSON.stringify({
        ...status,
        adb: fake.adb,
        phone: { ...status.phone, report: { ...report, link: { ...report.link, line: 'call' } } },
      }),
    };
    expect(await tryArm()).toMatchObject({ code: 'conflict', message: t.notIdle });
    fake.raw = {};
    fake.adb = null;
    expect(await tryArm()).toMatchObject({ code: 'conflict', message: t.blocked });
    fake.adb = { enabled: true, state: 'ready', session: 'connected', remaining_s: 300 };
    expect(await tryArm()).toMatchObject({ code: 'conflict', message: t.busy });
    fake.lease = null;
    fake.adb = { enabled: true, state: 'ready', session: 'closed', remaining_s: 0 };
    expect(await tryArm()).toMatchObject({ code: 'conflict', message: t.stale });
    expect(daemon.calls).toEqual([]);
    expect(linkGatewayBrowserBusy(services())).toBe(false);
  });

  it('holds one grant at a time and gives the slot back when arming fails', async () => {
    const first = await arm();
    const daemon = daemonArms();
    expect(await refusal(armLinkGatewayBrowser(press(mara), newToken().target, daemon.arm))).toMatchObject({
      code: 'conflict',
      message: LINK_GATEWAY_BROWSER_TEXT.busy,
    });
    expect(daemon.calls).toEqual([]);
    closeLinkGatewayBrowser(services());
    await gone(first.window);

    // The daemon refusing: its error passes through, nothing is connected.
    const failing = armLinkGatewayBrowser(press(mara), newToken().target, async () => {
      throw new Error('daemon said no');
    });
    expect(await refusal(failing)).toMatchObject({ message: 'daemon said no' });
    expect(linkGatewayBrowserBusy(services())).toBe(false);

    // A daemon that never sends its byte.
    const silent = refusal(arm({ silent: true, limits: { ackMs: 300 } }));
    expect(await silent).toMatchObject({ code: 'conflict', message: LINK_GATEWAY_BROWSER_TEXT.noAnswer });
    expect(linkGatewayBrowserBusy(services())).toBe(false);
    await gone(windows.at(-1) as Window);
  });

  it('closes a grant nobody opened, and only its own', async () => {
    const unused = await arm({ limits: { ticketMs: 200 } });
    await gone(unused.window);
    expect(linkGatewayBrowserBusy(services())).toBe(false);
    const late = await owner.open(spec(unused.armed.sessionId, unused.token));
    expect(late.answer).toMatchObject({ t: 'error', details: { code: 'console_refused' } });

    // The daemon ending a grant early frees it; its timer must not close the next one.
    const early = await arm({ limits: { ticketMs: 300 } });
    early.window.peer?.destroy();
    await until(() => !linkGatewayBrowserBusy(services()));
    const next = await arm();
    await new Promise((r) => setTimeout(r, 450));
    expect(next.window.peer?.destroyed).toBe(false);
    const { answer } = await owner.open(spec(next.armed.sessionId, next.token));
    expect(answer).toMatchObject({ t: 'opened' });
  });

  it('opens only on the device that pressed, when the press named it', async () => {
    const other = await m.client(await m.enroll(IDS.mara));
    const named = await arm({ endpointId: ownerEndpoint });
    const elsewhere = await other.open(spec(named.armed.sessionId, named.token));
    expect(elsewhere.answer).toMatchObject({ t: 'error', details: { code: 'console_refused' } });
    // A matching ticket on the wrong device is used up: the grant closes.
    await gone(named.window);
    expect(linkGatewayBrowserBusy(services())).toBe(false);

    const again = await arm({ endpointId: ownerEndpoint });
    const { answer } = await owner.open(spec(again.armed.sessionId, again.token));
    expect(answer).toMatchObject({ t: 'opened' });
  });

  it('refuses when the pairing changed or its lease went after arming', async () => {
    const changed = await arm();
    await services()
      .db.update(catalogConnections)
      .set({ credentialVersion: sql`${catalogConnections.credentialVersion} + 1` })
      .where(eq(catalogConnections.id, row.id));
    try {
      const { answer } = await owner.open(spec(changed.armed.sessionId, changed.token));
      expect(answer).toMatchObject({ t: 'error', details: { code: 'console_refused' } });
      await gone(changed.window);
    } finally {
      await services()
        .db.update(catalogConnections)
        .set({ credentialVersion: sql`${catalogConnections.credentialVersion} - 1` })
        .where(eq(catalogConnections.id, row.id));
    }

    const leaseGone = await arm();
    fake.lease = null;
    const { answer } = await owner.open(spec(leaseGone.armed.sessionId, leaseGone.token));
    expect(answer).toMatchObject({ t: 'error', details: { code: 'console_refused' } });
    await gone(leaseGone.window);
    expect(linkGatewayBrowserBusy(services())).toBe(false);
  });
});
