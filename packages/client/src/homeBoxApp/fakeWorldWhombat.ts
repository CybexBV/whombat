/**
 * The managed fake world's Whombats as Home API 2 has them answer their own Home calls (docs/decisions/home.md):
 * which Home boxes each links for its person, the Home box showing letters on its network, opening a link, leaving one,
 * the backups it keeps, and the sealed tunnels it carries to the in-page Home box (`fakeWorldBox.ts`). A tunnel only
 * carries bytes: the app's go in by `tunnel.send` in `seq` order, the Home box's come back as `homeBox.message` events
 * (`sealed`, then `sealed_closed`) on the tunnel's own topic, in order and numbered from 0, as the app's tunnel pipe
 * reads them. What a Whombat answers about its links comes from `fakeWorld.ts`'s reads: never anyone else's.
 */
import {
  HOME_API,
  HOME_CALLS,
  HOME_IN_WHOMBAT,
  HOME_SEALED_PIECE_BYTES,
  HOME_TUNNEL_PIECES_IN_FLIGHT,
  type HomeAnswer,
  HomeCall,
  type HomeError,
  homeAnswerOutput,
  homeApiAgreement,
  homeTunnelTopic,
  readCall,
  type TunnelClosedWhy,
} from '@whombat/home-api/v2';
import { type ByteStream, memoryByteStreamPair } from '@whombat/secure-channel';
import { fakeHaCandidates, fakeHaHandOver } from '../homeBox/fakeMigration';
import { decodeBase64, encodeBase64 } from '../homeBox/v2/tunnel-pipe';
import { fakeWorldHomeBoxes, fakeWorldHomeFind, fakeWorldHomeWayOf } from './fakeWorld';
import type { FakeWorldHomeBox } from './fakeWorldBox';

/** The Whombat that answers, and who asks it. */
export interface FakeWorldWhombatAsker {
  /** The fake world's device id of the Whombat. */
  device: string;
  /** The Whombat's own key. */
  key: string;
  /** The asking session's endpoint key: a tunnel is that session's alone. */
  endpoint: string;
  /** The asker owns the Whombat: its links are theirs. */
  owner: boolean;
}

export interface FakeWorldWhombatsOptions {
  /** The in-page Home box, or null when the journey picked none. */
  box: () => FakeWorldHomeBox | null;
  /** A realtime event from one Whombat on a topic. */
  publish: (device: string, topic: string, event: { type: string; [k: string]: unknown }) => void;
  now?: () => Date;
}

export interface FakeWorldWhombats {
  /** A Whombat's answer to `homeBox.call` (`HomeAnswer`); right away, so tunnel pieces keep their order. */
  call(asker: FakeWorldWhombatAsker, input: unknown): HomeAnswer;
  /** Ends every tunnel, as when the Home box goes out of reach. */
  closeAll(why: TunnelClosedWhy): void;
  /** A Whombat tells its person on `topic` (`me:<principal>`) that its links changed: read `boxes` again. */
  linksChanged(device: string, topic: string): void;
  /** Tunnels open now. */
  open(): number;
}

interface Tunnel {
  id: string;
  device: string;
  endpoint: string;
  end: ByteStream;
  /** The next `seq` from the app, and the pieces that came ahead of their turn. */
  inSeq: number;
  ahead: Map<number, Uint8Array>;
  outSeq: number;
  closed: boolean;
}

const BASE64URL = /[+/=]/g;

