import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { createSecureContext, connect as tlsConnect } from 'node:tls';
import { BOX_ASSET_LINKS } from '@whombat/protocol/own-address';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { silentBoxLinkLogger } from '../types';
import {
  CLOSED_DOOR_REDIRECT_URL,
  closedDoorRedirectUrl,
  DirectGuard,
  DOOR_CACHE_NONE,
  DOOR_LIMITS,
  DoorTlsTerminator,
  doorHostAllowed,
  OWN_ADDRESS_POLICY,
  OwnAddressDoor,
  ownAddressDoor,
  ownAddressRoutes,
  parseClientHelloSni,
  peerKey,
  plainAddress,
  ROBOTS_TXT,
  sendClosedDoorResponse,
} from './index';

function generateSelfSigned(host: string): { keyPem: string; certPem: string } {
  const dir = mkdtempSync(join(tmpdir(), 'wb-boxlink-cert-'));
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '30',
      '-subj',
      `/CN=${host}`,
      '-addext',
      `subjectAltName=DNS:${host}`,
    ],
    { stdio: 'ignore' },
  );
  return { keyPem: readFileSync(keyPath, 'utf8'), certPem: readFileSync(certPath, 'utf8') };
}

function socketAsDuplex(socket: Socket): Duplex {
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

describe('OwnAddressDoor', () => {
  const servers: NetServer[] = [];
  afterEach(async () => {
    for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
  });

  it('enforces per-class budgets and webOpen, and pipes acme streams to the manager socket', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-acme-'));
    const sockPath = join(dir, 'acme.sock');
    const acmeServer = createNetServer((conn) => {
      conn.on('data', (chunk) =>
        conn.end(Buffer.concat([Buffer.from('echo:'), Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])),
      );
    });
    servers.push(acmeServer);
    await new Promise<void>((r) => acmeServer.listen(sockPath, r));

    let open = true;
    const webGot: string[] = [];
    const door = new OwnAddressDoor({
      accepts: () => ['web', 'acme'],
      web: (_stream, src) => webGot.push(src),
      webOpen: () => open,
      acmeSocket: sockPath,
      log: silentBoxLinkLogger,
      budgets: { web: 2, acme: 1 },
    });

    const w1 = door.admit('web');
    const w2 = door.admit('web');
    expect(w1).not.toBeNull();
    expect(w2).not.toBeNull();
    expect(door.admit('web')).toBeNull();
    expect(door.admit('acme')).not.toBeNull();
    expect(door.admit('acme')).toBeNull();
    w1?.();
    w1?.();
    expect(door.counts).toEqual({ web: 1, acme: 1 });

    open = false;
    expect(door.admit('web')).toBeNull();

    // ACME pipe round-trip (separate readable/writable ends, as RelayDuplex has).
    const clientSide = new PassThrough();
    const serverSide = new PassThrough();
    const acmeStream = new Duplex({
      read() {},
      write(chunk, encoding, cb) {
        serverSide.write(chunk, encoding, cb);
      },
      final(cb) {
        serverSide.end(cb);
      },
    });
    clientSide.on('data', (b) => acmeStream.push(b));
    clientSide.on('end', () => acmeStream.push(null));
    const out: Buffer[] = [];
    serverSide.on('data', (b) => out.push(Buffer.from(b)));
    door.onStream(acmeStream, 'acme', '203.0.113.5');
    clientSide.write('tls-alpn');
    await new Promise<void>((r) => serverSide.once('end', r));
    expect(Buffer.concat(out).toString('utf8')).toBe('echo:tls-alpn');
  });
});

