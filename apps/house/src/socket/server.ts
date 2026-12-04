// Unix-socket JSON-lines RPC server for the house service (`WHOMBAT_HOUSE_SOCKET`).
// Accepts the current socket protocol version and the immediately previous version, authenticates every
// connection with the service token on `hello` (hashing and saving it on a fresh store), and broadcasts
// live device/state/health/event pushes to authenticated peers.
import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';
import {
  HOUSE_SERVICE_AUTH_MAX_LINE_BYTES,
  HOUSE_SERVICE_PROTOCOL_VERSION,
  HOUSE_SERVICE_UNAUTH_MAX_LINE_BYTES,
  type HouseServiceErrorCode,
  HouseServiceRequest,
  isAcceptedHouseServiceVersion,
} from '@whombat/core';
import { type HouseHost, HouseHostError, type HouseLogger, type HousePushPayload } from '../host/host.js';

export interface HouseSocketServerOptions {
  host: HouseHost;
  protocolVersion?: number;
  log?: HouseLogger;
}

interface PeerState {
  socket: Socket;
  authenticated: boolean;
  version: number;
  buffer: Buffer;
}

export class HouseSocketServer {
  readonly #host: HouseHost;
  readonly #protocolVersion: number;
  readonly #log?: HouseLogger;
  readonly #peers = new Set<PeerState>();
  #server: Server | null = null;
  #socketPath: string | null = null;
  #offPush: (() => void) | null = null;

  constructor(options: HouseSocketServerOptions) {
    this.#host = options.host;
    this.#protocolVersion = options.protocolVersion ?? HOUSE_SERVICE_PROTOCOL_VERSION;
    this.#log = options.log;
  }

  async listen(socketPath: string): Promise<void> {
    mkdirSync(dirname(socketPath), { recursive: true, mode: 0o750 });
    if (existsSync(socketPath)) unlinkSync(socketPath);

    const server = createServer((socket) => this.#onConnection(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => resolve());
    });
    chmodSync(socketPath, 0o660);

