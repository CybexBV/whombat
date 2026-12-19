/**
 * The own address's listener (own-address.md): door streams (raw TLS bytes, as the relay hands them over) fed into the
 * direct listener made for the door. HTTP/2 and HTTP/1.1, the well-known files, the page's policy, the Host and
 * `:authority` checks, the WebSocket on HTTP/1.1 with its Origin rule, the visitor's address as the peer, and limits
 * without lockouts. A TCP server here stands in for the relay: each connection becomes a plain `Duplex`.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { connect as h2connect } from 'node:http2';
import { request as httpsRequest } from 'node:https';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { createSecureContext, connect as tlsConnect } from 'node:tls';
import type { RelayOpenStream } from '@whombat/box-link/relay';
import { DIRECT_SUBPROTOCOL, DIRECT_SUBPROTOCOL_V2_INTERACTIVE } from '@whombat/protocol/direct';
import { BOX_ASSET_LINKS } from '@whombat/protocol/own-address';
import type { ByteStream } from '@whombat/secure-channel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { silentLogger } from '../../services';
import { DirectGuard, DOOR_LIMITS } from '../direct/limits';
import { DirectListener, type DirectMeta } from '../direct/listener';
import { directWeb } from '../direct/web';
import { RelayDuplex } from '../session/relay-stream';
import { CLOSED_DOOR_REDIRECT_URL, OWN_ADDRESS_POLICY, ownAddressDoor, ROBOTS_TXT } from './server';

const HOST = 'maple-otter-river.dev.whombat.app';
/** The host the box is leaving (the fixture certificate names only HOST: clients here don't check the name). */
const OLD = 'cedar-fox-lake.dev.whombat.app';
let served = [HOST];
let doorClosed = false;
const SRC = '203.0.113.7';
const pem = readFileSync(join(import.meta.dirname, '__fixtures__', 'own-address-pair.pem'), 'utf8');
const cert = pem.slice(pem.indexOf('-----BEGIN CERTIFICATE-----'));
const context = createSecureContext({ key: pem.slice(0, pem.indexOf('-----BEGIN CERTIFICATE-----')), cert });
const webRoot = mkdtempSync(join(tmpdir(), 'wb-own-web-'));
mkdirSync(join(webRoot, 'assets'));
writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>Whombat</title>');

const metas: DirectMeta[] = [];
let listener: DirectListener;
let relay: Server;
let port = 0;
let src = SRC;
const guard = new DirectGuard({ ...DOOR_LIMITS, upgradeBurst: 1000 });

/** A TCP connection as the relay would hand it over: a plain Duplex of its bytes. */
function asDoorStream(socket: Socket): Duplex {
  const stream = new Duplex({
    read() {
      socket.resume();
    },
    write(chunk, _enc, cb) {
      socket.write(chunk, cb);
    },
    final(cb) {
      socket.end();
      cb();
    },
    destroy(err, cb) {
      socket.destroy();
      cb(err);
    },
  });
  socket.on('data', (b) => {
    if (!stream.push(b)) socket.pause();
  });
  socket.on('end', () => stream.push(null));
  socket.on('error', () => stream.destroy());
  return stream;
}

beforeAll(async () => {
  listener = new DirectListener({
    port: 0,
    hosts: [],
    interfaces: [],
    hostnames: () => [],
    origins: ['https://app.whombat.test'],
    appliancePeerId: '12D3KooWBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBox',
    development: false,
    log: silentLogger,
    admit: () => 'ok',
    onStream: async (stream, meta) => {
      metas.push(meta);
      void (async () => {
        for (;;) {
          const chunk = await stream.read().catch(() => null);
          if (!chunk) return;
          stream.write(chunk);
        }
      })();
      return 'session';
    },
    web: directWeb(webRoot),
    door: ownAddressDoor({
      webHosts: () => served,
      contextFor: (h) => (served.includes(h) ? context : null),
      closed: () => doorClosed,
    }),
    guard,
  });
  relay = createServer((socket) => listener.acceptDoor(asDoorStream(socket), src));
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', () => resolve()));
  const addr = relay.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
});

afterAll(async () => {
  await listener.close();
  await new Promise<void>((resolve) => relay.close(() => resolve()));
});