describe('DirectGuard and peerKey', () => {
  it('groups local IPv6 by /64, keeps Tailscale and IPv4 plain, and disables lockouts under DOOR_LIMITS', () => {
    expect(plainAddress('::ffff:203.0.113.4')).toBe('203.0.113.4');
    expect(peerKey('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(peerKey('fd7a:115c:a1e0::1234')).toBe('fd7a:115c:a1e0::1234');

    const guard = new DirectGuard({ ...DOOR_LIMITS, failures: 2 });
    guard.failed('203.0.113.8');
    guard.failed('203.0.113.8');
    guard.failed('203.0.113.8');
    expect(guard.locked('203.0.113.8')).toBe(false);
    expect(guard.openSocket('203.0.113.8')).toBe(true);
    guard.closeSocket('203.0.113.8');
  });
});

describe('ownAddressRoutes and doorHostAllowed', () => {
  function invokeRoute(method: string, path: string) {
    let status = 0;
    let headers: Record<string, string> = {};
    let body = '';
    const res = {
      writeHead(code: number, h: Record<string, string>) {
        status = code;
        headers = h;
      },
      end(data?: string) {
        body = data ?? '';
      },
    } as unknown as ServerResponse;
    const handled = ownAddressRoutes({ method } as IncomingMessage, res, path);
    return { handled, status, headers, body };
  }

  it('serves assetlinks.json, robots.txt, and 404 for AASA with own-address CSP', () => {
    const assetLinks = invokeRoute('GET', '/.well-known/assetlinks.json');
    expect(assetLinks.handled).toBe(true);
    expect(assetLinks.status).toBe(200);
    expect(JSON.parse(assetLinks.body)).toEqual(BOX_ASSET_LINKS);
    expect(assetLinks.headers['content-security-policy']).toBe(OWN_ADDRESS_POLICY);

    const aasa = invokeRoute('GET', '/.well-known/apple-app-site-association');
    expect(aasa.handled).toBe(true);
    expect(aasa.status).toBe(404);

    const robots = invokeRoute('GET', '/robots.txt');
    expect(robots.handled).toBe(true);
    expect(robots.body).toBe(ROBOTS_TXT);

    expect(invokeRoute('GET', '/other').handled).toBe(false);
    expect(invokeRoute('POST', '/robots.txt').handled).toBe(false);
  });

  it('checks exact :authority or Host against the arrived host', () => {
    expect(doorHostAllowed({ headers: { host: 'home.whombat.app' } }, 'home.whombat.app')).toBe(true);
    expect(doorHostAllowed({ headers: { host: 'home.whombat.app:443' } }, 'home.whombat.app')).toBe(true);
    expect(doorHostAllowed({ headers: { ':authority': 'home.whombat.app' } }, 'home.whombat.app')).toBe(true);
    expect(doorHostAllowed({ headers: { host: 'other.whombat.app' } }, 'home.whombat.app')).toBe(false);
  });

  it('redirects GET and HEAD on a closed door to app.whombat.com, refuses other methods and /v1/direct', () => {
    const call = (method: string, path: string, redirectTo?: string) => {
      let status = 0;
      let headers: Record<string, string> = {};
      let body: string | undefined;
      const res = {
        writeHead(code: number, h: Record<string, string>) {
          status = code;
          headers = h;
        },
        end(data?: string) {
          body = data;
        },
      } as unknown as ServerResponse;
      sendClosedDoorResponse({ method }, res, path, redirectTo ? { redirectTo } : {});
      return { status, headers, body };
    };

    for (const path of ['/', '/c/abcdef', '/robots.txt', '/.well-known/assetlinks.json', '/join/extra']) {
      for (const method of ['GET', 'HEAD']) {
        const out = call(method, path);
        expect(out.status).toBe(302);
        expect(out.headers.location).toBe(CLOSED_DOOR_REDIRECT_URL);
        expect(out.headers['cache-control']).toBe(DOOR_CACHE_NONE);
        expect(out.headers['content-length']).toBe('0');
        expect(out.body).toBeUndefined();
      }
    }
    for (const [path, expected] of [
      ['/join', 'https://app.whombat.com/join'],
      ['/join/', 'https://app.whombat.com/join'],
      ['/add-device', 'https://app.whombat.com/add-device'],
      ['/add-device/', 'https://app.whombat.com/add-device'],
    ] as const) {
      for (const method of ['GET', 'HEAD']) {
        const out = call(method, path);
        expect(out.status).toBe(302);
        expect(out.headers.location).toBe(expected);
        expect(out.headers['cache-control']).toBe(DOOR_CACHE_NONE);
        expect(out.headers['content-length']).toBe('0');
        expect(out.body).toBeUndefined();
      }
    }
    expect(call('GET', '/', 'https://app.example.com/').headers.location).toBe('https://app.example.com/');
    expect(closedDoorRedirectUrl('/join', 'https://app.example.com')).toBe('https://app.example.com/join');
    expect(closedDoorRedirectUrl('/add-device', 'https://app.example.com/')).toBe(
      'https://app.example.com/add-device',
    );
    expect(closedDoorRedirectUrl('/join?x=1')).toBe('https://app.whombat.com/join');
    expect(closedDoorRedirectUrl('/add-device/extra')).toBe(CLOSED_DOOR_REDIRECT_URL);

    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      for (const path of ['/', '/join', '/add-device']) {
        const out = call(method, path);
        expect(out.status).toBe(405);
        expect(out.headers.allow).toBe('GET, HEAD');
        expect(out.headers['cache-control']).toBe(DOOR_CACHE_NONE);
      }
    }

    for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST']) {
      const out = call(method, '/v1/direct');
      expect(out.status).toBe(403);
      expect(out.headers['access-control-allow-origin']).toBeUndefined();
      expect(out.headers['cache-control']).toBe(DOOR_CACHE_NONE);
      if (method === 'HEAD') expect(out.body).toBeUndefined();
      else expect(out.body).toBeTruthy();
    }
  });

  it('wires optional closed and redirectTo on ownAddressDoor without changing default callers', () => {
    const plain = ownAddressDoor({ webHosts: () => [], contextFor: () => null });
    expect(plain.closed).toBeUndefined();
    expect(plain.redirectTo).toBeUndefined();

    let isClosed = false;
    const toggleable = ownAddressDoor({
      webHosts: () => [],
      contextFor: () => null,
      closed: () => isClosed,
      redirectTo: 'https://app.example.com/',
    });
    expect(toggleable.closed?.()).toBe(false);
    isClosed = true;
    expect(toggleable.closed?.()).toBe(true);
    expect(toggleable.redirectTo).toBe('https://app.example.com/');
  });
});

