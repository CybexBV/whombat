/**
 * The app session: a person's phone or web app talking to the Home box itself, sealed end to end.
 *
 * It is Whombat's secure channel (Noise XX, Ed25519) between the app's own key and the Home box's key, with the
 * prologue `HOME_APP_PROLOGUE`, over the home network, a sealed tunnel through the person's Whombat, or the Home box's
 * own Link (`tunnel.ts`). The Home box knows the person from the app's key alone: a way in of kind `phone` or
 * `browser`. Whoever carries the bytes can't read them or speak for the person.
 *
 * The Home box speaks first (`app_ready`): its version, a fresh nonce and what it is (`kind: 'homebox'`, so an app
 * learns the box's kind from the box). The app says hello; the Home box welcomes the person or refuses and closes. A
 * new phone or browser of a person with a passkey signs in with it: `app_hello` carries a passkey assertion over
 * `homePasskeyChallenge` (both keys and the nonce), and the Home box adds the app's key as a way in of that person.
 *
 * After the welcome the app makes Home API calls (`call` → `result`), the Home box sends what changes (`live`,
 * numbered from 0), bytes travel as `chunk`s as on the link (both ways: an answer's bytes after its `result`, and Bring
 * in's zip after its `call`, with the call's id), and `bye` says why the Home box closes. Each frame is one
 * channel message of UTF-8 JSON, at most `HOME_LINK_FRAME_MAX_BYTES`.
 */
import { z } from 'zod';
import { base64Data } from '../base64.js';
import { Lang, Name, Version } from '../common.js';
import { HomeCallNameText } from '../envelope.js';
import { HomeLiveCarried } from '../live.js';
import { PeerIdString } from '../pairing.js';
import { HomeApiVersion, WhoMustUpdate } from '../version.js';
import { HomeError } from './errors.js';
import { AppHelloStart, AppWelcomeStart } from './fast-start.js';
import { OpenRelayUrl } from './open-route.js';
import { HomeRole, PersonId, WayInId } from './people.js';
import { HomeRoute } from './tunnel.js';

export const HOME_APP_PROLOGUE = 'whombat-home-app/2';
/** On the home network the phone app opens the session as a WebSocket at this path, on `HOME_BOX_PORTS.app`. */
export const HOME_APP_WS_PATH = '/app';

const B64U = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);

/** The Home box's fresh nonce for one session: 16 random bytes, unpadded base64url. */
export const AppNonce = z.string().regex(/^[A-Za-z0-9_-]{22}$/);

/** The relying parties a Home box takes passkeys from: Whombat's hosted app and Whombat's own addresses. */
export const HOME_PASSKEY_RP_IDS = ['app.whombat.com', 'whombat.app'] as const;
export const HOME_PASSKEY_CHALLENGE_TAG = 'whombat-home-passkey/2';

const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

/**
 * The passkey's challenge for one session: `lv_cat("whombat-home-passkey/2", homeBoxPeerId, appPeerId, nonce)`. It
 * binds the assertion to this Home box, this app's key and this session, so it can't be used anywhere else.
 */
export function homePasskeyChallenge(session: {
  homeBoxPeerId: string;
  appPeerId: string;
  nonce: string;
}): Uint8Array {
  const out: number[] = [];
  for (const part of [
    HOME_PASSKEY_CHALLENGE_TAG,
    PeerIdString.parse(session.homeBoxPeerId),
    PeerIdString.parse(session.appPeerId),
    AppNonce.parse(session.nonce),
  ]) {
    // Every part is ASCII and shorter than 128 bytes, so its LEB128 length is one byte.
    out.push(part.length, ...ascii(part));
  }
  return Uint8Array.from(out);
}

export const HOME_PASSKEY_ENDPOINT_TAG = 'whombat-home-passkey-endpoint/2';