const tlsOptions = () => ({ host: '127.0.0.1', port, servername: HOST, ca: cert });

/** One HTTP/2 GET. */
function h2get(
  path: string,
  authority = HOST,
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const session = h2connect(`https://${HOST}`, {
      createConnection: () => tlsConnect({ ...tlsOptions(), ALPNProtocols: ['h2'] }),
    });
    session.on('error', reject);
    const req = session.request({ ':path': path, ':authority': authority });
    let headers: Record<string, unknown> = {};
    let body = '';
    req.on('response', (h) => {
      headers = h;
    });
    req.setEncoding('utf8');
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      session.close();
      resolve({ status: Number(headers[':status']), headers, body });
    });
    req.on('error', reject);
    req.end();
  });
}

/** One HTTP/1.1 GET. */
function h1get(
  path: string,
  host = HOST,
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        ...tlsOptions(),
        path,
        headers: { host },
        ALPNProtocols: ['http/1.1'],
        agent: false,
      } as import('node:https').RequestOptions,
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          body += c;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('the own address over HTTP/2 and HTTP/1.1', () => {
  it('serves the page on both, with the page’s policy as a header and no HSTS', async () => {
    for (const get of [h2get, h1get]) {
      const page = await get('/c/abcdef');
      expect(page.status).toBe(200);
      expect(page.body).toContain('<title>Whombat</title>');
      expect(page.headers['content-security-policy']).toBe(OWN_ADDRESS_POLICY);
      expect(String(page.headers['content-security-policy'])).toContain("connect-src 'self'");
      expect(page.headers['strict-transport-security']).toBeUndefined();
    }
  });

  it('serves assetlinks.json from the contracts, cached a day; robots.txt; no AASA', async () => {
    const links = await h2get('/.well-known/assetlinks.json');
    expect(links.status).toBe(200);
    expect(JSON.parse(links.body)).toEqual(BOX_ASSET_LINKS);
    expect(links.headers['content-type']).toBe('application/json');
    expect(links.headers['cache-control']).toBe('public, max-age=86400');
    const robots = await h1get('/robots.txt');
    expect(robots.body).toBe(ROBOTS_TXT);
    const aasa = await h2get('/.well-known/apple-app-site-association');
    expect(aasa.status).toBe(404);
    expect(aasa.headers['content-security-policy']).toBe(OWN_ADDRESS_POLICY);
  });

  it('takes its host and host:443 only, never the listener’s port or another name', async () => {
    expect((await h2get('/', `${HOST}:443`)).status).toBe(200);
    expect((await h1get('/', `${HOST}:443`)).status).toBe(200);
    expect((await h2get('/', `${HOST}:4480`)).status).toBe(421);
    expect((await h1get('/', `${HOST}:${port}`)).status).toBe(421);
    expect((await h2get('/', 'other-otter-river.dev.whombat.app')).status).toBe(421);
    expect((await h1get('/', '127.0.0.1')).status).toBe(421);
  });

  it('fails the TLS handshake for any other name', async () => {
    const err = await new Promise<Error | null>((resolve) => {
      const socket = tlsConnect({ ...tlsOptions(), servername: 'other-otter-river.dev.whombat.app' });
      socket.once('secureConnect', () => resolve(null));
      socket.once('error', resolve);
    });
    expect(err).toBeInstanceOf(Error);
  });

  it('reuses TLS 1.3 and TLS 1.2 sessions across HTTP/1.1, HTTP/2 and WebSocket v2 without 421', async () => {
    const requestH1 = (opts: {
      servername?: string;
      host?: string;
      session?: Buffer;
      minVersion?: 'TLSv1.2' | 'TLSv1.3';
      maxVersion?: 'TLSv1.2' | 'TLSv1.3';
    }) =>
      new Promise<{ reused: boolean; status: number; body: string; ticket?: Buffer }>((resolve, reject) => {
        let ticket: Buffer | undefined;
        let raw = '';
        const servername = opts.servername ?? HOST;
        const socket = tlsConnect({
          ...tlsOptions(),
          servername,
          checkServerIdentity: () => undefined,
          ALPNProtocols: ['http/1.1'],
          ...(opts.minVersion ? { minVersion: opts.minVersion } : {}),
          ...(opts.maxVersion ? { maxVersion: opts.maxVersion } : {}),
          ...(opts.session ? { session: opts.session } : {}),
        });
        socket.on('session', (t) => {
          ticket = t;
        });
        socket.once('secureConnect', () => {
          const reused = socket.isSessionReused();
          socket.write(
            `GET /robots.txt HTTP/1.1\r\nHost: ${opts.host ?? servername}\r\nConnection: close\r\n\r\n`,
          );
          socket.on('data', (chunk) => {
            raw += chunk.toString('utf8');
          });
          socket.once('end', () => {
            const [head = '', body = ''] = raw.split('\r\n\r\n');
            const status = Number(head.split(' ')[1] ?? 0);
            resolve({ reused, status, body, ...(ticket ? { ticket } : {}) });
          });
        });
        socket.once('error', reject);
      });

    // TLS 1.3 HTTP/1.1 fresh + resumed -> 200 OK
    const t13First = await requestH1({ minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' });
    expect(t13First.reused).toBe(false);
    expect(t13First.status).toBe(200);
    expect(t13First.body).toBe(ROBOTS_TXT);
    expect(t13First.ticket).toBeInstanceOf(Buffer);

    const t13Second = await requestH1({
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      session: t13First.ticket,
    });
    expect(t13Second.reused).toBe(true);
    expect(t13Second.status).toBe(200);
    expect(t13Second.body).toBe(ROBOTS_TXT);

    // TLS 1.3 resumed HTTP/2 -> 200 OK
    const h2Resumed = await new Promise<{ reused: boolean; status: number }>((resolve, reject) => {
      let reused = false;
      const session = h2connect(`https://${HOST}`, {
        createConnection: () => {
          const sock = tlsConnect({
            ...tlsOptions(),
            minVersion: 'TLSv1.3',
            maxVersion: 'TLSv1.3',
            ALPNProtocols: ['h2'],
            session: t13First.ticket,
          });
          sock.once('secureConnect', () => {
            reused = sock.isSessionReused();
          });
          return sock;
        },
      });
      session.on('error', reject);
      const req = session.request({ ':path': '/robots.txt', ':authority': HOST });
      let status = 0;
      req.on('response', (h) => {
        status = Number(h[':status']);
      });
      req.resume();
      req.on('end', () => {
        session.close();
        resolve({ reused, status });
      });
      req.on('error', reject);
      req.end();
    });
    expect(h2Resumed).toEqual({ reused: true, status: 200 });

    // TLS 1.3 resumed WebSocket v2 upgrade -> 101 + binary Noise immediately
    let wsReused = false;
    const ws = new WebSocket(
      `wss://${HOST}/v1/direct`,
      [DIRECT_SUBPROTOCOL_V2_INTERACTIVE, DIRECT_SUBPROTOCOL],
      {
        createConnection: () => {
          const sock = tlsConnect({
            ...tlsOptions(),
            minVersion: 'TLSv1.3',
            maxVersion: 'TLSv1.3',
            ALPNProtocols: ['http/1.1'],
            session: t13First.ticket,
          });
          sock.once('secureConnect', () => {
            wsReused = sock.isSessionReused();
          });
          return sock;
        },
        origin: `https://${HOST}`,
      } as WebSocket.ClientOptions,
    );
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    expect(wsReused).toBe(true);
    expect(ws.protocol).toBe(DIRECT_SUBPROTOCOL_V2_INTERACTIVE);
    ws.close();

    // TLS 1.2 HTTP/1.1 fresh + resumed -> 200 OK (Android 7–9 / TLS 1.2 clients)
    const t12First = await requestH1({ minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' });
    expect(t12First.reused).toBe(false);
    expect(t12First.status).toBe(200);
    expect(t12First.ticket).toBeInstanceOf(Buffer);

    const t12Second = await requestH1({
      minVersion: 'TLSv1.2',
      maxVersion: 'TLSv1.2',
      session: t12First.ticket,
    });
    expect(t12Second.reused).toBe(true);
    expect(t12Second.status).toBe(200);
    expect(t12Second.body).toBe(ROBOTS_TXT);

    // Fragmented <5-byte ClientHello header delivered through a real RelayDuplex still resumes cleanly with 200 OK.
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    const wsPort = (wss.address() as { port: number }).port;
    const bridge = createServer((clientSock) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}`);
      let first = true;
      const pending: Buffer[] = [];
      const flush = (chunk: Buffer) => {
        if (first && chunk.length > 8) {
          first = false;
          // Fragment the 5-byte TLS record header across 2-byte + 2-byte + remainder frames.
          ws.send(chunk.subarray(0, 2));
          ws.send(chunk.subarray(2, 4));
          ws.send(chunk.subarray(4));
          return;
        }
        ws.send(chunk);
      };
      ws.once('open', () => {
        for (const p of pending.splice(0)) flush(p);
      });
      clientSock.on('data', (b) => {
        const buf = Buffer.isBuffer(b) ? b : Buffer.from(b);
        if (ws.readyState === WebSocket.OPEN) flush(buf);
        else pending.push(buf);
      });
      ws.on('message', (d) => clientSock.write(Buffer.isBuffer(d) ? d : Buffer.from(d as ArrayBuffer)));
      ws.once('close', () => clientSock.end());
      clientSock.once('close', () => ws.close());
    });
    wss.on('connection', (serverWs) => {
      listener.acceptDoor(new RelayDuplex(serverWs, { remote: SRC, local: 'door' }), SRC);
    });
    await new Promise<void>((resolve) => bridge.listen(0, '127.0.0.1', () => resolve()));
    const bridgePort = (bridge.address() as { port: number }).port;
    try {
      const frag = await new Promise<{ reused: boolean; status: number }>((resolve, reject) => {
        let raw = '';
        const sock = tlsConnect({
          ...tlsOptions(),
          port: bridgePort,
          minVersion: 'TLSv1.3',
          maxVersion: 'TLSv1.3',
          ALPNProtocols: ['http/1.1'],
          session: t13First.ticket,
        });
        sock.once('secureConnect', () => {
          const reused = sock.isSessionReused();
          sock.write(`GET /robots.txt HTTP/1.1\r\nHost: ${HOST}\r\nConnection: close\r\n\r\n`);
          sock.on('data', (c) => {
            raw += c.toString('utf8');
          });
          sock.once('end', () => resolve({ reused, status: Number(raw.split(' ')[1] ?? 0) }));
        });
        sock.once('error', reject);
      });
      expect(frag).toEqual({ reused: true, status: 200 });
    } finally {
      await new Promise<void>((resolve) => bridge.close(() => resolve()));
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });
});

describe('two hosts for a while after a rename', () => {
  const at = (servername: string) => ({ ...tlsOptions(), servername, checkServerIdentity: () => undefined });

  /** One HTTP/1.1 GET on a connection made to `servername`, with `host` as its Host. */
  function get(servername: string, host: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = httpsRequest(
        {
          ...at(servername),
          path: '/',
          headers: { host },
          ALPNProtocols: ['http/1.1'],
          agent: false,
        } as never,
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  function handshake(servername: string): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = tlsConnect(at(servername));
      socket.once('secureConnect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => resolve(false));
    });
  }

  it('serves each host on a connection made to it, and never one host’s name on the other’s connection', async () => {
    served = [HOST, OLD];
    try {
      expect(await get(OLD, OLD)).toBe(200);
      expect(await get(OLD, `${OLD}:443`)).toBe(200);
      expect(await get(HOST, HOST)).toBe(200);
      expect(await get(OLD, HOST)).toBe(421);
      expect(await get(HOST, OLD)).toBe(421);
    } finally {
      served = [HOST];
    }
  });

  it('opens the WebSocket at the old host from its own page only, as a door session arriving there', async () => {
    served = [HOST, OLD];
    try {
      const opened = await new Promise<number | 'open'>((resolve, reject) => {
        const ws = new WebSocket(`wss://${OLD}/v1/direct`, DIRECT_SUBPROTOCOL, {
          createConnection: () => tlsConnect({ ...at(OLD), ALPNProtocols: ['http/1.1'] }),
          origin: `https://${OLD}`,
        } as WebSocket.ClientOptions);
        ws.once('open', () =>
          ws.send(JSON.stringify({ t: 'hello', v: 1, class: 'interactive', client: { build: 'web' } })),
        );
        ws.once('message', () => {
          ws.close();
          resolve('open');
        });
        ws.once('close', (code) => resolve(code));
        ws.once('error', reject);
      });
      expect(opened).toBe('open');
      expect(metas.at(-1)).toMatchObject({ network: 'door', local: OLD, origin: `https://${OLD}` });
      const crossed = await new Promise<number | 'open'>((resolve, reject) => {
        const ws = new WebSocket(`wss://${OLD}/v1/direct`, DIRECT_SUBPROTOCOL, {
          createConnection: () => tlsConnect({ ...at(OLD), ALPNProtocols: ['http/1.1'] }),
          origin: `https://${HOST}`,
        } as WebSocket.ClientOptions);
        ws.once('open', () =>
          ws.send(JSON.stringify({ t: 'hello', v: 1, class: 'interactive', client: { build: 'web' } })),
        );
        ws.once('message', () => resolve('open'));
        ws.once('close', (code) => resolve(code));
        ws.once('error', reject);
      });
      expect(crossed).toBe(4403);
    } finally {
      served = [HOST];
    }
  });

  it('stops at the old host once the box no longer answers there, even with a cached TLS ticket', async () => {
    served = [HOST, OLD];
    const oldTicket = await new Promise<Buffer>((resolve, reject) => {
      let ticket: Buffer | undefined;
      const socket = tlsConnect({ ...at(OLD), ALPNProtocols: ['http/1.1'] });
      socket.on('session', (t) => {
        ticket = t;
      });
      socket.once('secureConnect', () => {
        socket.write(`GET /robots.txt HTTP/1.1\r\nHost: ${OLD}\r\nConnection: close\r\n\r\n`);
        socket.resume();
        socket.once('end', () => (ticket ? resolve(ticket) : reject(new Error('no ticket'))));
      });
      socket.once('error', reject);
    });
    expect(await handshake(OLD)).toBe(true);
    // Presenting OLD's ticket while asking for HOST must not reuse OLD's session or accept Host: OLD.
    const cross = await new Promise<{ reused: boolean; status: number }>((resolve, reject) => {
      let raw = '';
      const socket = tlsConnect({ ...at(HOST), ALPNProtocols: ['http/1.1'], session: oldTicket });
      socket.once('secureConnect', () => {
        const reused = socket.isSessionReused();
        socket.write(`GET /robots.txt HTTP/1.1\r\nHost: ${OLD}\r\nConnection: close\r\n\r\n`);
        socket.on('data', (c) => {
          raw += c.toString('utf8');
        });
        socket.once('end', () => resolve({ reused, status: Number(raw.split(' ')[1] ?? 0) }));
      });
      socket.once('error', reject);
    });
    expect(cross).toEqual({ reused: false, status: 421 });

    served = [HOST];
    expect(await handshake(OLD)).toBe(false);
    // Resuming with OLD's ticket after OLD leaves must also fail.
    const resumedOld = await new Promise<boolean>((resolve) => {
      const socket = tlsConnect({ ...at(OLD), ALPNProtocols: ['http/1.1'], session: oldTicket });
      socket.once('secureConnect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => resolve(false));
    });
    expect(resumedOld).toBe(false);
    expect(await handshake(HOST)).toBe(true);
  });
});

