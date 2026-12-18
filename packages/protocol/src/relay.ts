/**
 * Relay protocol v1 (MA-05): the outer, cleartext-to-the-relay messages exchanged over
 * `GET /v1/connect` (WebSocket subprotocol `whombat-relay.v1`) before the connection turns into an opaque
 * binary pipe. These schemas are cross-language (docs/contracts/cross-language.md) and exported to JSON Schema and Go.
 *
 * The open route (4.29; Whombat docs/decisions/open-route.md): a client may also name a box by its PeerId (`to`)
 * without a ticket. The relay admits it within the box's own-address door budgets and hands it to the box as an open
 * stream, which the box treats like a visitor at its door. Everything inside stays end-to-end Noise pinned to that
 * PeerId, so the relay learns nothing it could use to get in.
 */
import { z } from 'zod';
import { AdmissionErrorCode } from './admission.js';
import { utf8ByteLength } from './bytes.js';
import { RELAY_MAX_TEXT_MESSAGE_BYTES, RELAY_MAX_TICKET_BYTES } from './limits.js';
import { PeerIdString } from './session/common.js';

export const RELAY_PATH = '/v1/connect';
export const RELAY_SUBPROTOCOL = 'whombat-relay.v1';
export const RELAY_PROTOCOL_VERSION = 1;

/**
 * Where the apps open the open route when the box hasn't told them its relay yet (`Welcome.openRelay`), as on first
 * contact from a link. It reaches the same relay workers the boxes keep their control connections on.
 */
export const DEFAULT_OPEN_RELAY_URL = 'wss://relay.whombat.com/v1/connect';

/**
 * A relay worker's open-route address, `wss://<host>[:<port>]/v1/connect`: TLS only, a lower-case host, nothing after
 * the path. The box names it in `Welcome.openRelay`; a box whose worker isn't on `wss://` (a development relay) leaves
 * it out, and the apps use `DEFAULT_OPEN_RELAY_URL`.
 */
export const OpenRelayUrl = z
  .string()
  .max(256)
  .regex(
    /^wss:[/][/][a-z0-9]([a-z0-9-]*[a-z0-9])?([.][a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?[/]v1[/]connect$/,
  );
export type OpenRelayUrl = z.infer<typeof OpenRelayUrl>;

/** Opaque ids the relay hands out or routes by (connection ids, session ids). */
export const RelayId = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
export type RelayId = z.infer<typeof RelayId>;

/** Compact JWS (three base64url segments). The admission verifier checks the rest. */
export const CompactJws = z
  .string()
  .min(16)
  .max(RELAY_MAX_TICKET_BYTES)
  .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

/** Traffic class; interactive and bulk use separate connections (no shared head-of-line blocking). */
export const RelayClass = z.enum(['interactive', 'bulk']);
export type RelayClass = z.infer<typeof RelayClass>;

/**
 * Door classes (4.3; Whombat own-address.md): a stream the relay's door hands a box on its own address. `web`: a
 * browser's TLS connection, from its ClientHello on; `acme`: a certificate authority's TLS-ALPN-01 validation.
 */
export const RelayDoorClass = z.enum(['web', 'acme']);
export type RelayDoorClass = z.infer<typeof RelayDoorClass>;
/** What a session carries: the app's classes (`RelayClass`), or a door stream (`RelayDoorClass`). */
export const RelayStreamClass = z.enum(['interactive', 'bulk', 'web', 'acme']);
export type RelayStreamClass = z.infer<typeof RelayStreamClass>;
/**
 * What a box's control connection says it takes besides app sessions (`RelayHello.accepts`): the door classes, and
 * (4.29) `open`, streams a client opened by the box's PeerId without a ticket. Open streams carry the app's classes
 * (`interactive`, `bulk`), so `open` is never a stream's class.
 */
export const RelayAcceptClass = z.enum(['web', 'acme', 'open']);
export type RelayAcceptClass = z.infer<typeof RelayAcceptClass>;

/**
 * A door visitor's IP address as the door saw it (4.3): IPv4 dotted quad, or IPv6 in lower-case hex (no zone, no
 * brackets, no port; the relay unmaps IPv4-mapped addresses). For the box's fair sharing only, never for trust.
 */
export const RelayPeerAddress = z
  .string()
  .max(39)
  .regex(
    /^(((25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])[.]){3}(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])|[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7})$/,
  );