    this.#server = server;
    this.#socketPath = socketPath;
    this.#offPush = this.#host.onPush((push) => this.#broadcast(push));
  }

  async close(): Promise<void> {
    this.#offPush?.();
    this.#offPush = null;
    for (const peer of this.#peers) {
      peer.socket.destroy();
    }
    this.#peers.clear();

    const server = this.#server;
    this.#server = null;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (this.#socketPath && existsSync(this.#socketPath)) {
      try {
        unlinkSync(this.#socketPath);
      } catch {
        // Ignore if already unlinked.
      }
    }
    this.#socketPath = null;
  }

  #onConnection(socket: Socket): void {
    const peer: PeerState = {
      socket,
      authenticated: false,
      version: this.#protocolVersion,
      buffer: Buffer.alloc(0),
    };
    this.#peers.add(peer);

    let chain = Promise.resolve();
    const cleanup = () => {
      const wasAuth = peer.authenticated;
      this.#peers.delete(peer);
      if (wasAuth) {
        let hasOtherAuth = false;
        for (const p of this.#peers) {
          if (p.authenticated && !p.socket.destroyed) {
            hasOtherAuth = true;
            break;
          }
        }
        if (!hasOtherAuth) {
          this.#host.automations.onServerDisconnected();
        }
      }
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);

    socket.on('data', (chunk: Buffer) => {
      const limit = peer.authenticated
        ? HOUSE_SERVICE_AUTH_MAX_LINE_BYTES
        : HOUSE_SERVICE_UNAUTH_MAX_LINE_BYTES;
      peer.buffer = Buffer.concat([peer.buffer, chunk]);

      let newline = peer.buffer.indexOf(0x0a);
      while (newline !== -1) {
        const lineBuf = peer.buffer.subarray(0, newline);
        peer.buffer = peer.buffer.subarray(newline + 1);
        if (lineBuf.length > limit) {
          this.#sendError(peer, '0', 'bad_request', 'Line exceeds maximum message size.');
          socket.end();
          return;
        }
        const line = lineBuf.toString('utf8').trim();
        if (line.length > 0) {
          chain = chain.then(() => this.#handleLine(peer, line)).catch(() => undefined);
        }
        newline = peer.buffer.indexOf(0x0a);
      }

      if (peer.buffer.length > limit) {
        this.#sendError(peer, '0', 'bad_request', 'Line exceeds maximum message size.');
        socket.end();
      }
    });
  }

  async #handleLine(peer: PeerState, line: string): Promise<void> {
    if (peer.socket.destroyed) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      this.#sendError(peer, '0', 'bad_request', 'Request must be valid JSON.');
      if (!peer.authenticated) peer.socket.end();
      return;
    }

    const rawId =
      raw && typeof raw === 'object' && typeof (raw as { id?: unknown }).id === 'string'
        ? (raw as { id: string }).id.slice(0, 64) || '0'
        : '0';

    const rawVersion =
      raw && typeof raw === 'object' && typeof (raw as { v?: unknown }).v === 'number'
        ? (raw as { v: number }).v
        : null;
    if (rawVersion === null || !isAcceptedHouseServiceVersion(rawVersion, this.#protocolVersion)) {
      this.#sendError(
        peer,
        rawId,
        'unsupported_version',
        `Unsupported house service protocol version: ${String(rawVersion)}.`,
      );
      if (!peer.authenticated) peer.socket.end();
      return;
    }

    const parsed = HouseServiceRequest.safeParse(raw);
    if (!parsed.success) {
      this.#sendError(
        peer,
        rawId,
        'bad_request',
        parsed.error.issues[0]?.message ?? 'Invalid request payload.',
      );
      if (!peer.authenticated) peer.socket.end();
      return;
    }

    const req = parsed.data;
    if (!peer.authenticated) {
      if (req.method !== 'hello') {
        this.#sendError(peer, req.id, 'unauthorized', 'Send hello with the service token first.');
        peer.socket.end();
        return;
      }
      const verified = this.#host.store.verifyOrBindServiceToken(req.params.token);
      if (!verified.ok) {
        this.#sendError(peer, req.id, 'unauthorized', 'Invalid service token.');
        peer.socket.end();
        return;
      }
      peer.authenticated = true;
      peer.version = req.v;
      if (verified.bound) {
        this.#log?.info('house service token bound on first hello');
      }
      // Server's quarantine state governs whether a restored/quarantined box may control devices.
      await this.#host.setPaused(req.params.quarantined);
      if (req.params.localAddress !== undefined) {
        await this.#host.setLocalAddress(req.params.localAddress);
      }
      this.#host.automations.onServerHello(Boolean(req.params.syncAutomations));
      this.#sendOk(peer, req.id, {
        v: peer.version,
        ready: this.#host.ready,
        paused: this.#host.paused,
        storeVersion: this.#host.store.storeVersion,
        storeFloor: this.#host.store.storeFloor,
        integrations: this.#host.integrationsInfo(),
      });
      return;
    }

    try {
      const result = await this.#dispatch(req);
      this.#sendOk(peer, req.id, result);
    } catch (err) {
      if (err instanceof HouseHostError) {
        this.#sendError(peer, req.id, err.code, err.message);
      } else {
        this.#log?.error('house service rpc failed', {
          method: req.method,
          err: err instanceof Error ? err.message : String(err),
        });
        this.#sendError(peer, req.id, 'internal', 'Internal house service error.');
      }
    }
  }

  async #dispatch(req: HouseServiceRequest): Promise<unknown> {
    switch (req.method) {
      case 'hello':
        await this.#host.setPaused(req.params.quarantined);
        if (req.params.localAddress !== undefined) {
          await this.#host.setLocalAddress(req.params.localAddress);
        }
        return {
          v: req.v,
          ready: this.#host.ready,
          paused: this.#host.paused,
          storeVersion: this.#host.store.storeVersion,
          storeFloor: this.#host.store.storeFloor,
          integrations: this.#host.integrationsInfo(),
        };
      case 'status':
        return this.#host.status();
      case 'discover':
        return this.#host.discover(req.params);
      case 'setup.begin':
        return this.#host.beginSetup(req.params);
      case 'setup.continue':
        return this.#host.continueSetup(req.params);
      case 'setup.cancel':
        return this.#host.cancelSetup(req.params.setupId);
      case 'instance.remove':
        return this.#host.removeInstance(req.params.instanceId);
      case 'device.remove':
        return this.#host.removeDevice(req.params.instanceId, req.params.deviceKey);
      case 'instance.enable':
        return this.#host.enableInstance(req.params.instanceId);
      case 'instance.disable':
        return this.#host.disableInstance(req.params.instanceId);
      case 'devices':
        return this.#host.devices(req.params.instanceId);
      case 'act':
        return this.#host.act(req.params);
      case 'still':
        return this.#host.still(req.params);
      case 'export':
        return this.#host.exportBackup(req.params.checkpointId ?? null);
      case 'quarantine':
        return { paused: await this.#host.setPaused(req.params.paused) };
      case 'network':
        return { localAddress: await this.#host.setLocalAddress(req.params.localAddress) };
      case 'automations.sync':
        return this.#host.automations.sync(req.params);
      case 'automations.upsert':
        return this.#host.automations.upsert(req.params);
      case 'automations.remove':
        return this.#host.automations.remove(req.params);
      case 'automations.presence':
        return this.#host.automations.updatePresence(req.params);
      case 'automations.spot':
        return this.#host.automations.updateSpot(req.params);
      case 'automations.helper':
        return this.#host.automations.applyRemoteHelper(req.params);
      case 'automations.runNow':
        return this.#host.automations.runNow(req.params);
      case 'automations.ackRuns':
        return this.#host.automations.ackRuns(req.params);
      case 'automations.ackNotices':
        return this.#host.automations.ackNotices(req.params);
    }
  }

  #sendOk(peer: PeerState, id: string, result: unknown): void {
    this.#writeJson(peer.socket, { kind: 'res', id, v: peer.version, ok: true, result });
  }

  #sendError(peer: PeerState, id: string, code: HouseServiceErrorCode, message: string): void {
    this.#writeJson(peer.socket, {
      kind: 'res',
      id,
      v: peer.version,
      ok: false,
      error: { code, message: message.slice(0, 400) },
    });
  }

  #broadcast(push: HousePushPayload): void {
    for (const peer of this.#peers) {
      if (!peer.authenticated || peer.socket.destroyed) continue;
      this.#writeJson(peer.socket, { ...push, v: peer.version });
    }
  }

  #writeJson(socket: Socket, payload: unknown): void {
    if (socket.destroyed || !socket.writable) return;
    socket.write(`${JSON.stringify(payload)}\n`);
  }
}
