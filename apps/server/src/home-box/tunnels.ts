/**
 * Sealed tunnel manager for Home API 2 (docs/decisions/home.md).
 *
 * Carries opaque sealed bytes between an app's Whombat session and either:
 * - A Home box showing letters on the Whombat's home network (`to: 'letters'`, raw TCP to its letters port), or
 * - A Home box this Whombat links (`to: 'home_box'`, `sealed_open` / `sealed` / `sealed_close` frames over its link).
 *
 * Security and ordering guarantees:
 * - Every tunnel belongs strictly to the session (`sessionId`) that opened it. Any other session's `tunnel.send`,
 *   `tunnel.close`, or `homebox:<tunnel>` subscription is rejected with `not_found`.
 * - At most `HOME_TUNNELS_PER_SESSION_MAX` (4) active tunnels per session and `HOME_TUNNELS_PER_LINK_MAX` (16) per
 *   linked Home box.
 * - Up to `HOME_TUNNEL_PIECES_IN_FLIGHT` (8) out-of-order pieces may wait per tunnel; Whombat forwards them strictly
 *   in `seq` order and closes the tunnel immediately on a duplicate `seq` or a gap past 8.
 * - Idle tunnels close after `HOME_TUNNEL_IDLE_SECONDS` (600s).
 * - Whombat never inspects, decodes as text, or logs any tunnelled bytes.
 */
import { randomBytes } from 'node:crypto';
import type { Socket } from 'node:net';
import {
  HOME_API,
  HOME_SEALED_PIECE_BYTES,
  HOME_TUNNEL_IDLE_SECONDS,
  HOME_TUNNEL_PIECES_IN_FLIGHT,
  HOME_TUNNELS_PER_LINK_MAX,
  HOME_TUNNELS_PER_SESSION_MAX,
  type HomeError,
  homeTunnelTopic,
  type PeerIdString,
  type TunnelClosedWhy,
  TunnelId,
} from '@whombat/home-api/v2';
import type { HomeBoxLink } from './link';
import { connectTcpSocket } from './socket-stream';

export type TunnelEmit = (
  topic: string,
  message:
    | { kind: 'sealed'; tunnel: TunnelId; seq: number; data: string }
    | { kind: 'sealed_closed'; tunnel: TunnelId; why: TunnelClosedWhy },
) => void;

export interface TunnelManagerOptions {
  readonly emit: TunnelEmit;
  readonly idleMs?: number;
  readonly connectTimeoutMs?: number;
}

interface BaseTunnel {
  readonly id: TunnelId;
  readonly sessionId: string;
  nextInSeq: number;
  nextOutSeq: number;
  readonly reorder: Map<number, Buffer>;
  idleTimer: NodeJS.Timeout;
  closed: boolean;
}

interface LettersTunnel extends BaseTunnel {
  readonly kind: 'letters';
  readonly socket: Socket;
}

interface HomeBoxTunnel extends BaseTunnel {
  readonly kind: 'home_box';
  readonly box: PeerIdString;
  readonly link: HomeBoxLink;
}

type ActiveTunnel = LettersTunnel | HomeBoxTunnel;

function newTunnelId(): TunnelId {
  return TunnelId.parse(`tn_${randomBytes(16).toString('base64url')}`);
}

export class HomeTunnelManager {
  private readonly tunnels = new Map<TunnelId, ActiveTunnel>();
  private readonly bySession = new Map<string, Set<TunnelId>>();
  private readonly byBox = new Map<PeerIdString, Set<TunnelId>>();
  private readonly idleMs: number;
  private readonly connectTimeoutMs: number;
  private readonly emit: TunnelEmit;

  constructor(options: TunnelManagerOptions) {
    this.emit = options.emit;
    this.idleMs = options.idleMs ?? HOME_TUNNEL_IDLE_SECONDS * 1000;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 5_000;
  }

  /** Whether `sessionId` owns the active tunnel `tunnelId` (used by `SessionEventLog` for `homebox:<tunnel>`). */
  owns(tunnelId: string, sessionId: string | undefined): boolean {
    if (!sessionId) return false;
    const t = this.tunnels.get(tunnelId as TunnelId);
    return t !== undefined && !t.closed && t.sessionId === sessionId;
  }

  activeCount(): number {
    return this.tunnels.size;
  }

