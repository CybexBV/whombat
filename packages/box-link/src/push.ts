/**
 * Push through Whombat Link, the same on Whombat and Whombat Home. A box asks control to wake its people's devices with
 * `PushRequest`s (`@whombat/control-contracts/device`); control sends them through APNs, FCM and Web Push and keeps
 * nothing of them.
 *
 * What leaves the box is a generic kind, keyed hashes as the ref and the collapse key (never an id), the devices'
 * opaque handles and at most a short preview, which a person can turn off. This module turns what a box decided (the
 * people, their devices, whether each sees previews and takes urgent pushes) into those requests, and sends them the
 * way the box reaches control. It also settles a phone's token registration the same way on both boxes. Who gets a
 * push stays with each box; whether Link may send at all is `./link`'s rule, which each box applies.
 *
 * It imports only the push contract, so Home can copy it with the contracts' `device/push.ts` and `common.ts`.
 */
import {
  PUSH_MAX_HANDLES,
  PUSH_PREVIEW_BODY_MAX,
  PUSH_PREVIEW_TITLE_MAX,
  PushHandle,
  type PushKind,
  type PushPreview,
  PushRequest,
  PushResult,
  pushRefFor,
} from '@whombat/control-contracts/device';

/** The title when there is nothing else to say: a preview whose own title is empty once cleaned. */
export const GENERIC_PUSH_TITLE = 'Whombat';

/** How long control keeps trying to deliver a push, in seconds: an hour. */
export const PUSH_TTL_S = 3_600;

/** The longest the contract lets control keep trying: a day. */
const PUSH_TTL_MAX_S = 86_400;

/* The preview's two lines --------------------------------------------------------------------------------------- */

const DROPPED = /[\p{Cf}\p{Cs}]/u;
const SPACE = /[\p{Cc}\p{Z}\s]/u;
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

/**
 * One preview line of at most `max` code points, as the contract's `PushPreview` takes it: whitespace, separators and
 * controls (newlines, tabs, NBSP) become one space, format characters (zero-width joiners, bidi marks, BOM) and lone
 * surrogates go, spaces collapse and the ends are trimmed. A longer line is cut at a character boundary with “…” as
 * its last code point.
 */
export function previewLine(text: string, max: number): string {
  let out = '';
  // `for…of` walks code points; a lone surrogate comes as itself.
  for (const ch of text) {
    if (DROPPED.test(ch)) continue;
    out += SPACE.test(ch) ? ' ' : ch;
  }
  out = out.replace(/ {2,}/g, ' ').trim();
  if (countCodePoints(out) <= max) return out;
  let kept = '';
  let size = 0;
  for (const { segment } of graphemes.segment(out)) {
    const n = countCodePoints(segment);
    if (size + n > max - 1) break;
    kept += segment;
    size += n;
  }
  // A single grapheme longer than the line (a run of combining marks): cut by code point.
  if (kept === '') kept = [...out].slice(0, max - 1).join('');
  return `${kept.trimEnd()}…`;
}