/** The longest browser origin the relay passes on to a box (`RelayIncoming.origin`), in bytes. */
export const RELAY_ORIGIN_MAX = 256;

/**
 * A browser page's origin as the relay checked it against its allowed origins (4.29): `https://<host>[:<port>]`, lower
 * case, no path and no trailing slash, at most `RELAY_ORIGIN_MAX` bytes. The relay closes a browser whose allowed
 * Origin doesn't fit this shape with 4403 rather than pass it on without one, which the box would read as a native app.
 */
export const RelayOrigin = z
  .string()
  .max(RELAY_ORIGIN_MAX)
  .regex(/^https:[/][/][a-z0-9]([a-z0-9-]*[a-z0-9])?([.][a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$/);
export type RelayOrigin = z.infer<typeof RelayOrigin>;

const Version = z.literal(RELAY_PROTOCOL_VERSION);
const RetryAfterMs = z.number().int().min(0).max(3_600_000);

/**
 * First message of every connection (text, within 10 s). With `ticket`: without `session` a client connection, or the
 * appliance control connection (`rol: appliance` in the ticket); with `session` an appliance data connection answering
 * `incoming`. With `to` and no `ticket` (4.29): an open client hello, a client asking for the box with that PeerId.
 * The members' rules across each other are `relayHelloRoute`'s, which the relay applies before anything else.
 */
export const RelayHello = z.object({
  t: z.literal('hello'),
  v: Version,
  /** Every hello but the open one (4.29). Absent together with `to`: 4401, as for a bad ticket. */
  ticket: CompactJws.optional(),
  /**
   * The open route (4.29): the content PeerId of the box the client wants, instead of a ticket. Never together with
   * `ticket` (4400). An older relay refuses a hello without a ticket with 4400, which a client reads as “try the next
   * way in”.
   */
  to: PeerIdString.optional(),
  /**
   * Required; ignored on an appliance control connection (which sends `interactive`). A client connection, open or
   * not, may name only `interactive` or `bulk` (the relay closes one naming a door class with 4400); a box's data
   * connection names the class of the `incoming` it answers.
   */
  class: RelayStreamClass,
  session: RelayId.optional(),
  /**
   * Control connection only (4.3): what this box takes besides app sessions, the door classes and (4.29) `open`.
   * Absent or empty: none (every runtime before 4.3). The relay sends `incoming` of a door class, or an open stream, only
   * to a control connection that declared it; ignored on a ticketed client or data connection, refused on an open one.
   */
  accepts: z.array(RelayAcceptClass).max(3).optional(),
  /**
   * Appliance standby data connection only: pre-warmed socket parked at the relay so the next client or door stream
   * splices immediately via `ready{session, class, src}` without a box↔relay dial round-trip. Must omit `session` and
   * only be sent after `welcome.standby`.
   */
  standby: z.boolean().optional(),
});
export type RelayHello = z.infer<typeof RelayHello>;

/**
 * How long a box's control connection's grant holds (4.5; Whombat whombat-link.md LNK-34): unless a `renew` the relay
 * takes arrives within `renewWithinS` seconds, it closes the connection with 4401, reason `lease`.
 */
export const RelayLease = z.object({ renewWithinS: z.number().int().min(0).max(3_600) });
export type RelayLease = z.infer<typeof RelayLease>;

/**
 * How many pre-warmed standby data sockets an appliance may park with this relay worker while its control connection
 * is open. Absent on older relays, which do not understand `hello.standby`.
 */
export const RelayStandby = z.object({ max: z.number().int().min(1).max(8) });
export type RelayStandby = z.infer<typeof RelayStandby>;

export const RelayWelcome = z.object({
  t: z.literal('welcome'),
  v: Version,
  conn: RelayId,
  heartbeatMs: z.number().int().min(1_000).max(120_000),
  maxMessage: z.number().int().min(1_024).max(16_777_216),
  /**
   * Control connections of a relay that takes `renew` only (4.5). Absent: an older relay, which closes a connection
   * sending `renew` with 4400, so never send one.
   */
  lease: RelayLease.optional(),
  /**
   * Control connections of a relay that accepts pre-warmed standby data sockets. Absent: an older relay, so never
   * send `hello.standby`.
   */
  standby: RelayStandby.optional(),
});
export type RelayWelcome = z.infer<typeof RelayWelcome>;

/**
 * Relay → appliance control connection: a client wants a session; open a data connection with `session`. The rules
 * across members are `relayIncomingValid`'s.
 */
export const RelayIncoming = z.object({
  t: z.literal('incoming'),
  session: RelayId,
  /** A door class only to a control connection that declared it in `accepts` (4.3). */
  class: RelayStreamClass,
  /**
   * Door sessions (4.3) and open streams (4.29, always there): the visitor's address, for the box's fair sharing. Never
   * for lockouts or trust.
   */
  src: RelayPeerAddress.optional(),
  /**
   * An open stream (4.29): a client named this box by its PeerId without a ticket. Only to a control connection that
   * declared `open`, only of class `interactive` or `bulk`. The box admits it as it admits a visitor at its door.
   */
  open: z.literal(true).optional(),
  /**
   * Open streams only (4.29): the browser page's origin the relay checked. Absent: a native app (no Origin header, or
   * the relay's own origin).
   */
  origin: RelayOrigin.optional(),
});
export type RelayIncoming = z.infer<typeof RelayIncoming>;

/** Appliance → relay (control connection): at capacity, reject the waiting client (it gets 4429). */
export const RelayRefuse = z.object({
  t: z.literal('refuse'),
  session: RelayId,
});
export type RelayRefuse = z.infer<typeof RelayRefuse>;

/** Relay → appliance control connection: the worker is shutting down; reconnect elsewhere after the delay. */
export const RelayDrain = z.object({
  t: z.literal('drain'),
  retryAfterMs: RetryAfterMs,
});
export type RelayDrain = z.infer<typeof RelayDrain>;

/**
 * Relay → both ends of a spliced session: from now on only binary messages, forwarded unmodified.
 * When assigning a pre-warmed standby data socket on the appliance side, carries `session`, `class`, and (for door
 * and open streams) `src` so the appliance knows what stream just started without an `incoming` round trip; for an
 * open stream also `open` and, from a browser, `origin`, as `incoming` would (4.29). The rules across members are
 * `relayReadyValid`'s.
 */
export const RelayReady = z.object({
  t: z.literal('ready'),
  session: RelayId.optional(),
  class: RelayStreamClass.optional(),
  src: RelayPeerAddress.optional(),
  open: z.literal(true).optional(),
  origin: RelayOrigin.optional(),
});
export type RelayReady = z.infer<typeof RelayReady>;

/**
 * Appliance → relay (control connection, 4.5): a fresh appliance ticket for the same appliance, renewing the lease
 * (route, own-address label, door classes) without reconnecting. Only after a welcome with `lease`.
 */
export const RelayRenew = z.object({
  t: z.literal('renew'),
  ticket: CompactJws,
});
export type RelayRenew = z.infer<typeof RelayRenew>;

/**
 * Why the relay didn't take a `renew` (4.5): the ticket failed admission (`AdmissionErrorCode`), or `replayed` (that
 * ticket already renewed a lease), `replay_cache_full`, `appliance_mismatch` (it names another appliance), `stale`
 * (it expires before the grant it would replace), `rate` (renewing too often).
 */
export const RelayRenewRefusal = z.enum([
  ...AdmissionErrorCode.options,
  'replayed',
  'replay_cache_full',
  'appliance_mismatch',
  'stale',
  'rate',
]);
export type RelayRenewRefusal = z.infer<typeof RelayRenewRefusal>;

/** Relay → appliance control connection (4.5): the renew was taken; the lease runs from this message. */
export const RelayRenewed = z.object({
  t: z.literal('renewed'),
  lease: RelayLease,
});
export type RelayRenewed = z.infer<typeof RelayRenewed>;

/** Relay → appliance control connection (4.5): the renew wasn't taken; the lease is unchanged. */
export const RelayRenewRefused = z.object({
  t: z.literal('renew_refused'),
  reason: RelayRenewRefusal,
  lease: RelayLease,
});
export type RelayRenewRefused = z.infer<typeof RelayRenewRefused>;

/** Messages a client or appliance sends to the relay. */
export const RelayUpstreamMessage = z.discriminatedUnion('t', [RelayHello, RelayRefuse, RelayRenew]);
export type RelayUpstreamMessage = z.infer<typeof RelayUpstreamMessage>;
/** Messages the relay sends. */
export const RelayDownstreamMessage = z.discriminatedUnion('t', [
  RelayWelcome,
  RelayIncoming,
  RelayDrain,
  RelayReady,
  RelayRenewed,
  RelayRenewRefused,
]);
export type RelayDownstreamMessage = z.infer<typeof RelayDownstreamMessage>;

/** WebSocket close codes used by the relay. Close of one side of a spliced session is forwarded to the other. */
export const RELAY_CLOSE = {
  /**
   * Malformed, late or unexpected hello / text message; also a hello with both `ticket` and `to`, and an open hello
   * (4.29) that names a door class or carries `session`, `standby` or `accepts`.
   */
  badHello: 4400,
  /**
   * Missing, malformed, badly signed or expired ticket (a hello with neither `ticket` nor `to` too); also closes a
   * control connection whose lease ran out (close reason `lease`, 4.5): get a fresh ticket and connect again.
   */
  badTicket: 4401,
  /** Origin not allowed, or the ticket role does not match the connection kind. */
  forbidden: 4403,
  /**
   * No control connection for the ticket's appliance; also closes an appliance data connection whose `session`
   * is unknown or expired. For an open hello (4.29) every way of not reaching the box looks the same: an unknown PeerId,
   * a box that isn't connected, hasn't declared `open` or whose lease ran out. A client tries its next way in.
   */
  applianceOffline: 4404,
  /**
   * A single-use client ticket (`jti`) was presented again; also closes an appliance control connection that a
   * newer control connection for the same `apl` superseded (close reason `superseded`).
   */
  replayedTicket: 4409,
  /** A message above `maxMessage`. */
  messageTooLarge: 4413,
  /** The ticket names another relay worker (`wrk`); close reason `wrong_worker`. Get a fresh ticket. */
  wrongWorker: 4421,
  /** Rate limit, quota or appliance capacity (`refuse`); for an open hello (4.29), the box's door budgets. */
  rateLimited: 4429,
  /** Worker draining; the close reason carries `{"retryAfterMs":n}`. */
  draining: 4503,
  /** The appliance didn't open the data connection within 10 s. */
  applianceDidNotJoin: 4504,
  /** The receiver made no progress for 30 s with a full buffer. */
  slowConsumer: 4508,
} as const;
export type RelayCloseName = keyof typeof RELAY_CLOSE;
/** Close reason of 4401 when a control connection's lease ran out without a renewal (4.5). */
export const RELAY_CLOSE_REASON_LEASE = 'lease';
/**
 * How long past its ticket's `exp` a label and its door streams outlive a lapsed lease (4.5): a box that reconnects
 * within it keeps its door streams.
 */
export const RELAY_LEASE_MARGIN_S = 60;
export type RelayCloseCode = (typeof RELAY_CLOSE)[RelayCloseName];
export const RelayCloseCode = z.union(
  Object.values(RELAY_CLOSE).map((c) => z.literal(c)) as unknown as [
    z.ZodLiteral<RelayCloseCode>,
    ...z.ZodLiteral<RelayCloseCode>[],
  ],
);

/** Close reason of 4503 (JSON text, ≤ 123 bytes as WebSocket requires). */
export const RelayDrainReason = z.object({ retryAfterMs: RetryAfterMs });
export type RelayDrainReason = z.infer<typeof RelayDrainReason>;

export type RelayParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; close: RelayCloseCode; error: string };

function parseText<T>(text: string, schema: z.ZodType<T>): RelayParseResult<T> {
  if (utf8ByteLength(text) > RELAY_MAX_TEXT_MESSAGE_BYTES)
    return { ok: false, close: RELAY_CLOSE.badHello, error: 'text message too large' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, close: RELAY_CLOSE.badHello, error: 'not JSON' };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success)
    return { ok: false, close: RELAY_CLOSE.badHello, error: parsed.error.issues[0]?.message ?? 'invalid' };
  return { ok: true, value: parsed.data };
}

