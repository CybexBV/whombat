/**
 * The Home box's issues for Whombat's Inbox, read once (Home API 2.44, docs/contracts/home-inbox.md).
 *
 * One sealed channel (`HOME_APP_PROLOGUE`) pinned to the Home box's key, with a key made for this read alone. After the
 * Home box's `app_ready` says 2.44 or later, the app sends `app_inbox_start` (never `app_hello`) so the Home box waits
 * for a touch, the person's passkey signs `homeInboxChallenge`, the app sends `app_inbox` and reads the one answer, then
 * closes. Nothing is kept: not the key, not the touch, not a session. An older Home box is never asked; the caller
 * offers the web overview instead.
 *
 * Pure: zero Node-only imports; runs identically in web browsers, React Native, and Node.
 */
import {
  AppFrame,
  AppInbox,
  AppInboxReply,
  AppInboxStart,
  HOME_API,
  HOME_APP_PROLOGUE,
  HOME_INBOX_TOUCH_SECONDS,
  HOME_LINK_FRAME_MAX_BYTES,
  HomeApiVersion,
  type HomeInboxSummary,
  homeInboxChallenge,
  homeInboxSpoken,
  type PasskeyAssertion,
  type PeerIdString,
  type WhoMustUpdate,
} from '@whombat/home-api/v2';
import { base64urlEncode } from '@whombat/protocol';
import {
  generateIdentity,
  type Identity,
  type InitiatorOptions,
  openInitiator,
  type SecureConnection,
} from '@whombat/secure-channel';
import type { HomeBoxReach } from './boxes';
import type { HomeRouteOpener, HomeSealedPipe } from './session';
import { pipeByteStream } from './tunnel-pipe';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** What the passkey signs for one read, and when to stop asking. */
export interface HomeInboxSignRequest {
  /** The Home box asked, by its pinned key. */
  readonly homeBoxPeerId: PeerIdString;
  /** The key made for this read alone. */
  readonly appPeerId: string;
  /** The Home box's nonce for this channel. */
  readonly nonce: string;
  /** `homeInboxChallenge` of the three, base64url: what WebAuthn's `challenge` takes. */
  readonly challenge: string;
  /** The home's name as the Home box said it in `app_ready`, for the prompt. */
  readonly home: string;
  /**
   * Aborted once the touch is no longer wanted (it came, its time is over, the Home box answered or closed first, the
   * caller stopped): close the prompt.
   */
  readonly signal: AbortSignal;
}

/** Asks the person's passkey for an assertion over `request.challenge`; `undefined` when they didn't give one. */
export type HomeInboxSigner = (
  request: HomeInboxSignRequest,
) => Promise<PasskeyAssertion | undefined> | PasskeyAssertion | undefined;

export interface ReadHomeInboxSummaryOptions {
  /** The Home box's key: the channel opens only to it. */
  readonly box: PeerIdString;
  /** Ways to reach it, tried one at a time in order until one says `app_ready`. */
  readonly reach: readonly HomeBoxReach[];
  readonly openRoute: HomeRouteOpener;
  readonly sign: HomeInboxSigner;
  /** This app's Home API (tests make it older). */
  readonly api?: HomeApiVersion;
  /** Makes the read's own key; default `generateIdentity`. Never the app's Home or Whombat key. */
  readonly makeIdentity?: () => Promise<Identity>;
  /** For one route: opening it, the handshake and `app_ready` together. Default 10 s. */
  readonly openTimeoutMs?: number;
  /** For the person's touch. Default and most `HOME_INBOX_TOUCH_SECONDS` (2 min): the Home box waits no longer. */
  readonly signTimeoutMs?: number;
  /** From sending `app_inbox` to the Home box's answer. Default 15 s. */
  readonly replyTimeoutMs?: number;
  /** Stops the read (the Inbox closed): it answers `cancelled`. */
  readonly signal?: AbortSignal;
  readonly crypto?: InitiatorOptions['crypto'];
}

/**
 * How one read went. `summary`: what needs the owner now. `unsupported`: the Home box (or this app) doesn't speak
 * 2.44 of the same major, so nothing was asked: offer the web overview. `refused`: the Home box didn't take the touch
 * as its owner's. `cancelled`: no usable touch came, or the caller stopped. `unreachable`: no route opened to the pinned
 * Home box, or it went quiet or closed before answering. `malformed`: it answered something outside the contract.
 * Anything but `summary` means the Inbox drops what it showed for this Home box.
 */
export type HomeInboxRead =
  | { readonly kind: 'summary'; readonly box: PeerIdString; readonly summary: HomeInboxSummary }
  /** `api`: the Home box's version, as it said it. */
  | { readonly kind: 'unsupported'; readonly api: HomeApiVersion; readonly whoMustUpdate: WhoMustUpdate }
  | { readonly kind: 'refused'; readonly reason: 'passkey' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'unreachable' }
  | { readonly kind: 'malformed' };