function countCodePoints(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/** The title line, never empty: `fallback` (“Whombat” unless the box names itself) when nothing is left. */
export function previewTitle(text: string, fallback: string = GENERIC_PUSH_TITLE): string {
  return (
    previewLine(text, PUSH_PREVIEW_TITLE_MAX) ||
    previewLine(fallback, PUSH_PREVIEW_TITLE_MAX) ||
    GENERIC_PUSH_TITLE
  );
}

/** The text line (may be empty). */
export function previewBody(text: string): string {
  return previewLine(text, PUSH_PREVIEW_BODY_MAX);
}

/** A notification's two lines as written, made into a valid `PushPreview`. */
export function pushPreview(
  lines: { readonly title: string; readonly body: string },
  fallbackTitle?: string,
): PushPreview {
  return { title: previewTitle(lines.title, fallbackTitle), body: previewBody(lines.body) };
}

/* Keyed hashes -------------------------------------------------------------------------------------------------- */

/** What a keyed hash stands in for: the request's `ref` or its `collapseKey`. */
export type PushHashPurpose = 'ref' | 'collapse';

/**
 * A push's keyed hash: the contract's `pushRefFor` (HMAC-SHA256 with a key of the box's own, at least 32 bytes, as 22
 * base64url characters) of `<purpose>:<value>`. What reaches Apple and Google is neither an id nor anything made from
 * one without the key; a tapped ref is matched by hashing again, never reversed.
 */
export function pushHash(key: Uint8Array, purpose: PushHashPurpose, value: string): string {
  return pushRefFor(key, `${purpose}:${value}`);
}

/* Requests ------------------------------------------------------------------------------------------------------ */

/** One push as the box decided it, before it is cut into requests. */
export interface PushDraft {
  readonly kind: PushKind;
  /** What it is about inside the box (an inbox item, `approval:<id>`): only its keyed hash leaves, as the `ref`. */
  readonly what: string;
  /**
   * Pushes of one group replace each other on the phone (a conversation thread, an approval); absent: `what`. Only its
   * keyed hash leaves, as the `collapseKey`.
   */
  readonly group?: string;
  /** The two lines the phone shows, as written (cleaned and shortened here); absent: its generic text for `kind`. */
  readonly preview?: { readonly title: string; readonly body: string } | null;
  /** The title when the preview's own is empty once cleaned (default “Whombat”). */
  readonly fallbackTitle?: string;
  /** Takes the group's notification off the phone instead of showing one: silent, so no preview and never urgent. */
  readonly clear?: boolean;
  /** Reaches the person now (time-sensitive on iOS, high priority on Android), where they take urgent pushes. */
  readonly urgent?: boolean;
  /** How long control keeps trying, in seconds: an hour unless given, at most a day. */
  readonly ttlS?: number;
}

/** One person's devices and their own choices about pushes. */
export interface PushRecipient {
  /** Their devices' control handles. Empty and malformed ones are skipped; a handle that comes twice goes once. */
  readonly handles: Iterable<string | null | undefined>;
  /** False: they turned previews off, so their devices show the phone's generic text for the kind. Default true. */
  readonly previews?: boolean;
  /** False: an urgent push reaches them as an ordinary one. Default true. */
  readonly urgent?: boolean;
}

/**
 * The requests for one push, each checked against the contract: every device once, at most `PUSH_MAX_HANDLES` to a
 * request. Devices of people with previews off get a request without the preview, and an urgent push is urgent only
 * for people who take that. A device two people share (two accounts in one app) shows text only when both allow it,
 * and is urgent only when both take it. Every request carries the same keyed `ref` and `collapseKey`. No devices: no
 * requests.
 */
export function pushRequests(
  key: Uint8Array,
  draft: PushDraft,
  recipients: readonly PushRecipient[],
): PushRequest[] {
  const devices = new Map<string, { previews: boolean; urgent: boolean }>();
  for (const recipient of recipients) {
    const previews = recipient.previews !== false;
    const urgent = recipient.urgent !== false;
    for (const handle of recipient.handles) {
      // A malformed handle would make control refuse the whole request, and with it everyone else's devices.
      if (!handle || !PushHandle.safeParse(handle).success) continue;
      const seen = devices.get(handle);
      devices.set(
        handle,
        seen ? { previews: seen.previews && previews, urgent: seen.urgent && urgent } : { previews, urgent },
      );
    }
  }
  if (devices.size === 0) return [];

  const clear = draft.clear === true;
  const preview = !clear && draft.preview ? pushPreview(draft.preview, draft.fallbackTitle) : null;
  const urgent = !clear && draft.urgent === true;
  const ref = pushHash(key, 'ref', draft.what);
  const collapseKey = pushHash(key, 'collapse', draft.group ?? draft.what);
  const ttlS = pushTtl(draft.ttlS);

  // Devices that get the same request, in the order first seen.
  const alike = new Map<string, { preview: boolean; urgent: boolean; handles: string[] }>();
  for (const [handle, device] of devices) {
    const withPreview = preview !== null && device.previews;
    const withUrgent = urgent && device.urgent;
    const id = `${withPreview}:${withUrgent}`;
    const same = alike.get(id) ?? { preview: withPreview, urgent: withUrgent, handles: [] };
    same.handles.push(handle);
    alike.set(id, same);
  }

  const requests: PushRequest[] = [];
  for (const same of alike.values()) {
    for (let i = 0; i < same.handles.length; i += PUSH_MAX_HANDLES) {
      requests.push(
        PushRequest.parse({
          kind: draft.kind,
          ref,
          handles: same.handles.slice(i, i + PUSH_MAX_HANDLES),
          collapseKey,
          ttlS,
          ...(clear ? { clear: true } : {}),
          ...(same.preview && preview ? { preview } : {}),
          ...(same.urgent ? { urgent: true } : {}),
        }),
      );
    }
  }
  return requests;
}

function pushTtl(ttlS: number | undefined): number {
  if (ttlS === undefined || !Number.isFinite(ttlS)) return PUSH_TTL_S;
  return Math.max(0, Math.min(PUSH_TTL_MAX_S, Math.round(ttlS)));
}

/**
 * A request as it may still go, just before it goes: a person, a phone or a choice can change while control handles an
 * earlier batch, so the box asks again who it would push now (`recipients`, built the way it built the requests). Only
 * handles still among them stay, and of those a request with a preview keeps only devices of people who still take
 * previews, an urgent one only devices of people who still take urgent pushes; a device two people share needs both.
 * Null when no device is left. It never adds a device the request didn't name.
 */
export function narrowPushRequest(
  request: PushRequest,
  recipients: readonly PushRecipient[],
): PushRequest | null {
  const allowed = new Set<string>();
  const refused = new Set<string>();
  for (const recipient of recipients) {
    const refuses =
      (request.preview !== undefined && recipient.previews === false) ||
      (request.urgent === true && recipient.urgent === false);
    for (const handle of recipient.handles) {
      if (!handle) continue;
      allowed.add(handle);
      if (refuses) refused.add(handle);
    }
  }
  const handles = request.handles.filter((handle) => allowed.has(handle) && !refused.has(handle));
  if (handles.length === 0) return null;
  return handles.length === request.handles.length ? request : { ...request, handles };
}

/* Phones' tokens ------------------------------------------------------------------------------------------------ */

/**
 * A phone's or browser's push token as a box keeps it: the protocol's `NativePushToken` (Whombat) or Home's
 * `HomePushToken`, the same flat shape the box hands control in `push.register`.
 */
export interface PushTokenLike {
  readonly platform: string;
  readonly token: string;
  readonly appId: string;
  readonly webPush?:
    | { readonly p256dh: string; readonly auth: string; readonly expirationTime: number | null }
    | undefined;
}

/** Whether two tokens are the same registration: control answers the same handle for the same token. */
export function samePushToken(a: PushTokenLike, b: PushTokenLike): boolean {
  if (a.platform !== b.platform || a.token !== b.token || a.appId !== b.appId) return false;
  if (!a.webPush && !b.webPush) return true;
  if (!a.webPush || !b.webPush) return false;
  return (
    a.webPush.p256dh === b.webPush.p256dh &&
    a.webPush.auth === b.webPush.auth &&
    a.webPush.expirationTime === b.webPush.expirationTime
  );
}

/**
 * What to do with the handle control answered for a token (`push.register`):
 * - `store`: the device still has that token and no handle: keep this one;
 * - `held`: it already has a handle for that token (two registrations at once): keep that one;
 * - `stale`: the device is gone (removed, revoked, its person removed) or gave another token meanwhile.
 * `unregister` is the handle that belongs to nobody now, for `push.unregister` while control knows the box: the new one
 * unless the device keeps that very handle (control answers the same handle for the same token).
 */
export type PushHandleSettlement =
  | { readonly kind: 'store'; readonly unregister: null }
  | { readonly kind: 'held'; readonly unregister: string | null }
  | { readonly kind: 'stale'; readonly unregister: string | null };

/**
 * Settles a registration against the device as the box has it now, read after control answered (in the same
 * transaction as the write, where the box has one): `current` null when the device is gone.
 */
export function settlePushHandle(
  current: { readonly token: PushTokenLike | null; readonly handle: string | null } | null,
  registered: PushTokenLike,
  handle: string,
): PushHandleSettlement {
  if (!current?.token || !samePushToken(current.token, registered)) {
    return { kind: 'stale', unregister: current?.handle === handle ? null : handle };
  }
  if (current.handle) return { kind: 'held', unregister: current.handle === handle ? null : handle };
  return { kind: 'store', unregister: null };
}

/* Sending ------------------------------------------------------------------------------------------------------- */

/**
 * Control's answer to one request, checked: a `PushResult` that accepted no more devices than the request named, with
 * only the request's own handles as invalid, each once, so a wrong answer can never make the box forget another
 * device. Throws for anything else.
 */
export function checkPushResult(request: Pick<PushRequest, 'handles'>, raw: unknown): PushResult {
  const result = PushResult.parse(raw);
  if (result.accepted > request.handles.length) {
    throw new Error('push: control accepted more devices than the request named');
  }
  const named = new Set(request.handles);
  return { ...result, invalidHandles: [...new Set(result.invalidHandles.filter((h) => named.has(h)))] };
}

/** What came of one push's requests, together. */
export interface PushOutcome {
  /** Devices control took the push for. */
  readonly accepted: number;
  /** Handles control no longer knows (an app removed, a token expired), each once: the box forgets them. */
  readonly invalidHandles: readonly string[];
  /** Control held some back: too many pushes for a device or a handle. */
  readonly rateLimited: boolean;
  /** Requests that failed: control or the manager unreachable, a refusal, an answer that isn't a `PushResult`. */
  readonly failed: number;
}

export interface PushSendOptions {
  /**
   * True for an older reader's refusal of what it doesn't know (a manager or control on contracts before 0.51 refuses
   * `preview` and `clear`). Such a request goes once more without its preview; a clear is dropped. Absent: no retry.
   */
  readonly refusedAsUnknown?: (err: unknown) => boolean;
  /** Told each time a request went again without its preview, or a clear was dropped. */
  readonly onOlderReader?: (err: unknown) => void;
  /** Told about each request that failed; the others still go. */
  readonly onFailure?: (err: unknown) => void;
}

/**
 * Sends one push's requests one after another through `send` (the box's own way to control) and adds up the answers.
 * A request that fails doesn't stop the others.
 */
export async function sendPushRequests(
  requests: readonly PushRequest[],
  send: (request: PushRequest) => Promise<unknown>,
  options: PushSendOptions = {},
): Promise<PushOutcome> {
  let accepted = 0;
  let failed = 0;
  let rateLimited = false;
  const invalid = new Set<string>();
  for (const request of requests) {
    let result: PushResult | null;
    try {
      result = await sendOne(request, send, options);
    } catch (err) {
      failed++;
      options.onFailure?.(err);
      continue;
    }
    if (!result) continue;
    accepted += result.accepted;
    rateLimited ||= result.rateLimited;
    for (const handle of result.invalidHandles) invalid.add(handle);
  }
  return { accepted, invalidHandles: [...invalid], rateLimited, failed };
}

/** One request, and for an older reader that refused its preview or clear, the plain request or nothing (null). */
async function sendOne(
  request: PushRequest,
  send: (request: PushRequest) => Promise<unknown>,
  options: PushSendOptions,
): Promise<PushResult | null> {
  let raw: unknown;
  try {
    raw = await send(request);
  } catch (err) {
    if (!(request.preview || request.clear) || !options.refusedAsUnknown?.(err)) throw err;
    options.onOlderReader?.(err);
    if (request.clear) return null;
    const { preview: _preview, ...plain } = request;
    return checkPushResult(plain, await send(plain));
  }
  return checkPushResult(request, raw);
}