/**
 * What the app's other key signs to show it holds it in this session (2.5):
 * `lv_cat("whombat-home-passkey-endpoint/2", homeBoxPeerId, appPeerId, nonce, endpoint)`. The app's Home key is never
 * its Whombat key (HOM-72), but one touch of a passkey names one key; this lets a touch made for the app's Whombat key
 * (at the account, or linking Whombats and Home boxes together) count here too. Only the holder of that key can sign
 * it, so a Whombat that saw the touch can't use it in a Home session of its own.
 */
export function homePasskeyEndpointMessage(session: {
  homeBoxPeerId: string;
  appPeerId: string;
  nonce: string;
  endpoint: string;
}): Uint8Array {
  const out: number[] = [];
  for (const part of [
    HOME_PASSKEY_ENDPOINT_TAG,
    PeerIdString.parse(session.homeBoxPeerId),
    PeerIdString.parse(session.appPeerId),
    AppNonce.parse(session.nonce),
    PeerIdString.parse(session.endpoint),
  ]) {
    out.push(part.length, ...ascii(part));
  }
  return Uint8Array.from(out);
}

/**
 * The key a passkey touch names when it isn't this app's Home key (2.5): the app's Whombat key (an Ed25519 PeerId) and
 * its signature (64 bytes, base64url) over `homePasskeyEndpointMessage` for this session. Absent: the touch names this
 * app's own key in the session.
 */
export const PasskeyEndpoint = z.object({
  peerId: PeerIdString,
  proof: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type PasskeyEndpoint = z.infer<typeof PasskeyEndpoint>;

/** `navigator.credentials.get` as JSON, as Whombat's own passkey sign-in reads it. */
export const PasskeyAssertion = z.object({
  id: B64U(1_364),
  rawId: B64U(1_364),
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: B64U(4_096),
    authenticatorData: B64U(4_096),
    signature: B64U(1_024),
    userHandle: B64U(86).optional(),
  }),
  clientExtensionResults: z.record(z.string(), z.unknown()),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).nullable().optional(),
});
export type PasskeyAssertion = z.infer<typeof PasskeyAssertion>;

/** `navigator.credentials.create` as JSON, for adding a passkey as a way in (`me.passkey.add`). */
export const PasskeyRegistration = z.object({
  id: B64U(1_364),
  rawId: B64U(1_364),
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: B64U(4_096),
    attestationObject: B64U(16_384),
    transports: z.array(z.string().max(32)).max(8).optional(),
  }),
  clientExtensionResults: z.record(z.string(), z.unknown()),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).nullable().optional(),
});

const CallId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const ChunkData = base64Data(32_768);

/** The Home box's refusal of an app session, and why. Then it closes. */
export const AppRefused = z.discriminatedUnion('reason', [
  z.object({
    t: z.literal('app_refused'),
    reason: z.literal('unsupported_version'),
    api: HomeApiVersion,
    whoMustUpdate: WhoMustUpdate,
  }),
  /** This key is no way in, and no passkey came with it. */
  z.object({ t: z.literal('app_refused'), reason: z.literal('unknown_key') }),
  /** This phone proved the letters and the owner hasn't said yes yet. */
  z.object({
    t: z.literal('app_refused'),
    reason: z.literal('waiting_approval'),
    until: z.iso.datetime({ offset: true }),
  }),
  /** The owner removed this way in or this person. */
  z.object({ t: z.literal('app_refused'), reason: z.literal('removed') }),
  /** The passkey's assertion didn't check (another challenge, an unknown passkey, a bad signature). */
  z.object({ t: z.literal('app_refused'), reason: z.literal('passkey') }),
  /** The person has as many ways in as the Home box keeps. */
  z.object({ t: z.literal('app_refused'), reason: z.literal('full') }),
]);
export type AppRefused = z.infer<typeof AppRefused>;