/** Parses a text message from a client/appliance (relay side). Failures map to 4400. */
export function parseRelayUpstream(text: string): RelayParseResult<RelayUpstreamMessage> {
  return parseText(text, RelayUpstreamMessage);
}

/**
 * Which admission a hello asks for (4.29): `ticket` (verify the ticket, as for every hello before the open route) or
 * `open` (the open route: no ticket, a box's PeerId in `to`).
 */
export type RelayHelloRoute = 'ticket' | 'open';

const CLIENT_CLASSES: readonly RelayStreamClass[] = RelayClass.options;

/**
 * The relay's first look at a parsed hello, before any ticket is verified (4.29): both `ticket` and `to` → 4400;
 * neither → 4401; `to` alone → `open`, which must name `interactive` or `bulk` and carry no `session`, `standby` or
 * `accepts` (else 4400), because an open stream is only ever a client's. Everything else about a ticketed hello is
 * checked as before, with its ticket. Go: `protocol.CheckRelayHello`, vectors `relay.json` → `hellos`.
 */
export function relayHelloRoute(hello: RelayHello): RelayParseResult<RelayHelloRoute> {
  const bad = (close: RelayCloseCode, error: string): RelayParseResult<RelayHelloRoute> => ({
    ok: false,
    close,
    error,
  });
  if (hello.ticket !== undefined && hello.to !== undefined) return bad(RELAY_CLOSE.badHello, 'ticket and to');
  if (hello.ticket !== undefined) return { ok: true, value: 'ticket' };
  if (hello.to === undefined) return bad(RELAY_CLOSE.badTicket, 'no ticket');
  if (!CLIENT_CLASSES.includes(hello.class)) return bad(RELAY_CLOSE.badHello, 'open hello of a door class');
  if (hello.session !== undefined || hello.standby !== undefined || hello.accepts !== undefined)
    return bad(RELAY_CLOSE.badHello, 'open hello of a box');
  return { ok: true, value: 'open' };
}

