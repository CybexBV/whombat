/**
 * A made-up Home box on a made-up home network, for fixture mode, the phone's demo and tests: what this Whombat answers
 * to `homeBox.call` (docs/decisions/home.md). One Home box shows six letters (`KXQMTR` first); a wrong try or five
 * minutes give new ones, five wrong tries in a row make it wait a minute; the right letters pair it; unpairing makes it
 * show new letters again, as unpairing on either side does. Every other call is the Home box's, which this one
 * doesn't answer yet (`unknown_call`). Its key and address are the Home API's examples' (`10.100.20.40`).
 */
import {
  HOME_API,
  type HomeError,
  PAIR_LETTERS_ALPHABET,
  PAIR_LETTERS_SECONDS,
  PAIR_TRIES_BEFORE_WAIT,
  type PairedBox,
  pairWaitSeconds,
} from '@whombat/home-api';
import { CALL_EXAMPLES } from '@whombat/home-api/examples';
import { HomeBoxCallOutput } from '@whombat/protocol/session';
import { type HomeBoxApi, homeBoxOutput } from './index';

/**
 * The worlds: `waiting` (nothing paired, one Home box showing letters), `paired` (paired and connected), `unreachable`
 * (paired, but the Home box was unpaired on its own side twelve minutes ago and shows letters again) and `none`
 * (nothing paired, no Home box showing letters).
 */
export const FAKE_HOME_BOX_WORLDS = ['waiting', 'paired', 'unreachable', 'none'] as const;
export type FakeHomeBoxWorld = (typeof FAKE_HOME_BOX_WORLDS)[number];

export function isFakeHomeBoxWorld(value: unknown): value is FakeHomeBoxWorld {
  return (FAKE_HOME_BOX_WORLDS as readonly unknown[]).includes(value);
}

export interface FakeHomeBoxOptions {
  world?: FakeHomeBoxWorld;
  now?: () => Date;
  /** Who pairs, as Whombat names them in `pairedBy`. */
  owner?: string;
  /** The first letters its screen shows. */
  letters?: string;
}

export interface FakeHomeBox {
  /** The session's answer to `homeBox.call`. */
  call(input: unknown): Promise<{ status: number; body: unknown }>;
  /** The letters its screen shows now; null while it is paired, waits or isn't on the network. */
  letters(): string | null;
  /** Unpairs it on the Home box's own side: it shows new letters and stops answering this Whombat. */
  unpairOnBox(): void;
  /** Takes it off the network (`false`) or puts it back. */
  setOnNetwork(on: boolean): void;
}

const EXAMPLE = CALL_EXAMPLES['box.status'].output;
const HANDLE = CALL_EXAMPLES['pair.begin'].output.waiting[0].box;
const ADDRESS = CALL_EXAMPLES['pair.begin'].output.waiting[0].address;

