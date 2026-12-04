// Unix-socket JSON-lines RPC server for the house service (`WHOMBAT_HOUSE_SOCKET`).
// Accepts the current socket protocol version and the immediately previous version, authenticates every
// connection with the service token on `hello` (hashing and saving it on a fresh store), and broadcasts
// live device/state/health/event pushes to authenticated peers. Once signed in, requests are answered side by side:
// a slow hub never holds up another request, and no request waits for an instance to start.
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
  /** Test override of how much unread output a peer may leave before it is dropped (defaults to 64 MiB). */
  maxUnreadBytes?: number;
}

/** A peer that leaves this much unread is dropped; the server catches up when it connects again. */
const MAX_UNREAD_BYTES = 64 * 1024 * 1024;
/** How long a refused peer gets to read its refusal before the socket is destroyed. */
const REFUSED_CLOSE_MS = 1_000;

interface PeerState {
  /** Names the peer to the setups it begins. */
  key: string;
  socket: Socket;
  authenticated: boolean;
  /** Refused or too far behind: nothing more is read from it. */
  closing: boolean;
  version: number;
  /** The start of a line not yet ended by a newline, kept as the chunks it came in. */
  parts: Buffer[];
  partBytes: number;
  /** Lines that arrived before the hello was answered, handled in order. */
  queue: Promise<void>;
  readingPaused: boolean;
}

export class HouseSocketServer {
  readonly #host: HouseHost;
  readonly #protocolVersion: number;
  readonly #log?: HouseLogger;
  readonly #maxUnreadBytes: number;
  readonly #peers = new Set<PeerState>();
  #peerSeq = 0;
  #server: Server | null = null;
  #socketPath: string | null = null;
  #offPush: (() => void) | null = null;