/** One issue for the Inbox: what needs the owner, and how many. */
export interface HomeInboxIssue {
  readonly kind: 'joins' | 'backup_late' | 'devices' | 'paused';
  readonly count: number;
}

/** The summary's issues, in the order the Inbox lists them; nothing for a home that needs nothing. */
export function homeInboxIssues(summary: HomeInboxSummary): readonly HomeInboxIssue[] {
  const issues: HomeInboxIssue[] = [];
  if (summary.joins > 0) issues.push({ kind: 'joins', count: summary.joins });
  if (summary.backupLate) issues.push({ kind: 'backup_late', count: 1 });
  if (summary.devices > 0) issues.push({ kind: 'devices', count: summary.devices });
  if (summary.paused) issues.push({ kind: 'paused', count: 1 });
  return issues;
}

const TIMED_OUT = Symbol('timed out');
const STOPPED = Symbol('stopped');

/** `work`, or which came first: its time running out or `signal`. A late result is left to `late`. */
function within<T>(
  work: Promise<T>,
  ms: number,
  signal: AbortSignal | undefined,
  late?: (value: T) => void,
): Promise<T | typeof TIMED_OUT | typeof STOPPED> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = () => {
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      finish();
      resolve(STOPPED);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      finish();
      resolve(TIMED_OUT);
    }, ms);
    if (signal?.aborted) {
      onAbort();
    } else {
      signal?.addEventListener('abort', onAbort, { once: true });
    }
    work.then(
      (value) => {
        if (settled) {
          late?.(value);
          return;
        }
        finish();
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        finish();
        reject(err);
      },
    );
  });
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    return undefined;
  }
}

/** A Home box of another major: whoever has the lower one must update. */
function unsupported(api: HomeApiVersion, own: HomeApiVersion): HomeInboxRead {
  return { kind: 'unsupported', api, whoMustUpdate: own.major < api.major ? 'whombat' : 'home_box' };
}

const UNREACHABLE = { kind: 'unreachable' } as const;
const CANCELLED = { kind: 'cancelled' } as const;
const MALFORMED = { kind: 'malformed' } as const;

/** What the Home box said next, or `null` once it closed or the channel failed. Never rejects. */
function heard(channel: SecureConnection): Promise<Uint8Array | null> {
  return channel.receive().then(
    (bytes) => bytes,
    () => null,
  );
}

/**
 * The read's outcome from the Home box's answer. Before the touch it may only refuse the start (a summary then is
 * outside the contract); after it, the summary or a refusal.
 */
function outcome(box: PeerIdString, raw: Uint8Array | null, touched: boolean): HomeInboxRead {
  if (raw === null) return UNREACHABLE;
  const reply = AppInboxReply.safeParse(parseJson(raw));
  if (!reply.success) return MALFORMED;
  const answer = reply.data;
  if (answer.t === 'app_inbox_summary') {
    if (!touched) return MALFORMED;
    const { t: _, ...summary } = answer;
    return { kind: 'summary', box, summary };
  }
  if (answer.reason === 'unsupported_version') {
    return { kind: 'unsupported', api: answer.api, whoMustUpdate: answer.whoMustUpdate };
  }
  return { kind: 'refused', reason: answer.reason };
}

/**
 * Reads what needs the owner on one Home box, once, for Whombat's Inbox. Never throws. Routes are tried in order only
 * until one opens to the pinned Home box; once the person is asked for their touch, no other route is tried, so one
 * read is at most one touch. While they are asked the read keeps listening: when the Home box answers or closes first,
 * the prompt closes and the read ends with it.
 */