describe('the WebSocket on the own address', () => {
  function open(origin: string | null): Promise<{ ws: WebSocket; welcome: unknown } | { closed: number }> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`wss://${HOST}/v1/direct`, DIRECT_SUBPROTOCOL, {
        createConnection: () => tlsConnect({ ...tlsOptions(), ALPNProtocols: ['http/1.1'] }),
        ...(origin ? { origin } : {}),
      } as WebSocket.ClientOptions);
      ws.once('open', () =>
        ws.send(JSON.stringify({ t: 'hello', v: 1, class: 'interactive', client: { build: 'web' } })),
      );
      ws.once('message', (m) => resolve({ ws, welcome: JSON.parse(String(m)) }));
      ws.once('close', (code) => resolve({ closed: code }));
      ws.once('error', reject);
    });
  }

  it('opens on HTTP/1.1 from its own page, as a door session with the visitor’s address', async () => {
    const got = await open(`https://${HOST}`);
    expect('ws' in got && (got.welcome as { t: string }).t).toBe('welcome');
    if ('ws' in got) got.ws.close();
    expect(metas.at(-1)).toMatchObject({
      network: 'door',
      local: HOST,
      remote: SRC,
      tls: true,
      secureContext: true,
    });
  });

  it('opens for a native app (no Origin) and the configured hosted app, and refuses other pages', async () => {
    const native = await open(null);
    expect('ws' in native).toBe(true);
    if ('ws' in native) native.ws.close();
    const hosted = await open('https://app.whombat.test');
    expect('ws' in hosted).toBe(true);
    if ('ws' in hosted) hosted.ws.close();
    expect(await open('https://other-box.dev.whombat.app')).toMatchObject({ closed: 4403 });
    expect(await open('https://evil.example')).toMatchObject({ closed: 4403 });
    expect(await open(`https://${HOST}:8443`)).toMatchObject({ closed: 4403 });
  });

  it('starts binary immediately on v2 fast-open over the own-address door', async () => {
    const ws = new WebSocket(
      `wss://${HOST}/v1/direct`,
      [DIRECT_SUBPROTOCOL_V2_INTERACTIVE, DIRECT_SUBPROTOCOL],
      {
        createConnection: () => tlsConnect({ ...tlsOptions(), ALPNProtocols: ['http/1.1'] }),
        origin: `https://${HOST}`,
      } as WebSocket.ClientOptions,
    );
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    expect(ws.protocol).toBe(DIRECT_SUBPROTOCOL_V2_INTERACTIVE);
    const echoed = new Promise<Buffer>((resolve) => ws.once('message', (m) => resolve(m as Buffer)));
    ws.send(Buffer.from([4, 5, 6]));
    expect([...(await echoed)]).toEqual([4, 5, 6]);
    ws.close();
  });
});

