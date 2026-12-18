/**
 * The open route on the box's relay client (docs/decisions/open-route.md): `open` is declared only while the box's own
 * ticket carries its PeerId and the door takes open streams; a ticket that stops carrying it un-declares them and ends
 * those joined a moment later, so the answer to the change still goes out on them; an open stream (by `incoming` or a standby `ready`) spends the door's `web` budget and reaches the door
 * with its class, address and page origin; anything else is refused. Against a small relay of its own.
 */
import { createServer, type Server } from 'node:http';
import type { ByteStream } from '@whombat/secure-channel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type WebSocket from 'ws';
import { WebSocketServer } from 'ws';
import { silentBoxLinkLogger } from '../types';
import {
  type AdmissionTicket,
  endAfterGrace,
  RelayClient,
  type RelayDoorPort,
  type RelayOpenStream,
  ticketPeerId,
} from './index';

const PEER = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';
const OTHER = '12D3KooWACa6VJfb1zWBv7pi2NstUM7jKxK6wYS4x47gm4GvctK8';

function fakeJwt(claims: Record<string, unknown>): string {
  const head = Buffer.from(JSON.stringify({ alg: 'EdDSA' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${head}.${body}.sig`;
}

class MiniRelay {
  server: Server = createServer();
  wss = new WebSocketServer({ server: this.server, path: '/v1/connect' });
  controls: WebSocket[] = [];
  standbys: WebSocket[] = [];
  dataClasses: string[] = [];
  refused: string[] = [];
  renews: string[] = [];
  lease: number | null = null;
  standbyMax: number | null = null;
  holdReady = new Set<string>();
  private readonly hellos = new Map<WebSocket, Record<string, unknown>>();
  private readonly data = new Map<string, WebSocket>();
  private readonly dataWaiters = new Map<string, (ws: WebSocket) => void>();

  constructor() {
    this.wss.on('connection', (ws) => {
      ws.once('message', (raw) => {
        const hello = JSON.parse(raw.toString()) as Record<string, unknown>;
        this.hellos.set(ws, hello);
        const welcome = { t: 'welcome', v: 1, heartbeatMs: 20000, maxMessage: 262144 };
        if (hello.standby === true) {
          this.standbys.push(ws);
          ws.send(JSON.stringify({ ...welcome, conn: 'conn-standby' }));
          return;
        }
        if (typeof hello.session === 'string') {
          this.dataClasses.push(String(hello.class));
          this.data.set(hello.session, ws);
          this.dataWaiters.get(hello.session)?.(ws);
          this.dataWaiters.delete(hello.session);
          ws.send(JSON.stringify({ ...welcome, conn: 'conn-data' }));
          if (!this.holdReady.has(hello.session)) ws.send(JSON.stringify({ t: 'ready' }));
          return;
        }
        this.controls.push(ws);
        ws.on('message', (m) => {
          const msg = JSON.parse(m.toString()) as { t?: string; session?: string; ticket?: string };
          if (msg.t === 'refuse' && msg.session) this.refused.push(msg.session);
          if (msg.t === 'renew' && msg.ticket) {
            this.renews.push(msg.ticket);
            ws.send(JSON.stringify({ t: 'renewed', lease: { renewWithinS: this.lease ?? 300 } }));
          }
        });
        ws.send(
          JSON.stringify({
            ...welcome,
            conn: 'conn-ctl',
            ...(this.lease === null ? {} : { lease: { renewWithinS: this.lease } }),
            ...(this.standbyMax === null ? {} : { standby: { max: this.standbyMax } }),
          }),
        );
      });
    });
  }

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = this.server.address();
    return `ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/v1/connect`;
  }

  /** What the newest control connection declared. */
  accepts(): unknown {
    return this.hellos.get(this.controls.at(-1) as WebSocket)?.accepts;
  }

  helloOf(ws: WebSocket): Record<string, unknown> | undefined {
    return this.hellos.get(ws);
  }

  send(message: unknown): void {
    this.controls.at(-1)?.send(JSON.stringify(message));
  }

  dataOf(session: string): WebSocket | undefined {
    return this.data.get(session);
  }

  waitData(session: string): Promise<WebSocket> {
    const existing = this.data.get(session);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => this.dataWaiters.set(session, resolve));
  }

  async close(): Promise<void> {
    for (const ws of this.wss.clients) ws.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

async function waitFor(check: () => boolean, timeoutMs = 4_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out waiting');
}

/** A door that takes open streams for `PEER` while `on`, within `budget` web streams, and keeps what it was handed. */
function door(budget = 4) {
  const got: { stream: ByteStream; open: RelayOpenStream }[] = [];
  const admitted: string[] = [];
  const state = { on: true, open: 0 };
  const port: RelayDoorPort = {
    accepts: () => [],
    admit: (cls, src) => {
      admitted.push(`${cls} ${src}`);
      if (state.open >= budget) return null;
      state.open += 1;
      let done = false;
      return () => {
        if (!done) state.open -= 1;
        done = true;
      };
    },
    onStream: () => {},
    takesOpen: (pid) => state.on && pid === PEER,
    onOpenStream: (stream, open) => got.push({ stream, open }),
  };
  return { port, got, admitted, state };
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/**
 * A relay and a client whose manager hands tickets carrying `claims()` (read at each ticket). Open streams joined end
 * `openEndAfterMs` after they were withdrawn: short here, unless a test looks at the wait.
 */
async function start(
  port: RelayDoorPort | undefined,
  claims: () => Record<string, unknown>,
  setup: (relay: MiniRelay) => void = () => {},
  openEndAfterMs = 20,
) {
  const relay = new MiniRelay();
  setup(relay);
  const url = await relay.listen();
  cleanups.push(() => relay.close());
  let n = 0;
  const manager = {
    ticket: async (): Promise<AdmissionTicket> => ({
      ticket: fakeJwt({ ...claims(), n: ++n }),
      relayUrl: url,
      worker: 'w1',
      expiresAt: new Date(Date.now() + 600_000 + n * 1000).toISOString(),
    }),
  };
  const client = new RelayClient({
    manager,
    log: silentBoxLinkLogger,
    accept: () => true,
    onStream: () => {},
    ...(port ? { door: port } : {}),
    backoff: { baseMs: 5, maxMs: 20 },
    ticketWarmAheadMs: 0,
    renewAheadMs: 0,
    openEndAfterMs,
  });
  cleanups.push(() => client.stop());
  client.start();
  await waitFor(() => client.status === 'connected');
  return { relay, client };
}

describe('declaring open streams', () => {
  it('only while the ticket carries the box’s own PeerId and the door takes them', async () => {
    const d = door();
    let claims: Record<string, unknown> = {};
    const { relay, client } = await start(d.port, () => claims);
    expect(relay.accepts()).toBeUndefined();
    expect(client.declaresOpen()).toBe(false);

    // Control's switch comes on: the next ticket carries `pid`, and a new hello declares `open`.
    claims = { pid: PEER };
    await client.refresh(true);
    await waitFor(() => relay.controls.length === 2 && client.status === 'connected');
    expect(relay.accepts()).toEqual(['open']);
    expect(client.declaresOpen()).toBe(true);
    // A development relay on ws:// is named to nobody.
    expect(client.openRelayUrl()).toBeNull();

    // The person stops letting visitors in from anywhere: the box declares anew, without them.
    d.state.on = false;
    await client.refresh();
    await waitFor(() => relay.controls.length === 3 && client.status === 'connected');
    expect(relay.accepts()).toBeUndefined();
    expect(client.declaresOpen()).toBe(false);
  });

  it('never for a ticket that names another box', async () => {
    const { relay, client } = await start(door().port, () => ({ pid: OTHER }));
    expect(relay.accepts()).toBeUndefined();
    expect(client.declaresOpen()).toBe(false);
  });

  it('never without a door that takes them', async () => {
    const { relay, client } = await start(undefined, () => ({ pid: PEER }));
    expect(relay.accepts()).toBeUndefined();
    expect(client.declaresOpen()).toBe(false);
    const { onOpenStream: _, ...noListener } = door().port;
    const other = await start(noListener, () => ({ pid: PEER }));
    expect(other.relay.accepts()).toBeUndefined();
  });

  it('un-declares when a renewal’s ticket drops the PeerId, and ends the open streams joined', async () => {
    const d = door();
    let claims: Record<string, unknown> = { pid: PEER };
    const { relay, client } = await start(
      d.port,
      () => claims,
      (r) => {
        r.lease = 1;
      },
    );
    expect(relay.accepts()).toEqual(['open']);
    relay.send({
      t: 'incoming',
      session: 'sess-open0001',
      class: 'interactive',
      src: '203.0.113.7',
      open: true,
    });
    await waitFor(() => d.got.length === 1);
    const joined = relay.dataOf('sess-open0001') as WebSocket;
    const ended = new Promise<number>((resolve) => joined.once('close', (code) => resolve(code)));

    claims = {};
    await waitFor(() => relay.controls.length === 2 && client.status === 'connected');
    expect(relay.accepts()).toBeUndefined();
    expect(client.declaresOpen()).toBe(false);
    expect(await ended).toBe(4404);
    await waitFor(() => d.state.open === 0);
  });

  it('ends the open streams joined when reach turns off while it reconnects without a ticket', async () => {
    const d = door();
    let manager = true;
    const { relay, client } = await start(d.port, () => {
      if (!manager) throw new Error('manager away');
      return { pid: PEER };
    });
    relay.send({
      t: 'incoming',
      session: 'sess-away0001',
      class: 'interactive',
      src: '203.0.113.8',
      open: true,
    });
    await waitFor(() => d.got.length === 1);
    const joined = relay.dataOf('sess-away0001') as WebSocket;
    let code: number | null = null;
    joined.once('close', (c) => {
      code = c;
    });

    // The relay refuses the ticket and the manager can't hand a new one: no ticket is at hand.
    manager = false;
    relay.controls.at(-1)?.close(4401, 'bad ticket');
    await waitFor(() => client.status !== 'connected');
    await client.refresh();
    expect(code).toBeNull();

    d.state.on = false;
    await client.refresh();
    await waitFor(() => code !== null);
    expect(code).toBe(4404);
    await waitFor(() => d.state.open === 0);
  });

  it('closes an in-flight open dial with 4404 on ready and releases its door slot when reach turns off', async () => {
    const d = door();
    const { relay, client } = await start(d.port, () => ({ pid: PEER }));
    relay.holdReady.add('sess-flight01');
    const dialing = relay.waitData('sess-flight01');
    relay.send({
      t: 'incoming',
      session: 'sess-flight01',
      class: 'interactive',
      src: '203.0.113.10',
      open: true,
    });
    const data = await dialing;
    expect(d.state.open).toBe(1);
    expect(d.got).toHaveLength(0);

    // Reach turns off while the data dial is waiting for ready.
    d.state.on = false;
    await client.refresh();
    await waitFor(() => relay.controls.length === 2 && client.status === 'connected');
    expect(relay.accepts()).toBeUndefined();

    const closed = new Promise<number>((resolve) => data.once('close', (code) => resolve(code)));
    data.send(JSON.stringify({ t: 'ready' }));
    expect(await closed).toBe(4404);
    expect(d.state.open).toBe(0);
    expect(d.got).toHaveLength(0);
    expect(client.stats.openStreams).toBe(0);
    expect(client.stats.openRefused).toBe(1);
  });

  it('closes an in-flight open dial with 4404 on ready and releases its door slot when renewal drops pid', async () => {
    const d = door();
    let claims: Record<string, unknown> = { pid: PEER };
    const { relay, client } = await start(
      d.port,
      () => claims,
      (r) => {
        r.lease = 1;
      },
    );
    relay.holdReady.add('sess-flight02');
    const dialing = relay.waitData('sess-flight02');
    relay.send({
      t: 'incoming',
      session: 'sess-flight02',
      class: 'interactive',
      src: '203.0.113.11',
      open: true,
    });
    const data = await dialing;
    expect(d.state.open).toBe(1);
    expect(d.got).toHaveLength(0);

    // Renewal fetches a ticket without pid while the data dial is in flight (door.takesOpen stays true).
    claims = {};
    await waitFor(() => relay.controls.length === 2 && client.status === 'connected');
    expect(relay.accepts()).toBeUndefined();

    const closed = new Promise<number>((resolve) => data.once('close', (code) => resolve(code)));
    data.send(JSON.stringify({ t: 'ready' }));
    expect(await closed).toBe(4404);
    expect(d.state.open).toBe(0);
    expect(d.got).toHaveLength(0);
    expect(client.stats.openStreams).toBe(0);
    expect(client.stats.openRefused).toBe(1);
  });
});

describe('open streams joined when the box stops taking them', () => {
  it('carry the answer to that change for a moment, then end with 4404; new ones are refused at once', async () => {
    const d = door();
    // Long enough for the answer below to go out on any machine; the stream's end is waited for, never slept on.
    const { relay, client } = await start(d.port, () => ({ pid: PEER }), undefined, 1_000);
    relay.send({
      t: 'incoming',
      session: 'sess-owner001',
      class: 'interactive',
      src: '203.0.113.9',
      open: true,
    });
    await waitFor(() => d.got.length === 1);
    const joined = relay.dataOf('sess-owner001') as WebSocket;
    let code: number | null = null;
    const ended = new Promise<number>((resolve) =>
      joined.once('close', (c) => {
        code = c;
        resolve(c);
      }),
    );

    // The owner turns Open from anywhere off over this very stream.
    d.state.on = false;
    await client.refresh();
    const answer = new Promise<string>((resolve) => joined.once('message', (m) => resolve(String(m))));
    d.got[0]?.stream.write(Buffer.from('reach.set answered'));
    expect(await answer).toBe('reach.set answered');
    expect(code).toBeNull();

    // A new visitor isn't let in meanwhile: the box declared anew without `open`.
    await waitFor(() => relay.controls.length === 2 && client.status === 'connected');
    expect(relay.accepts()).toBeUndefined();
    relay.send({
      t: 'incoming',
      session: 'sess-late0001',
      class: 'interactive',
      src: '203.0.113.10',
      open: true,
    });
    await waitFor(() => relay.refused.includes('sess-late0001'));

    expect(await ended).toBe(4404);
    await waitFor(() => d.state.open === 0);
  });

  it('end only when the box still doesn’t take them once the wait is over', () => {
    vi.useFakeTimers();
    try {
      let wanted = false;
      let ends = 0;
      const end = endAfterGrace({
        wanted: () => wanted,
        end: () => {
          ends += 1;
        },
        delayMs: 2_500,
      });
      end.soon();
      // A second withdrawal during the wait doesn't start another one.
      vi.advanceTimersByTime(2_000);
      end.soon();
      vi.advanceTimersByTime(499);
      expect(ends).toBe(0);
      vi.advanceTimersByTime(1);
      expect(ends).toBe(1);

      // Taken again within the wait: nothing ends, whether the owner turns it back on or the box declares it again.
      end.soon();
      wanted = true;
      vi.advanceTimersByTime(2_500);
      expect(ends).toBe(1);
      wanted = false;
      end.soon();
      end.cancel();
      vi.advanceTimersByTime(2_500);
      expect(ends).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('an open stream', () => {
  it('spends the door’s web budget and reaches the door with its class, address and page origin', async () => {
    const d = door();
    const { relay, client } = await start(d.port, () => ({ pid: PEER }));
    relay.send({
      t: 'incoming',
      session: 'sess-open0002',
      class: 'bulk',
      src: '2001:db8::7',
      open: true,
      origin: 'https://app.whombat.com',
    });
    relay.send({
      t: 'incoming',
      session: 'sess-open0003',
      class: 'interactive',
      src: '203.0.113.8',
      open: true,
    });
    await waitFor(() => d.got.length === 2);
    expect(d.admitted).toEqual(['web 2001:db8::7', 'web 203.0.113.8']);
    expect(relay.dataClasses).toEqual(['bulk', 'interactive']);
    const byClass = Object.fromEntries(d.got.map((g) => [g.open.class, g.open]));
    expect(byClass.bulk).toMatchObject({ src: '2001:db8::7', origin: 'https://app.whombat.com' });
    expect(byClass.interactive).toMatchObject({ src: '203.0.113.8', origin: null });
    expect(client.stats.openStreams).toBe(2);

    // Its bytes are the session's, both ways.
    const first = d.got.find((g) => g.open.class === 'bulk') as { stream: ByteStream };
    const data = relay.dataOf('sess-open0002') as WebSocket;
    data.send(Buffer.from('noise one'), { binary: true });
    expect(Buffer.from((await first.stream.read()) as Uint8Array).toString()).toBe('noise one');

    // Refused by the runtime: the client hears why, and the slot goes back.
    const closed = new Promise<number>((resolve) => data.once('close', (code) => resolve(code)));
    byClass.bulk?.refuse('origin');
    expect(await closed).toBe(4403);
    await waitFor(() => d.state.open === 1);
  });

  it('is refused over the budget, undeclared, without an address, or with members that don’t go together', async () => {
    const d = door(1);
    const { relay, client } = await start(d.port, () => ({ pid: PEER }));
    const open = (session: string, extra: Record<string, unknown> = {}) =>
      relay.send({ t: 'incoming', session, class: 'interactive', src: '203.0.113.9', open: true, ...extra });
    open('sess-open0004');
    await waitFor(() => d.got.length === 1);
    open('sess-open0005');
    open('sess-open0006', { src: undefined });
    open('sess-open0007', { src: ':::' });
    relay.send({
      t: 'incoming',
      session: 'sess-open0008',
      class: 'interactive',
      origin: 'https://app.whombat.com',
    });
    await waitFor(() => relay.refused.length === 4);
    expect(relay.refused).toEqual(['sess-open0005', 'sess-open0006', 'sess-open0007', 'sess-open0008']);
    expect(relay.controls).toHaveLength(1);
    expect(client.stats.openRefused).toBe(3);

    // The person stops letting visitors in: the next one is refused before the box redeclares.
    d.state.on = false;
    d.got[0]?.open.refuse('busy');
    await waitFor(() => d.state.open === 0);
    open('sess-open0009');
    await waitFor(() => relay.refused.includes('sess-open0009'));
    expect(d.got).toHaveLength(1);
  });

  it('is refused on a box whose ticket carries no PeerId, which goes on as before', async () => {
    const d = door();
    const { relay, client } = await start(d.port, () => ({}));
    relay.send({
      t: 'incoming',
      session: 'sess-open0010',
      class: 'interactive',
      src: '203.0.113.9',
      open: true,
    });
    await waitFor(() => relay.refused.includes('sess-open0010'));
    expect(d.admitted).toEqual([]);
    expect(client.stats.openRefused).toBe(1);
    expect(relay.controls).toHaveLength(1);
  });

  it('on a standby socket reaches the door, closes 4429 over budget, and closes 4404 when open is unavailable', async () => {
    const d = door(1);
    let claims: Record<string, unknown> = { pid: PEER };
    const { relay, client } = await start(
      d.port,
      () => claims,
      (r) => {
        r.standbyMax = 2;
      },
    );
    await waitFor(() => relay.standbys.length === 2);
    relay.standbys[0]?.send(
      JSON.stringify({
        t: 'ready',
        session: 'sess-stby0001',
        class: 'interactive',
        src: '198.51.100.4',
        open: true,
        origin: 'https://app.whombat.com',
      }),
    );
    await waitFor(() => d.got.length === 1);
    expect(d.got[0]?.open).toMatchObject({
      class: 'interactive',
      src: '198.51.100.4',
      origin: 'https://app.whombat.com',
    });
    expect(d.admitted).toEqual(['web 198.51.100.4']);

    // Over the door budget while still taking open streams: 4429.
    const overBudget = relay.standbys[1] as WebSocket;
    const busy = new Promise<number>((resolve) => overBudget.once('close', (code) => resolve(code)));
    overBudget.send(
      JSON.stringify({
        t: 'ready',
        session: 'sess-stby0002',
        class: 'interactive',
        src: '198.51.100.5',
        open: true,
      }),
    );
    expect(await busy).toBe(4429);
    expect(d.got).toHaveLength(1);

    // Reach turns off before redeclare: 4404, even with budget free.
    d.got[0]?.open.refuse('busy');
    await waitFor(() => d.state.open === 0 && relay.standbys.length >= 3);
    d.state.on = false;
    const reachOff = relay.standbys[2] as WebSocket;
    const closedOff = new Promise<number>((resolve) => reachOff.once('close', (code) => resolve(code)));
    reachOff.send(
      JSON.stringify({
        t: 'ready',
        session: 'sess-stby0003',
        class: 'interactive',
        src: '198.51.100.6',
        open: true,
      }),
    );
    expect(await closedOff).toBe(4404);
    expect(d.got).toHaveLength(1);

    // Control no longer declares open (no pid): 4404.
    d.state.on = true;
    claims = {};
    await client.refresh(true);
    let parked: WebSocket | undefined;
    await waitFor(() => {
      if (relay.controls.length < 2) return false;
      parked = relay.standbys.find(
        (ws) => ws.readyState === ws.OPEN && ticketPeerId(String(relay.helloOf(ws)?.ticket ?? '')) === null,
      );
      return parked !== undefined;
    });
    const nonOpenStandby = parked as WebSocket;
    const refused = new Promise<number>((resolve) => nonOpenStandby.once('close', (code) => resolve(code)));
    nonOpenStandby.send(
      JSON.stringify({
        t: 'ready',
        session: 'sess-stby0004',
        class: 'interactive',
        src: '198.51.100.7',
        open: true,
      }),
    );
    expect(await refused).toBe(4404);
    expect(d.got).toHaveLength(1);
  });
});

describe('ticketPeerId', () => {
  it('reads a PeerId from `pid` and nothing else', () => {
    expect(ticketPeerId(fakeJwt({ pid: PEER }))).toBe(PEER);
    expect(ticketPeerId(fakeJwt({ pid: 'not-a-peer' }))).toBeNull();
    expect(ticketPeerId(fakeJwt({ lbl: 'maple-otter-river' }))).toBeNull();
    expect(ticketPeerId('nothing')).toBeNull();
  });
});