export async function readHomeInboxSummary(options: ReadHomeInboxSummaryOptions): Promise<HomeInboxRead> {
  const own = options.api ?? HOME_API;
  const openTimeoutMs = options.openTimeoutMs ?? 10_000;
  // The Home box waits for the touch only so long after `app_inbox_start`: asking longer would end unanswered.
  const touchMaxMs = HOME_INBOX_TOUCH_SECONDS * 1000;
  const signTimeoutMs = Math.max(1, Math.min(options.signTimeoutMs ?? touchMaxMs, touchMaxMs));
  const replyTimeoutMs = options.replyTimeoutMs ?? 15_000;
  const { signal } = options;
  if (signal?.aborted) return CANCELLED;

  let identity: Identity;
  try {
    identity = await (options.makeIdentity ?? generateIdentity)();
  } catch {
    return UNREACHABLE;
  }

  for (const reach of options.reach) {
    if (signal?.aborted) return CANCELLED;
    let pipe: HomeSealedPipe | null = null;
    let channel: SecureConnection | null = null;
    let asked = false;
    const closeAll = async () => {
      const ch = channel;
      channel = null;
      if (ch) await ch.close().catch(() => ch.abort(new Error('Home inbox read closed')));
      await pipe?.close().catch(() => {});
    };
    try {
      const deadline = Date.now() + openTimeoutMs;
      const left = () => Math.max(1, deadline - Date.now());

      const opened = await within(
        Promise.resolve().then(() => options.openRoute(options.box, reach)),
        left(),
        signal,
        (lateFor) => void lateFor.close().catch(() => {}),
      );
      if (opened === STOPPED) return CANCELLED;
      if (opened === TIMED_OUT) continue;
      pipe = opened;

      const shaken = await within(
        openInitiator({
          stream: pipeByteStream(pipe),
          identity,
          expectedAppliancePeerId: options.box,
          prologue: HOME_APP_PROLOGUE,
          limits: { handshakeTimeoutMs: left(), maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
          ...(options.crypto ? { crypto: options.crypto } : {}),
        }),
        left(),
        signal,
        (lateCh) => lateCh.abort(new Error('Home inbox read gave up')),
      );
      if (shaken === STOPPED) return CANCELLED;
      if (shaken === TIMED_OUT) continue;
      channel = shaken;

      const readyRaw = await within(shaken.receive(), left(), signal);
      if (readyRaw === STOPPED) return CANCELLED;
      if (readyRaw === TIMED_OUT || readyRaw === null) continue;

      // The pinned Home box answers from here on: whatever it says is this read's outcome.
      const readyFrame = parseJson(readyRaw);
      const ready = AppFrame.safeParse(readyFrame);
      if (!ready.success || ready.data.t !== 'app_ready') {
        // A Home box of another major may say only its version: that's a version, not nonsense.
        const api = HomeApiVersion.safeParse((readyFrame as { api?: unknown } | null | undefined)?.api);
        return api.success && api.data.major !== own.major ? unsupported(api.data, own) : MALFORMED;
      }
      const { api, nonce, homeBox } = ready.data;
      if (api.major !== own.major) return unsupported(api, own);
      if (!homeInboxSpoken(api)) return { kind: 'unsupported', api, whoMustUpdate: 'home_box' };
      if (!homeInboxSpoken(own)) return { kind: 'unsupported', api, whoMustUpdate: 'whombat' };

      // Say a touch is coming before asking for it, so the Home box waits for it (once, for this read alone) instead
      // of closing after a session's short first-frame time.
      const start = AppInboxStart.parse({
        t: 'app_inbox_start',
        api: { major: own.major, minor: own.minor },
      });
      const started = await within(shaken.send(encoder.encode(JSON.stringify(start))), left(), signal);
      if (started === STOPPED) return CANCELLED;
      if (started === TIMED_OUT) continue;
      // From here the Home box's next word, or its closing, ends the read, during the touch as after it.
      const next = heard(shaken);

      asked = true;
      const asking = new AbortController();
      const stopAsking = () => asking.abort();
      signal?.addEventListener('abort', stopAsking, { once: true });
      let first:
        | { readonly touch: PasskeyAssertion | undefined }
        | { readonly box: Uint8Array | null }
        | typeof TIMED_OUT
        | typeof STOPPED;
      try {
        const read = { homeBoxPeerId: options.box, appPeerId: identity.peerId, nonce };
        const signing = Promise.resolve()
          .then(() =>
            options.sign({
              ...read,
              challenge: base64urlEncode(homeInboxChallenge(read)),
              home: homeBox.name,
              signal: asking.signal,
            }),
          )
          .then(
            (touch) => ({ touch }),
            () => ({ touch: undefined }),
          );
        first = await within(Promise.race([signing, next.then((box) => ({ box }))]), signTimeoutMs, signal);
      } finally {
        signal?.removeEventListener('abort', stopAsking);
        asking.abort();
      }
      if (first === STOPPED || first === TIMED_OUT) return CANCELLED;
      // The Home box refused the start, closed or went away while the person was asked: the prompt is closed above.
      if ('box' in first) return outcome(options.box, first.box, false);
      if (first.touch === undefined) return CANCELLED;
      const request = AppInbox.safeParse({ t: 'app_inbox', passkey: first.touch });
      if (!request.success) return CANCELLED;

      const replyDeadline = Date.now() + replyTimeoutMs;
      const sent = await within(
        shaken.send(encoder.encode(JSON.stringify(request.data))),
        replyTimeoutMs,
        signal,
      );
      if (sent === STOPPED) return CANCELLED;
      if (sent === TIMED_OUT) return UNREACHABLE;
      const replyRaw = await within(next, Math.max(1, replyDeadline - Date.now()), signal);
      if (replyRaw === STOPPED) return CANCELLED;
      if (replyRaw === TIMED_OUT) return UNREACHABLE;
      return outcome(options.box, replyRaw, true);
    } catch {
      // Before the touch a route that fails is only that route; after it nothing else is tried.
      if (!asked) continue;
      return UNREACHABLE;
    } finally {
      await closeAll();
    }
  }
  return signal?.aborted ? CANCELLED : UNREACHABLE;
}