/** The fake world's Whombats' Home calls over the in-page Home box. */
export function createFakeWorldWhombats(options: FakeWorldWhombatsOptions): FakeWorldWhombats {
  const now = options.now ?? (() => new Date());
  const tunnels = new Map<string, Tunnel>();

  const event = (message: Record<string, unknown> & { kind: string }) => ({
    type: HOME_IN_WHOMBAT.event,
    api: HOME_API,
    message,
  });
  const end = (tunnel: Tunnel, why: TunnelClosedWhy, tellApp: boolean) => {
    if (tunnel.closed) return;
    tunnel.closed = true;
    tunnels.delete(tunnel.id);
    if (tellApp)
      options.publish(
        tunnel.device,
        homeTunnelTopic(tunnel.id),
        event({ kind: 'sealed_closed', tunnel: tunnel.id, why }),
      );
    tunnel.end.abort(new Error(`Tunnel ${why}`));
  };

  /** Carries the Home box's bytes to the app: pieces of at most 32 KiB, numbered from 0. */
  const carry = async (tunnel: Tunnel) => {
    try {
      for (;;) {
        const chunk = await tunnel.end.read();
        if (chunk === null || tunnel.closed) break;
        for (let off = 0; off < chunk.byteLength; off += HOME_SEALED_PIECE_BYTES) {
          const piece = chunk.subarray(off, Math.min(chunk.byteLength, off + HOME_SEALED_PIECE_BYTES));
          options.publish(
            tunnel.device,
            homeTunnelTopic(tunnel.id),
            event({ kind: 'sealed', tunnel: tunnel.id, seq: tunnel.outSeq++, data: encodeBase64(piece) }),
          );
        }
      }
    } catch {
      // The Home box's end went away.
    }
    end(tunnel, 'closed', true);
  };

  const open = (asker: FakeWorldWhombatAsker, channel: 'letters' | 'app', box: FakeWorldHomeBox): string => {
    const id = `tn_${encodeBase64(crypto.getRandomValues(new Uint8Array(16))).replace(BASE64URL, (c) =>
      c === '+' ? '-' : c === '/' ? '_' : '',
    )}`;
    const [boxEnd, whombatEnd] = memoryByteStreamPair();
    const tunnel: Tunnel = {
      id,
      device: asker.device,
      endpoint: asker.endpoint,
      end: whombatEnd,
      inSeq: 0,
      ahead: new Map(),
      outSeq: 0,
      closed: false,
    };
    tunnels.set(id, tunnel);
    box.accept(channel, boxEnd, 'app');
    void carry(tunnel);
    return id;
  };

  /** The app's next piece; one ahead of its turn waits for those before it, a repeat or a gap closes the tunnel. */
  const send = (tunnel: Tunnel, seq: number, data: string): HomeError | null => {
    if (seq < tunnel.inSeq || seq >= tunnel.inSeq + HOME_TUNNEL_PIECES_IN_FLIGHT || tunnel.ahead.has(seq)) {
      end(tunnel, 'closed', true);
      return { code: 'tunnel', problem: 'closed' };
    }
    tunnel.ahead.set(seq, decodeBase64(data));
    try {
      for (let next = tunnel.ahead.get(tunnel.inSeq); next; next = tunnel.ahead.get(tunnel.inSeq)) {
        tunnel.ahead.delete(tunnel.inSeq);
        tunnel.inSeq += 1;
        tunnel.end.write(next);
      }
    } catch {
      end(tunnel, 'closed', true);
      return { code: 'tunnel', problem: 'closed' };
    }
    return null;
  };

  const answer = (asker: FakeWorldWhombatAsker, call: string, input: Record<string, unknown>) => {
    const box = options.box();
    const home = box?.home() ?? null;
    const at = now();
    const ownTunnel = (): Tunnel | null => {
      const t = tunnels.get(String(input.tunnel));
      return t && t.endpoint === asker.endpoint && t.device === asker.device ? t : null;
    };
    switch (call) {
      case 'boxes':
        return { boxes: fakeWorldHomeBoxes(home, asker.key, at) };
      case 'boxes.add': {
        const linked = fakeWorldHomeBoxes(home, asker.key, at).find((b) => b.box === input.box);
        return linked ?? ({ code: 'not_linked' } satisfies HomeError);
      }
      case 'join.find':
        return { waiting: fakeWorldHomeFind(home, asker.device) };
      case 'unlink': {
        if (!box || input.box !== box.key) return { code: 'not_linked' } satisfies HomeError;
        return box.unlink(asker.key) ?? { unlinked: true };
      }
      case 'tunnel.open': {
        const to = input as { to: 'letters' | 'home_box'; box: string };
        if (!box || !home) return { code: 'no_box_waiting' } satisfies HomeError;
        if (to.to === 'letters') {
          const shown = fakeWorldHomeFind(home, asker.device).some((f) => f.box === to.box);
          if (!shown) return { code: 'no_box_waiting' } satisfies HomeError;
          return { tunnel: open(asker, 'letters', box), route: 'whombat' };
        }
        if (to.box !== home.key || fakeWorldHomeWayOf(home, asker.key)?.way.kind !== 'whombat')
          return { code: 'not_linked' } satisfies HomeError;
        if (!home.reachable) return { code: 'unreachable', since: at.toISOString() } satisfies HomeError;
        return { tunnel: open(asker, 'app', box), route: 'whombat' };
      }
      case 'tunnel.send': {
        const tunnel = ownTunnel();
        if (!tunnel) return { code: 'not_found', what: 'tunnel' } satisfies HomeError;
        return send(tunnel, Number(input.seq), String(input.data)) ?? { sent: true };
      }
      case 'tunnel.close': {
        const tunnel = ownTunnel();
        if (!tunnel) return { code: 'not_found', what: 'tunnel' } satisfies HomeError;
        end(tunnel, 'closed', false);
        return { closed: true };
      }
      case 'backups':
        return { backups: [], place: false };
      case 'backups.delete':
        return { code: 'not_found', what: 'backup' } satisfies HomeError;
      // The move from Home Assistant: every Whombat that links the Home box reaches the same made-up Home Assistant.
      case 'ha.candidates': {
        const linked = box && home && fakeWorldHomeWayOf(home, asker.key)?.way.kind === 'whombat';
        return linked ? fakeHaCandidates(box.migration.found(), at) : { candidates: [] };
      }
      case 'ha.handOver': {
        const found = home ? fakeWorldHomeWayOf(home, asker.key) : null;
        if (!box || !home || input.box !== home.key || found?.way.kind !== 'whombat')
          return { code: 'not_linked' } satisfies HomeError;
        if (found.person.role === 'member') return { code: 'not_allowed', need: 'admin' } satisfies HomeError;
        return fakeHaHandOver(String(input.connection), home.name);
      }
      default:
        return { code: 'unknown_call', call } satisfies HomeError;
    }
  };

  return {
    call(asker, raw) {
      const parsed = HomeCall.safeParse(raw);
      if (!parsed.success)
        return { ok: false, api: HOME_API, error: { code: 'invalid_input', paths: ['(input)'] } };
      const agreement = homeApiAgreement(parsed.data.api, HOME_API);
      if (!agreement.ok)
        return {
          ok: false,
          api: HOME_API,
          error: { code: 'unsupported_version', homeBox: HOME_API, whoMustUpdate: agreement.whoMustUpdate },
        };
      const read = readCall('whombat', parsed.data.call, parsed.data.input, agreement.minor, HOME_API.minor);
      if (!read.ok) return { ok: false, api: HOME_API, error: read.error };
      if (HOME_CALLS[read.call].whombatOwner && !asker.owner)
        return { ok: false, api: HOME_API, error: { code: 'not_allowed', need: 'owner' } };
      const out = answer(asker, read.call, (read.input ?? {}) as Record<string, unknown>);
      if (out && typeof out === 'object' && 'code' in out) return { ok: false, api: HOME_API, error: out };
      return { ok: true, api: HOME_API, output: homeAnswerOutput(read.call, out) };
    },
    closeAll(why) {
      for (const tunnel of [...tunnels.values()]) end(tunnel, why, true);
    },
    linksChanged(device, topic) {
      options.publish(device, topic, event({ kind: 'links' }));
    },
    open: () => tunnels.size,
  };
}