export const AppFrame = z.discriminatedUnion('t', [
  /** Home box → app, first. */
  z.object({
    t: z.literal('app_ready'),
    api: HomeApiVersion,
    nonce: AppNonce,
    homeBox: z.object({ kind: z.literal('homebox'), name: Name, version: Version }),
  }),
  /**
   * App → Home box. With `passkey`, `device` names the new way in (“Noor’s laptop”). From 2.5, `passkeyNonce` says the
   * passkey answered Whombat's sign-in challenge (`passkeyEnrollChallenge` of that nonce and the endpoint's PeerId) rather
   * than `homePasskeyChallenge`, so one touch at the account opens every box of the person's list. That touch names
   * the app's Whombat key, so `passkeyEndpoint` comes with it.
   */
  z.object({
    t: z.literal('app_hello'),
    api: HomeApiVersion,
    lang: Lang,
    app: z.object({ kind: z.enum(['phone', 'browser']), version: z.string().max(40) }),
    passkey: PasskeyAssertion.optional(),
    passkeyNonce: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    passkeyEndpoint: PasskeyEndpoint.optional(),
    device: Name.optional(),
    /** From 2.18: ask for the initial screen's reads in `app_welcome.start` (0 extra RPC round trips). */
    start: AppHelloStart.optional(),
  }),
  /** Home box → app: who the person is here, at the lower minor of the two. */
  z.object({
    t: z.literal('app_welcome'),
    api: HomeApiVersion,
    you: z.object({ person: PersonId, name: Name, role: HomeRole }),
    way: WayInId,
    route: HomeRoute,
    /** From 2.18: initial screen reads packed within `HOME_MESSAGE_MAX_BYTES`, only when requested in `app_hello`. */
    start: AppWelcomeStart.optional(),
    /** From 2.45: the relay worker's open-route URL while the Home box declares `open`; absent otherwise. */
    openRelay: OpenRelayUrl.optional(),
  }),
  AppRefused,
  /** App → Home box: one Home API call. */
  z.object({ t: z.literal('call'), id: CallId, call: HomeCallNameText, input: z.unknown() }),
  z.object({
    t: z.literal('result'),
    id: CallId,
    result: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), output: z.unknown() }),
      z.object({ ok: z.literal(false), error: HomeError }),
    ]),
  }),
  /** Home box → app: `seq` counts up from 0 in each session; a gap means the app reads again. */
  z.object({ t: z.literal('live'), seq: z.number().int().min(0), message: HomeLiveCarried }),
  /** Bytes for a call, either way: `seq` from 0, `last` on the final one, at most 32 KiB each. */
  z.object({
    t: z.literal('chunk'),
    id: CallId,
    seq: z.number().int().min(0),
    last: z.boolean(),
    data: ChunkData,
  }),
  z.object({ t: z.literal('ping'), n: z.number().int().min(0).max(0xffff_ffff) }),
  z.object({ t: z.literal('pong'), n: z.number().int().min(0).max(0xffff_ffff) }),
  /** Home box → app, last: the owner removed this way in or person, changed their role, or the Home box restarts. */
  z.object({ t: z.literal('bye'), reason: z.enum(['removed', 'role_changed', 'restarting']) }),
]);
export type AppFrame = z.infer<typeof AppFrame>;

/** What an app does with the Home box's first frame: go on, or stop and say who must update. */
export function readAppReady(
  frame: unknown,
  own: HomeApiVersion,
): { ok: true; nonce: string; name: string } | { ok: false; whoMustUpdate: WhoMustUpdate } {
  const ready = AppFrame.safeParse(frame);
  if (!ready.success || ready.data.t !== 'app_ready') {
    const api = z.object({ api: HomeApiVersion }).safeParse(frame);
    if (api.success && api.data.api.major !== own.major)
      return { ok: false, whoMustUpdate: own.major < api.data.api.major ? 'whombat' : 'home_box' };
    return { ok: false, whoMustUpdate: 'home_box' };
  }
  if (ready.data.api.major !== own.major)
    return { ok: false, whoMustUpdate: own.major < ready.data.api.major ? 'whombat' : 'home_box' };
  return { ok: true, nonce: ready.data.nonce, name: ready.data.homeBox.name };
}