describe('DoorTlsTerminator and parseClientHelloSni', () => {
  const HOST = 'sunny-cedar-fox.whombat.app';
  let certPem: string;
  let keyPem: string;
  let terminator: DoorTlsTerminator;
  let tcp: NetServer;
  let port = 0;
  const arrivedHosts: string[] = [];

  beforeAll(async () => {
    ({ certPem, keyPem } = generateSelfSigned(HOST));
    const ctx = createSecureContext({ cert: certPem, key: keyPem, minVersion: 'TLSv1.2' });
    const door = ownAddressDoor({
      webHosts: () => [HOST],
      contextFor: (h) => (h === HOST ? ctx : null),
    });
    terminator = new DoorTlsTerminator({
      door,
      guard: new DirectGuard(DOOR_LIMITS),
      alpnProtocols: ['http/1.1'],
      onSecureConnection: (tls, host) => {
        arrivedHosts.push(host);
        tls.end(`hello:${host}:${tls.isSessionReused()}`);
      },
    });
    tcp = createNetServer((socket) => terminator.accept(socketAsDuplex(socket), '203.0.113.20'));
    await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r));
    port = (tcp.address() as { port: number }).port;
  });

  afterAll(async () => {
    terminator.close();
    await new Promise<void>((r) => tcp.close(() => r()));
  });

  it('returns null for non-TLS or truncated buffers in parseClientHelloSni', () => {
    expect(parseClientHelloSni(Buffer.from('GET / HTTP/1.1\r\n'))).toBeNull();
    expect(parseClientHelloSni(Buffer.from([0x16, 0x03, 0x01, 0x00, 0x20]))).toBeNull();
  });

  it('terminates TLS for the served host, preserves host on session resumption, and rejects unknown SNI', async () => {
    const dial = (servername: string, session?: Buffer) =>
      new Promise<{ body: string; session?: Buffer }>((resolve, reject) => {
        let saved: Buffer | undefined;
        let secured = false;
        const sock = tlsConnect({
          host: '127.0.0.1',
          port,
          servername,
          ca: certPem,
          ...(session ? { session } : {}),
        });
        const chunks: Buffer[] = [];
        sock.once('secureConnect', () => {
          secured = true;
        });
        sock.on('session', (s) => {
          saved = s;
        });
        sock.on('data', (b) => chunks.push(Buffer.from(b)));
        sock.on('end', () => {
          if (!secured) reject(new Error('TLS handshake did not complete'));
          else
            resolve({ body: Buffer.concat(chunks).toString('utf8'), ...(saved ? { session: saved } : {}) });
        });
        sock.on('error', reject);
      });

    const first = await dial(HOST);
    expect(first.body).toBe(`hello:${HOST}:false`);
    expect(arrivedHosts).toContain(HOST);

    if (first.session) {
      const resumed = await dial(HOST, first.session);
      expect(resumed.body).toBe(`hello:${HOST}:true`);
    }

    await expect(dial('wrong-host.whombat.app')).rejects.toThrow();
  });
});