  /** Opens a `letters` tunnel to a Home box waiting on the home network (raw TCP to its letters port). */
  async openLetters(
    sessionId: string,
    target: { readonly address: string; readonly port: number },
    nowIso: string,
  ): Promise<{ ok: true; tunnel: TunnelId } | { ok: false; error: HomeError }> {
    const sessionSet = this.bySession.get(sessionId);
    if (sessionSet && sessionSet.size >= HOME_TUNNELS_PER_SESSION_MAX) {
      return { ok: false, error: { code: 'tunnel', problem: 'too_many' } };
    }

    let socket: Socket;
    try {
      socket = await connectTcpSocket(target.address, target.port, this.connectTimeoutMs);
    } catch {
      return { ok: false, error: { code: 'unreachable', since: nowIso } };
    }

    // Re-check capacity after async TCP connect.
    const currentSet = this.bySession.get(sessionId);
    if (currentSet && currentSet.size >= HOME_TUNNELS_PER_SESSION_MAX) {
      socket.destroy();
      return { ok: false, error: { code: 'tunnel', problem: 'too_many' } };
    }

    const id = newTunnelId();
    const idleTimer = this.startIdleTimer(id);
    const tunnel: LettersTunnel = {
      kind: 'letters',
      id,
      sessionId,
      socket,
      nextInSeq: 0,
      nextOutSeq: 0,
      reorder: new Map(),
      idleTimer,
      closed: false,
    };
    this.register(tunnel);

    socket.on('data', (chunk: Buffer) => {
      if (tunnel.closed) return;
      this.touchIdle(tunnel);
      for (let off = 0; off < chunk.length; off += HOME_SEALED_PIECE_BYTES) {
        const piece = chunk.subarray(off, Math.min(chunk.length, off + HOME_SEALED_PIECE_BYTES));
        if (piece.length === 0) continue;
        const seq = tunnel.nextOutSeq;
        tunnel.nextOutSeq += 1;
        this.emit(homeTunnelTopic(id), {
          kind: 'sealed',
          tunnel: id,
          seq,
          data: piece.toString('base64'),
        });
      }
    });
    socket.on('end', () => this.terminate(id, 'closed', false, true));
    socket.on('error', () => this.terminate(id, 'unreachable', false, true));
    socket.on('close', () => this.terminate(id, 'closed', false, true));

    return { ok: true, tunnel: id };
  }

  /** Opens a `home_box` tunnel over an active link to a linked Home box. */
  async openHomeBox(
    sessionId: string,
    link: HomeBoxLink,
  ): Promise<{ ok: true; tunnel: TunnelId } | { ok: false; error: HomeError }> {
    const sessionSet = this.bySession.get(sessionId);
    if (sessionSet && sessionSet.size >= HOME_TUNNELS_PER_SESSION_MAX) {
      return { ok: false, error: { code: 'tunnel', problem: 'too_many' } };
    }
    const boxSet = this.byBox.get(link.box);
    if (boxSet && boxSet.size >= HOME_TUNNELS_PER_LINK_MAX) {
      return { ok: false, error: { code: 'tunnel', problem: 'too_many' } };
    }
    if (!link.isConnected()) {
      return { ok: false, error: { code: 'unreachable', since: link.status().since } };
    }

    const id = newTunnelId();
    const idleTimer = this.startIdleTimer(id);
    const tunnel: HomeBoxTunnel = {
      kind: 'home_box',
      id,
      sessionId,
      box: link.box,
      link,
      nextInSeq: 0,
      nextOutSeq: 0,
      reorder: new Map(),
      idleTimer,
      closed: false,
    };
    this.register(tunnel);

    try {
      await link.openSealedTunnel(id);
    } catch {
      this.terminate(id, 'unreachable', false, false);
      return { ok: false, error: { code: 'unreachable', since: link.status().since } };
    }
    return { ok: true, tunnel: id };
  }

  /** Accepts one sealed piece from the owning session and forwards pieces strictly in `seq` order. */
  async send(
    sessionId: string,
    tunnelId: TunnelId,
    seq: number,
    data: string,
  ): Promise<{ ok: true } | { ok: false; error: HomeError }> {
    const tunnel = this.tunnels.get(tunnelId);
    if (!tunnel || tunnel.sessionId !== sessionId) {
      return { ok: false, error: { code: 'not_found', what: 'tunnel' } };
    }
    if (tunnel.closed) {
      return { ok: false, error: { code: 'tunnel', problem: 'closed' } };
    }

    const bytes = Buffer.from(data, 'base64');
    if (bytes.length === 0 || bytes.length > HOME_SEALED_PIECE_BYTES) {
      this.terminate(tunnelId, 'closed', true, true);
      return { ok: false, error: { code: 'tunnel', problem: 'closed' } };
    }

    // Repeat or gap past HOME_TUNNEL_PIECES_IN_FLIGHT closes the tunnel immediately.
    if (
      seq < tunnel.nextInSeq ||
      tunnel.reorder.has(seq) ||
      seq >= tunnel.nextInSeq + HOME_TUNNEL_PIECES_IN_FLIGHT
    ) {
      this.terminate(tunnelId, 'closed', true, true);
      return { ok: false, error: { code: 'tunnel', problem: 'closed' } };
    }

    tunnel.reorder.set(seq, bytes);
    this.touchIdle(tunnel);

    while (!tunnel.closed && tunnel.reorder.has(tunnel.nextInSeq)) {
      const nextSeq = tunnel.nextInSeq;
      const piece = tunnel.reorder.get(nextSeq) as Buffer;
      tunnel.reorder.delete(nextSeq);
      tunnel.nextInSeq += 1;
      try {
        if (tunnel.kind === 'letters') {
          await writeSocket(tunnel.socket, piece);
        } else {
          await tunnel.link.sendSealedData(tunnel.id, nextSeq, piece.toString('base64'));
        }
      } catch {
        this.terminate(tunnelId, 'unreachable', false, true);
        return { ok: false, error: { code: 'tunnel', problem: 'closed' } };
      }
    }

    return { ok: true };
  }