export function createFakeHomeBox(options: FakeHomeBoxOptions = {}): FakeHomeBox {
  const now = options.now ?? (() => new Date());
  const world = options.world ?? 'waiting';
  const iso = (ms = 0) => new Date(now().getTime() + ms).toISOString();
  let seed = 7;
  const nextLetters = () => {
    let out = '';
    for (let i = 0; i < 6; i++) {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      out += PAIR_LETTERS_ALPHABET[seed % PAIR_LETTERS_ALPHABET.length];
    }
    return out;
  };
  const paired = (since: string, state: 'connected' | 'unreachable'): PairedBox => ({
    ...EXAMPLE,
    homeBox: { ...EXAMPLE.homeBox },
    pairedAt: iso(-3 * 86_400_000),
    pairedBy: options.owner ?? EXAMPLE.pairedBy,
    link: { state, since },
  });

  let pairing: PairedBox | null =
    world === 'paired'
      ? paired(iso(-3_600_000), 'connected')
      : world === 'unreachable'
        ? paired(iso(-12 * 60_000), 'unreachable')
        : null;
  /** Whether the Home box itself still keeps this Whombat's key; `unreachable` is one unpaired on its own side. */
  let boxPaired = world === 'paired';
  let onNetwork = world !== 'none';
  let shown = options.letters ?? 'KXQMTR';
  let shownAt = now().getTime();
  let waitingSince = iso();
  let wrong = 0;
  let rounds = 0;
  let waitUntil = 0;

  const showNew = () => {
    shown = nextLetters();
    shownAt = now().getTime();
  };
  const screenLetters = () => {
    if (boxPaired || !onNetwork || now().getTime() < waitUntil) return null;
    if (now().getTime() - shownAt >= PAIR_LETTERS_SECONDS * 1000) showNew();
    return shown;
  };
  const ok = (output: unknown) => ({ status: 200, body: { ok: true, api: HOME_API, output } });
  const refuse = (error: HomeError) => ({ status: 200, body: { ok: false, api: HOME_API, error } });

  const answer = (call: string, input: Record<string, unknown>) => {
    switch (call) {
      case 'box.status':
        return ok(pairing ?? { paired: false });
      case 'pair.begin':
        if (pairing) return refuse({ code: 'already_paired' });
        return ok({
          waiting: screenLetters() !== null ? [{ box: HANDLE, address: ADDRESS, since: waitingSince }] : [],
        });
      case 'pair.prove': {
        if (pairing) return refuse({ code: 'already_paired' });
        if (input.box !== HANDLE || screenLetters() === null) return refuse({ code: 'no_box_waiting' });
        if (input.letters !== shown) {
          wrong += 1;
          if (wrong >= PAIR_TRIES_BEFORE_WAIT) {
            wrong = 0;
            rounds += 1;
            waitUntil = now().getTime() + pairWaitSeconds(rounds) * 1000;
            showNew();
            return refuse({ code: 'too_many_tries', until: new Date(waitUntil).toISOString() });
          }
          showNew();
          return refuse({ code: 'wrong_letters' });
        }
        wrong = 0;
        rounds = 0;
        boxPaired = true;
        pairing = { ...paired(iso(), 'connected'), pairedAt: iso() };
        return ok(pairing);
      }
      case 'unpair':
        if (!pairing) return refuse({ code: 'not_paired' });
        pairing = null;
        // The Home box hears it over the link and forgets this Whombat too, when it can be reached.
        if (onNetwork) {
          boxPaired = false;
          waitingSince = iso();
          showNew();
        }
        return ok({ unpaired: true });
      default:
        if (!pairing) return refuse({ code: 'not_paired' });
        if (pairing.link.state !== 'connected')
          return refuse({ code: 'unreachable', since: pairing.link.since });
        return refuse({ code: 'unknown_call', call: call.slice(0, 64) });
    }
  };

  return {
    async call(raw) {
      const input = (raw ?? {}) as { call?: unknown; input?: unknown };
      const call = typeof input.call === 'string' ? input.call : '';
      return answer(call, (input.input ?? {}) as Record<string, unknown>);
    },
    letters: screenLetters,
    unpairOnBox() {
      if (!boxPaired) return;
      boxPaired = false;
      waitingSince = iso();
      showNew();
      if (pairing) pairing = { ...pairing, link: { state: 'unreachable', since: iso() } };
    },
    setOnNetwork(on) {
      onNetwork = on;
      if (pairing && boxPaired)
        pairing = { ...pairing, link: { state: on ? 'connected' : 'unreachable', since: iso() } };
    },
  };
}

/** The made-up Home box as the pages call it, where there is no session to carry the calls (the phone's demo world). */
export function fakeHomeBoxApi(box: FakeHomeBox): HomeBoxApi {
  return {
    async call(call, input) {
      const { body } = await box.call({ api: HOME_API, call, input });
      return homeBoxOutput(call, HomeBoxCallOutput.parse(body));
    },
  };
}