/**
 * The rules an open stream's members keep (4.29), the same for `incoming` and a standby `ready`: `open` only with a
 * session of class `interactive` or `bulk` and with `src`; `origin` only with `open`.
 */
function openStreamValid(m: {
  session?: string | undefined;
  class?: RelayStreamClass | undefined;
  src?: string | undefined;
  open?: true | undefined;
  origin?: string | undefined;
}): boolean {
  if (m.open === undefined) return m.origin === undefined;
  return (
    m.session !== undefined &&
    m.class !== undefined &&
    CLIENT_CLASSES.includes(m.class) &&
    m.src !== undefined
  );
}

/**
 * Whether an `incoming` keeps the rules across its members (4.29): see `openStreamValid`. A box drops a stream that
 * breaks them (it refuses the session) rather than guess what it is. Go: `protocol.RelayIncomingValid`.
 */
export function relayIncomingValid(m: RelayIncoming): boolean {
  return openStreamValid(m);
}

/**
 * Whether a `ready` keeps the rules across its members (4.29): a plain `ready` (to a client, or before 4.29) has none of
 * `open` and `origin`; a standby assignment of an open stream keeps `openStreamValid`'s. Go: `protocol.RelayReadyValid`.
 */
export function relayReadyValid(m: RelayReady): boolean {
  return openStreamValid(m);
}

/** Parses a text message from the relay (client/appliance side). */
export function parseRelayDownstream(text: string): RelayParseResult<RelayDownstreamMessage> {
  return parseText(text, RelayDownstreamMessage);
}