describe('an open stream at the own address', () => {
  /** An open stream as the relay client hands it over: its bytes, address and page origin, and how it ends. */
  function openStream(origin: string | null, from = '198.51.100.20') {
    const closers: (() => void)[] = [];
    const refused: string[] = [];
    const end = () => {
      for (const fn of closers.splice(0)) fn();
    };
    const stream: ByteStream = {
      read: () => new Promise(() => {}),
      write: () => true,
      drained: async () => {},
      close: async () => end(),
      abort: () => end(),
    };
    const open: RelayOpenStream = {
      class: 'interactive',
      src: from,
      origin,
      refuse: (why) => {
        refused.push(why);
        end();
      },
      onClose: (fn) => closers.push(fn),
    };
    return { stream, open, refused, end };
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('runs as a door session without a host, for a native app and the configured hosted app', async () => {
    const sockets = guard.openSockets;
    const sessions = listener.status().sessions;
    const native = openStream(null);
    listener.acceptOpen(native.stream, native.open);
    await settle();
    expect(metas.at(-1)).toMatchObject({
      network: 'door',
      door: 'open',
      remote: '198.51.100.20',
      tls: false,
      origin: null,
      secureContext: null,
      hello: { class: 'interactive' },
    });
    expect(metas.at(-1)?.local).toBe('');
    const hosted = openStream('https://app.whombat.test');
    listener.acceptOpen(hosted.stream, hosted.open);
    await settle();
    expect(metas.at(-1)).toMatchObject({
      door: 'open',
      origin: 'https://app.whombat.test',
      secureContext: true,
    });
    expect(native.refused).toEqual([]);
    expect(hosted.refused).toEqual([]);
    // They count with the door's sockets and sessions while they last.
    expect(guard.openSockets).toBe(sockets + 2);
    expect(listener.status().sessions).toBe(sessions + 2);
    native.end();
    hosted.end();
    expect(guard.openSockets).toBe(sockets);
    expect(listener.status().sessions).toBe(sessions);
  });

  it('is refused for any other page, the box’s own page included, as there is no host it arrived at', async () => {
    const sockets = guard.openSockets;
    const seen = metas.length;
    for (const origin of [
      `https://${HOST}`,
      'https://evil.example',
      'https://app.whombat.test/',
      'https://app.whombat.test:8443',
      'http://app.whombat.test',
    ]) {
      const s = openStream(origin);
      listener.acceptOpen(s.stream, s.open);
      expect(s.refused).toEqual(['origin']);
    }
    await settle();
    expect(metas.length).toBe(seen);
    expect(guard.openSockets).toBe(sockets);
  });

  it('is refused past the visitor’s sockets, and on a listener that isn’t the door', () => {
    const busy = new DirectGuard({ ...DOOR_LIMITS, socketsPerPeer: 0 });
    Object.assign(listener, { guard: busy });
    const s = openStream(null);
    listener.acceptOpen(s.stream, s.open);
    Object.assign(listener, { guard });
    expect(s.refused).toEqual(['busy']);
    const plain = new DirectListener({
      port: 0,
      hosts: [],
      interfaces: [],
      hostnames: () => [],
      appliancePeerId: '12D3KooWBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBox',
      development: false,
      log: silentLogger,
      admit: () => 'ok',
      onStream: async () => 'session',
    });
    const t = openStream(null);
    plain.acceptOpen(t.stream, t.open);
    expect(t.refused).toEqual(['busy']);
  });
});

describe('the door’s limits', () => {
  it('count per visitor address and never lock one out', () => {
    const g = new DirectGuard(DOOR_LIMITS);
    for (let i = 0; i < 100; i += 1) g.failed(SRC);
    expect(g.locked(SRC)).toBe(false);
    expect(g.openSocket(SRC)).toBe(true);
    expect(g.stats.lockouts).toBe(0);
    for (let i = 1; i < DOOR_LIMITS.socketsPerPeer; i += 1) g.openSocket(SRC);
    expect(g.openSocket(SRC)).toBe(false);
    expect(g.openSocket('2001:db8:1:2::9')).toBe(true);
  });

  it('closes a stream from an address past its sockets', async () => {
    src = '198.51.100.1';
    const busy = new DirectGuard({ ...DOOR_LIMITS, socketsPerPeer: 0 });
    const blocked = await new Promise<boolean>((resolve) => {
      const before = guard.stats.socketsRefused;
      Object.assign(listener, { guard: busy });
      const socket = tlsConnect(tlsOptions());
      socket.once('secureConnect', () => resolve(false));
      socket.once('error', () =>
        resolve(busy.stats.socketsRefused > 0 || guard.stats.socketsRefused > before),
      );
      socket.once('close', () => resolve(busy.stats.socketsRefused > 0));
    });
    Object.assign(listener, { guard });
    src = SRC;
    expect(blocked).toBe(true);
  });
});

describe('when the old address is closed', () => {
  const atHost = (servername: string) => ({
    host: '127.0.0.1',
    port,
    servername,
    ca: cert,
    checkServerIdentity: () => undefined,
  });

  function h2Req(
    servername: string,
    method: string,
    path: string,
    authority = servername,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
    return new Promise((resolve, reject) => {
      const session = h2connect(`https://${servername}`, {
        createConnection: () => tlsConnect({ ...atHost(servername), ALPNProtocols: ['h2'] }),
      });
      session.on('error', reject);
      const req = session.request({
        ':method': method,
        ':path': path,
        ':authority': authority,
        ...extraHeaders,
      });
      let headers: Record<string, unknown> = {};
      let body = '';
      req.on('response', (h) => {
        headers = h;
      });
      req.setEncoding('utf8');
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        session.close();
        resolve({ status: Number(headers[':status']), headers, body });
      });
      req.on('error', reject);
      req.end();
    });
  }

  function h1Req(
    servername: string,
    method: string,
    path: string,
    host = servername,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
    return new Promise((resolve, reject) => {
      const req = httpsRequest(
        {
          ...atHost(servername),
          method,
          path,
          headers: { host, ...extraHeaders },
          ALPNProtocols: ['http/1.1'],
          agent: false,
        } as import('node:https').RequestOptions,
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (c) => {
            body += c;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  function wsUpgradeStatus(
    servername: string,
    protocols: string[],
    origin: string | null,
    path = '/v1/direct',
  ): Promise<number | 'open'> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`wss://${servername}${path}`, protocols, {
        createConnection: () => tlsConnect({ ...atHost(servername), ALPNProtocols: ['http/1.1'] }),
        ...(origin ? { origin } : {}),
      } as WebSocket.ClientOptions);
      ws.once('open', () => {
        ws.close();
        resolve('open');
      });
      ws.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.once('error', (err) => {
        if (!String(err).includes('Unexpected server response')) reject(err);
      });
    });
  }

  it('redirects GET and HEAD on both current and leaving hosts to app.whombat.com, refuses other methods and /v1/direct', async () => {
    served = [HOST, OLD];
    doorClosed = true;
    try {
      for (const host of [HOST, OLD]) {
        for (const run of [h2Req, h1Req]) {
          for (const path of ['/', '/c/abcdef', '/robots.txt', '/.well-known/assetlinks.json']) {
            for (const method of ['GET', 'HEAD']) {
              const res = await run(host, method, path);
              expect(res.status).toBe(302);
              expect(res.headers.location).toBe(CLOSED_DOOR_REDIRECT_URL);
              expect(res.headers['cache-control']).toBe('no-store, max-age=0');
              expect(res.body).toBe('');
            }
          }
          for (const [path, location] of [
            ['/join', 'https://app.whombat.com/join'],
            ['/add-device', 'https://app.whombat.com/add-device'],
          ] as const) {
            for (const method of ['GET', 'HEAD']) {
              const res = await run(host, method, path);
              expect(res.status).toBe(302);
              expect(res.headers.location).toBe(location);
              expect(res.headers['cache-control']).toBe('no-store, max-age=0');
              expect(res.body).toBe('');
            }
          }
          const post = await run(host, 'POST', '/');
          expect(post.status).toBe(405);
          expect(post.headers.allow).toBe('GET, HEAD');
          expect((await run(host, 'POST', '/join')).status).toBe(405);

          for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST']) {
            const direct = await run(host, method, '/v1/direct', host, { origin: `https://${host}` });
            expect(direct.status).toBe(403);
            expect(direct.headers['access-control-allow-origin']).toBeUndefined();
          }
          expect((await run(host, 'GET', '/', 'other-host.dev.whombat.app')).status).toBe(421);
        }
      }
    } finally {
      doorClosed = false;
      served = [HOST];
    }
  });

  it('refuses WebSocket upgrades at both hosts, keeps open streams working, and restores immediately on reopen', async () => {
    served = [HOST, OLD];
    doorClosed = true;
    const seenBefore = metas.length;
    try {
      for (const host of [HOST, OLD]) {
        expect(await wsUpgradeStatus(host, [DIRECT_SUBPROTOCOL], `https://${host}`)).toBe(403);
        expect(
          await wsUpgradeStatus(host, [DIRECT_SUBPROTOCOL_V2_INTERACTIVE], 'https://app.whombat.test'),
        ).toBe(403);
        expect(await wsUpgradeStatus(host, [DIRECT_SUBPROTOCOL], null)).toBe(403);
        expect(await wsUpgradeStatus(host, [DIRECT_SUBPROTOCOL], `https://${host}`, '/other')).toBe(403);
      }
      expect(metas.length).toBe(seenBefore);

      // Open streams (`acceptOpen`, the open route) are unaffected while the old address is closed.
      const closers: (() => void)[] = [];
      const refused: string[] = [];
      const end = () => {
        for (const fn of closers.splice(0)) fn();
      };
      const stream: ByteStream = {
        read: () => new Promise(() => {}),
        write: () => true,
        drained: async () => {},
        close: async () => end(),
        abort: () => end(),
      };
      const open: RelayOpenStream = {
        class: 'interactive',
        src: '198.51.100.42',
        origin: 'https://app.whombat.test',
        refuse: (why) => {
          refused.push(why);
          end();
        },
        onClose: (fn) => closers.push(fn),
      };
      listener.acceptOpen(stream, open);
      await new Promise((resolve) => setImmediate(resolve));
      expect(refused).toEqual([]);
      expect(metas.length).toBe(seenBefore + 1);
      expect(metas.at(-1)).toMatchObject({ door: 'open', origin: 'https://app.whombat.test' });
      end();

      // Reopening restores the page, /v1/direct, and WebSockets at once.
      doorClosed = false;
      expect((await h1Req(HOST, 'GET', '/')).status).toBe(200);
      expect((await h1Req(HOST, 'GET', '/v1/direct')).status).toBe(200);
      expect(await wsUpgradeStatus(HOST, [DIRECT_SUBPROTOCOL_V2_INTERACTIVE], `https://${HOST}`)).toBe(
        'open',
      );
    } finally {
      doorClosed = false;
      served = [HOST];
    }
  });
});