  /** Closes a tunnel on request from the session that opened it. */
  close(sessionId: string, tunnelId: TunnelId): { ok: true } | { ok: false; error: HomeError } {
    const tunnel = this.tunnels.get(tunnelId);
    if (!tunnel || tunnel.sessionId !== sessionId) {
      return { ok: false, error: { code: 'not_found', what: 'tunnel' } };
    }
    this.terminate(tunnelId, 'closed', true, true);
    return { ok: true };
  }

  /** Delivers one sealed piece arriving from a Home box over its link to the owning session's topic. */
  onLinkSealedData(box: PeerIdString, tunnelId: TunnelId, seq: number, data: string): void {
    const tunnel = this.tunnels.get(tunnelId);
    if (!tunnel || tunnel.closed || tunnel.kind !== 'home_box' || tunnel.box !== box) return;
    if (seq !== tunnel.nextOutSeq) {
      this.terminate(tunnelId, 'closed', true, true);
      return;
    }
    tunnel.nextOutSeq += 1;
    this.touchIdle(tunnel);
    this.emit(homeTunnelTopic(tunnelId), { kind: 'sealed', tunnel: tunnelId, seq, data });
  }

  /** Handles `sealed_close` arriving from a Home box over its link. */
  onLinkSealedClose(box: PeerIdString, tunnelId: TunnelId, why: TunnelClosedWhy): void {
    const tunnel = this.tunnels.get(tunnelId);
    if (!tunnel || tunnel.closed || tunnel.kind !== 'home_box' || tunnel.box !== box) return;
    this.terminate(tunnelId, why, false, true);
  }

  /** Closes every tunnel carried over a Home box's link (e.g. when the link disconnects or unlinks). */
  closeForBox(box: PeerIdString, why: TunnelClosedWhy): void {
    const ids = [...(this.byBox.get(box) ?? [])];
    for (const id of ids) {
      this.terminate(id, why, false, true);
    }
  }

  /** Closes every tunnel owned by a Whombat session when that session ends. */
  closeForSession(sessionId: string): void {
    const ids = [...(this.bySession.get(sessionId) ?? [])];
    for (const id of ids) {
      this.terminate(id, 'closed', true, false);
    }
  }

  /** Closes all active tunnels on server shutdown. */
  closeAll(): void {
    for (const id of [...this.tunnels.keys()]) {
      this.terminate(id, 'closed', true, false);
    }
  }

  private register(tunnel: ActiveTunnel): void {
    this.tunnels.set(tunnel.id, tunnel);
    let sSet = this.bySession.get(tunnel.sessionId);
    if (!sSet) {
      sSet = new Set();
      this.bySession.set(tunnel.sessionId, sSet);
    }
    sSet.add(tunnel.id);
    if (tunnel.kind === 'home_box') {
      let bSet = this.byBox.get(tunnel.box);
      if (!bSet) {
        bSet = new Set();
        this.byBox.set(tunnel.box, bSet);
      }
      bSet.add(tunnel.id);
    }
  }

  private startIdleTimer(id: TunnelId): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.terminate(id, 'idle', true, true);
    }, this.idleMs);
    timer.unref?.();
    return timer;
  }

  private touchIdle(tunnel: ActiveTunnel): void {
    clearTimeout(tunnel.idleTimer);
    tunnel.idleTimer = this.startIdleTimer(tunnel.id);
  }

  private terminate(id: TunnelId, why: TunnelClosedWhy, notifyRemote: boolean, notifyApp: boolean): void {
    const tunnel = this.tunnels.get(id);
    if (!tunnel || tunnel.closed) return;
    tunnel.closed = true;
    clearTimeout(tunnel.idleTimer);
    tunnel.reorder.clear();
    this.tunnels.delete(id);

    const sSet = this.bySession.get(tunnel.sessionId);
    if (sSet) {
      sSet.delete(id);
      if (sSet.size === 0) this.bySession.delete(tunnel.sessionId);
    }
    if (tunnel.kind === 'home_box') {
      const bSet = this.byBox.get(tunnel.box);
      if (bSet) {
        bSet.delete(id);
        if (bSet.size === 0) this.byBox.delete(tunnel.box);
      }
      if (notifyRemote) {
        tunnel.link.closeSealedTunnel(id, why);
      }
    } else {
      if (!tunnel.socket.destroyed) {
        tunnel.socket.destroy();
      }
    }

    if (notifyApp) {
      this.emit(homeTunnelTopic(id), { kind: 'sealed_closed', tunnel: id, why });
    }
  }
}

function writeSocket(socket: Socket, bytes: Buffer): Promise<void> {
  if (socket.destroyed || !socket.writable) return Promise.reject(new Error('Tunnel socket closed'));
  return new Promise((resolve, reject) => {
    socket.write(bytes, (err) => (err ? reject(err) : resolve()));
  });
}

export { HOME_API };