  constructor(options: HouseSocketServerOptions) {
    this.#host = options.host;
    this.#protocolVersion = options.protocolVersion ?? HOUSE_SERVICE_PROTOCOL_VERSION;
    this.#log = options.log;
    this.#maxUnreadBytes = options.maxUnreadBytes ?? MAX_UNREAD_BYTES;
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
      key: `peer:${++this.#peerSeq}`,
      socket,
      authenticated: false,
      closing: false,
      version: this.#protocolVersion,
      parts: [],
      partBytes: 0,
      queue: Promise.resolve(),
      readingPaused: false,
    };
    this.#peers.add(peer);
    const cleanup = () => {
      if (!this.#peers.delete(peer)) return;
      this.#updatePresence();
      if (!peer.authenticated) return;
      // The server went (stopped, restarted): the setups it began have nobody to finish them, close their windows.
      this.#host.endSetupsOf(peer.key);
      // With no server left, the automations run on their own until one says hello again.
      if (!this.#serverConnected()) this.#host.automations.onServerDisconnected();
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
    socket.on('data', (chunk: Buffer) => this.#onData(peer, chunk));
  }

  #lineLimit(peer: PeerState): number {
    return peer.authenticated ? HOUSE_SERVICE_AUTH_MAX_LINE_BYTES : HOUSE_SERVICE_UNAUTH_MAX_LINE_BYTES;
  }

  /** Splits lines looking only at the new chunk, so a long line costs its own length once, not once per chunk. */
  #onData(peer: PeerState, chunk: Buffer): void {
    if (peer.closing) return;
    let start = 0;
    let newline = chunk.indexOf(0x0a, start);
    while (newline !== -1) {
      const piece = chunk.subarray(start, newline);
      const line =
        peer.parts.length > 0 ? Buffer.concat([...peer.parts, piece], peer.partBytes + piece.length) : piece;
      peer.parts = [];
      peer.partBytes = 0;
      if (line.length > this.#lineLimit(peer)) {
        this.#refuse(peer, '0', 'bad_request', 'Line exceeds maximum message size.');
        return;
      }
      this.#take(peer, line.toString('utf8').trim());
      if (peer.closing) return;
      start = newline + 1;
      newline = chunk.indexOf(0x0a, start);
    }
    if (start < chunk.length) {
      const rest = chunk.subarray(start);
      peer.parts.push(rest);
      peer.partBytes += rest.length;
      if (peer.partBytes > this.#lineLimit(peer)) {
        this.#refuse(peer, '0', 'bad_request', 'Line exceeds maximum message size.');
      }
    }
  }

  #take(peer: PeerState, line: string): void {
    if (line.length === 0) return;
    if (peer.authenticated) {
      this.#handleInBackground(peer, line);
      return;
    }
    // Until the hello is answered, lines wait their turn; after it, each goes its own way.
    peer.queue = peer.queue
      .then(() => {
        if (peer.authenticated) this.#handleInBackground(peer, line);
        else return this.#handleLine(peer, line);
      })
      .catch((err) => {
        this.#log?.error('house service hello failed', {
          err: err instanceof Error ? err.message : String(err),
        });
        peer.socket.destroy();
      });
  }

  #handleInBackground(peer: PeerState, line: string): void {
    void this.#handleLine(peer, line).catch((err) => {
      this.#log?.error('house service request failed', {
        err: err instanceof Error ? err.message : String(err),
      });
    });
  }

  /** Answers a refusal and closes: a peer that isn't signed in (or sent a line too long) gets nothing more. */
  #refuse(peer: PeerState, id: string, code: HouseServiceErrorCode, message: string): void {
    if (peer.closing) return;
    this.#sendError(peer, id, code, message);
    peer.closing = true;
    peer.parts = [];
    peer.partBytes = 0;
    peer.socket.end();
    const timer = setTimeout(() => peer.socket.destroy(), REFUSED_CLOSE_MS);
    timer.unref?.();
    peer.socket.once('close', () => clearTimeout(timer));
  }

  async #handleLine(peer: PeerState, line: string): Promise<void> {
    if (peer.socket.destroyed || peer.closing) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      if (!peer.authenticated) this.#refuse(peer, '0', 'bad_request', 'Request must be valid JSON.');
      else this.#sendError(peer, '0', 'bad_request', 'Request must be valid JSON.');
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
      const message = `Unsupported house service protocol version: ${String(rawVersion)}.`;
      if (!peer.authenticated) this.#refuse(peer, rawId, 'unsupported_version', message);
      else this.#sendError(peer, rawId, 'unsupported_version', message);
      return;
    }

    const parsed = HouseServiceRequest.safeParse(raw);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? 'Invalid request payload.';
      if (!peer.authenticated) this.#refuse(peer, rawId, 'bad_request', message);
      else this.#sendError(peer, rawId, 'bad_request', message);
      return;
    }

    const req = parsed.data;
    if (!peer.authenticated) {
      if (req.method !== 'hello') {
        this.#refuse(peer, req.id, 'unauthorized', 'Send hello with the service token first.');
        return;
      }
      const verified = this.#host.store.verifyOrBindServiceToken(req.params.token);
      if (!verified.ok) {
        this.#refuse(peer, req.id, 'unauthorized', 'Invalid service token.');
        return;
      }
      peer.authenticated = true;
      peer.version = req.v;
      this.#updatePresence();
      if (verified.bound) {
        this.#log?.info('house service token bound on first hello');
      }
      this.#sendOk(peer, req.id, this.#hello(req.params, peer.version));
      return;
    }

    try {
      const result = await this.#dispatch(req, peer);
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

  /**
   * The server's quarantine state decides whether a restored box may control devices. The flag changes before the
   * answer goes out; stopping or starting instances happens after it, never holding up the hello.
   */
  #hello(
    params: { quarantined: boolean; localAddress?: string | null; syncAutomations?: boolean },
    version: number,
  ): unknown {
    this.#inBackground('quarantine', this.#host.setPaused(params.quarantined));
    if (params.localAddress !== undefined) {
      this.#inBackground('network', this.#host.setLocalAddress(params.localAddress));
    }
    this.#host.automations.onServerHello(Boolean(params.syncAutomations));
    return {
      v: version,
      ready: this.#host.ready,
      paused: this.#host.paused,
      heldSince: this.#host.heldSince,
      storeVersion: this.#host.store.storeVersion,
      storeFloor: this.#host.store.storeFloor,
      integrations: this.#host.integrationsInfo(),
    };
  }

  #inBackground(what: string, work: Promise<unknown>): void {
    work.catch((err) => {
      this.#log?.error('house service change failed', {
        what,
        err: err instanceof Error ? err.message : String(err),
      });
    });
  }

  async #dispatch(req: HouseServiceRequest, peer: PeerState): Promise<unknown> {
    switch (req.method) {
      case 'hello':
        return this.#hello(req.params, req.v);
      case 'status':
        return this.#host.status();
      case 'discover':
        return this.#host.discover(req.params);
      case 'setup.begin':
        return this.#host.beginSetup(req.params, peer.key);
      case 'setup.continue':
        return this.#host.continueSetup(req.params);
      case 'setup.cancel':
        return this.#host.cancelSetup(req.params.setupId);
      case 'setup.file':
        return this.#host.setupFile(req.params);
      case 'setup.fileDone':
        return this.#host.setupFileDone(req.params);
      case 'instance.remove':
        return this.#host.removeInstance(req.params.instanceId);
      case 'device.remove':
        return this.#host.removeDevice(req.params.instanceId, req.params.deviceKey);
      case 'instance.enable':
        return this.#host.enableInstance(req.params.instanceId);
      case 'instance.disable':
        return this.#host.disableInstance(req.params.instanceId);
      case 'instance.configure':
        return this.#host.configureInstance(req.params.instanceId, req.params.patch);
      case 'devices':
        return this.#host.devices(req.params.instanceId);
      case 'act': {
        const res = await this.#host.act(req.params);
        // A valve or siren the server's engine turned on: its switch-off time is kept here too. The device did what
        // the answer says even when keeping the time fails: the server keeps its own, and the engine here keeps it
        // in memory.
        if (req.params.deadline && res.outcome !== 'failed') {
          try {
            await this.#host.automations.adoptDeadline(req.params.deadline, res.outcome === 'done');
          } catch (err) {
            this.#log?.error('house service could not keep a switch-off time', {
              deadlineId: req.params.deadline.id,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        return res;
      }
      case 'still':
        return this.#host.still(req.params);
      case 'export':
        return this.#host.exportBackup(req.params.checkpointId ?? null);
      case 'quarantine':
        this.#inBackground('quarantine', this.#host.setPaused(req.params.paused));
        return { paused: this.#host.paused };
      case 'network':
        this.#inBackground('network', this.#host.setLocalAddress(req.params.localAddress));
        return { localAddress: this.#host.localAddress };
      case 'homekit.configure':
        return this.#host.appleHome.configure(req.params);
      case 'homekit.update':
        return this.#host.appleHome.update(req.params);
      case 'homekit.status':
        return this.#host.appleHome.status(req.params.withPairing);
      case 'homekit.unpair':
        return this.#host.appleHome.unpair(req.params.controllerId);
      case 'homekit.reset':
        return this.#host.appleHome.reset();
      case 'homekit.answer':
        return this.#host.appleHome.answer(req.params);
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
      case 'automations.dropDeadline':
        return this.#host.automations.dropDeadline(req.params);
      case 'automations.ackDeadlines':
        return this.#host.automations.ackDeadlines(req.params);
      case 'copy.export':
        return this.#host.exportCopy();
      case 'copy.read':
        return this.#host.readCopy(req.params);
      case 'copy.write':
        return this.#host.writeCopy(req.params);
      case 'copy.import':
        return this.#host.importCopy(req.params);
      case 'copy.release':
        return this.#host.releaseHold();
    }
  }

  /** Whether a server that said hello is still connected. */
  #serverConnected(): boolean {
    for (const peer of this.#peers) {
      if (peer.authenticated && !peer.socket.destroyed) return true;
    }
    return false;
  }

  /** The Apple Home bridge answers writes only while the server is there to run them. */
  #updatePresence(): void {
    this.#host.appleHome.setServerConnected(this.#serverConnected());
  }

  #sendOk(peer: PeerState, id: string, result: unknown): void {
    this.#writeJson(peer, { kind: 'res', id, v: peer.version, ok: true, result });
  }

  #sendError(peer: PeerState, id: string, code: HouseServiceErrorCode, message: string): void {
    this.#writeJson(peer, {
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
      this.#writeJson(peer, { ...push, v: peer.version });
    }
  }

  /**
   * Writes one line. While the peer doesn't keep up, its requests aren't read (so it can't pile up more answers);
   * a peer that leaves too much unread is dropped, and the server catches up when it connects again.
   */
  #writeJson(peer: PeerState, payload: unknown): void {
    const socket = peer.socket;
    if (socket.destroyed || !socket.writable) return;
    if (socket.write(`${JSON.stringify(payload)}\n`)) return;
    if (socket.writableLength > this.#maxUnreadBytes) {
      this.#log?.warn('house socket peer stopped reading; closing it');
      peer.closing = true;
      socket.destroy();
      return;
    }
    if (!peer.readingPaused) {
      peer.readingPaused = true;
      socket.pause();
      socket.once('drain', () => {
        peer.readingPaused = false;
        if (!socket.destroyed) socket.resume();
      });
    }
  }
}
