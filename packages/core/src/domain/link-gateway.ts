/**
 * Link Gateway over USB (docs/link-gateway-protocol.md): the Pixel that runs Link Gateway, plugged into the box by
 * USB. Two boundaries: the phone protocol between the daemon `whombat-link-gateway` and the Pixel (section 2), and the
 * daemon's control socket the server calls (section 3). Field names are the wire's own (snake_case). The Go side is
 * `appliance/network/linkgateway/peer`; both check the same examples in its `testdata/`.
 */
import { z } from 'zod';
import { LinkGatewayDiagnostics } from './link-gateway-diagnostics.js';

export const LINK_GATEWAY_PROTOCOL_VERSION = 1;

/** Where the Pixel listens, on its USB tethering address only. */
export const LINK_GATEWAY_USB_PORT = 48620;

export const LINK_GATEWAY_PHONE_PATHS = {
  pair: '/whombat/v1/pair',
  challenge: '/whombat/v1/challenge',
  exchange: '/whombat/v1/exchange',
} as const;

/** The daemon's control socket: server only. */
export const LINK_GATEWAY_CONTROL_SOCKET = '/run/whombat-link-gateway/control.sock';

export const LINK_GATEWAY_CONTROL_OPS = [
  'pair',
  'provision',
  'renew',
  'forget',
  'status',
  'action',
  'settings',
  'adb',
] as const;
export type LinkGatewayControlOp = (typeof LINK_GATEWAY_CONTROL_OPS)[number];

/** Every op is `POST` to its path. */
export const LINK_GATEWAY_CONTROL_PATHS = {
  pair: '/v1/pair',
  provision: '/v1/provision',
  renew: '/v1/renew',
  forget: '/v1/forget',
  status: '/v1/status',
  action: '/v1/action',
  settings: '/v1/settings',
  adb: '/v1/adb',
} as const satisfies Record<LinkGatewayControlOp, string>;

/** The ops that only look: everything else changes something. */
export const LINK_GATEWAY_LOOK_OPS = ['status'] as const satisfies readonly LinkGatewayControlOp[];

/** The lease the server holds while the connection is active, in seconds. */
export const LINK_GATEWAY_LEASE = { defaultTtlS: 600, minTtlS: 60, maxTtlS: 900, renewEveryS: 120 } as const;

/** The failover guard the daemon holds on the Pixel while traffic goes through it, in seconds. */
export const LINK_GATEWAY_GUARD = { maxHoldS: 900, holdS: 180, renewEveryS: 60 } as const;

/** How fresh the daemon keeps the Pixel's report, in seconds. */
export const LINK_GATEWAY_REPORT = { freshS: 15, pollEveryS: 30 } as const;

/** Sizes in bytes. */
export const LINK_GATEWAY_LIMITS = {
  challengeRequestBytes: 256,
  challengeReplyBytes: 256,
  exchangeRequestBytes: 4096,
  exchangeReplyBytes: 12288,
  errorReplyBytes: 256,
  requestPlainBytes: 2048,
  replyPlainBytes: 8192,
  controlRequestBytes: 4096,
  controlReplyBytes: 65536,
} as const;

/** How long the server waits for each control op, in milliseconds (`forget` with `unpair` as `forgetUnpair`). */
export const LINK_GATEWAY_CONTROL_DEADLINES_MS = {
  pair: 9000,
  provision: 8000,
  renew: 2000,
  forget: 2000,
  forgetUnpair: 8000,
  status: 8000,
  action: 8000,
  settings: 2000,
  adb: 12000,
} as const;

const MAX_COUNT = 2147483647;
const TAG_BYTES = 16;
const int = (min: number, max: number) => z.number().int().min(min).max(max);
const Hex16 = z.string().regex(/^[0-9a-f]{16}$/);
const Hex32 = z.string().regex(/^[0-9a-f]{32}$/);
/** Standard base64 with padding, in its one canonical spelling (zero padding bits). */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?$/;
/** A box: a tag at least, and at most `maxPlain` bytes besides it. */
const Box = (maxPlain: number) =>
  z
    .string()
    .min(Math.ceil(TAG_BYTES / 3) * 4)
    .max(Math.ceil((maxPlain + TAG_BYTES) / 3) * 4)
    .regex(BASE64);

// ── The pairing code ────────────────────────────────────────────────────────────────────────────────────────────

const CODE_INPUT_MAX = 80;

/**
 * The pairing code as the owner typed it from the Pixel, in its normal form (32 lowercase hex characters), or null.
 * Spaces, tabs, line breaks and `-` between characters and upper case are fine; nothing else is.
 */
export function normalizeLinkGatewayPairingCode(input: string): string | null {
  if (input.length > CODE_INPUT_MAX) return null;
  const bare = input.replace(/[ \t\r\n-]/g, '');
  return /^[0-9A-Fa-f]{32}$/.test(bare) ? bare.toLowerCase() : null;
}

/** The code as the Pixel shows it: 8 groups of 4. */
export function formatLinkGatewayPairingCode(secret: string): string {
  return (secret.match(/.{1,4}/g) ?? []).join(' ');
}

/** The pairing secret in its normal form: what the server seals and sends on authenticated control calls. */
export const LinkGatewaySecret = Hex32;

/** What the owner types: any accepted spelling, read as the normal form. */
export const LinkGatewayPairingCode = z
  .string()
  .max(CODE_INPUT_MAX)
  .refine((v) => normalizeLinkGatewayPairingCode(v) !== null, 'Not a pairing code: 32 hex characters')
  .transform((v) => normalizeLinkGatewayPairingCode(v) as string);

// ── Lists ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const LINK_GATEWAY_SYSTEM_UPDATES = [
  'up_to_date',
  'available',
  'downloading',
  'ready_to_install',
  'unknown',
] as const;
export const LINK_GATEWAY_GATEWAY_UPDATES = [
  'up_to_date',
  'update_waiting',
  'update_installing',
  'unknown',
] as const;
export const LINK_GATEWAY_CHARGES = ['charging', 'full', 'paused', 'unplugged', 'unknown'] as const;
export const LINK_GATEWAY_PLUGS = ['usb', 'ac', 'wireless', 'dock', 'none', 'unknown'] as const;
export const LINK_GATEWAY_HEALTHS = [
  'good',
  'overheat',
  'dead',
  'over_voltage',
  'cold',
  'failure',
  'unknown',
] as const;
export const LINK_GATEWAY_CARES = ['on', 'off', 'unavailable'] as const;
export const LINK_GATEWAY_SERVICES = ['in', 'out', 'emergency', 'off', 'unknown'] as const;
export const LINK_GATEWAY_RATS = ['nr', 'nr_nsa', 'lte', 'umts', 'gsm', 'none', 'unknown'] as const;
export const LINK_GATEWAY_TETHER_STATES = ['on', 'off', 'failed', 'unknown'] as const;
export const LINK_GATEWAY_UPSTREAMS = ['cellular', 'wifi', 'none', 'unknown'] as const;
export const LINK_GATEWAY_SERVER_STATES = ['connected', 'offline', 'unpaired', 'unknown'] as const;
export const LINK_GATEWAY_ROUTE_STATES = ['ready', 'not_ready', 'off', 'unknown'] as const;
export const LINK_GATEWAY_AUDIO_STATES = ['ready', 'needs_permission', 'unknown'] as const;
export const LINK_GATEWAY_LINE_STATES = ['idle', 'ringing', 'call', 'texting', 'unknown'] as const;
export const LINK_GATEWAY_SWITCH_STATES = ['off', 'applied', 'pending', 'changed', 'unavailable'] as const;
export const LINK_GATEWAY_ACTION_STATES = ['running', 'done', 'failed'] as const;

/** The fixed actions, in the contract's order. */
export const LINK_GATEWAY_ACTIONS = [
  'gateway_restart',
  'phone_reboot',
  'update_check',
  'charge_limit',
  'switches',
  'mobile_reconnect',
  'tether_repair',
] as const;
export type LinkGatewayActionKind = (typeof LINK_GATEWAY_ACTIONS)[number];

/**
 * The Pixel's rules per action: every action waits for an idle line, and those that would cut the backup internet
 * are refused while the failover guard is held.
 */
export const LINK_GATEWAY_ACTION_RULES = {
  gateway_restart: { idleOnly: true, cutsMobileData: false },
  phone_reboot: { idleOnly: true, cutsMobileData: true },
  update_check: { idleOnly: true, cutsMobileData: false },
  charge_limit: { idleOnly: true, cutsMobileData: false },
  switches: { idleOnly: true, cutsMobileData: false },
  mobile_reconnect: { idleOnly: true, cutsMobileData: true },
  tether_repair: { idleOnly: true, cutsMobileData: true },
} as const satisfies Record<LinkGatewayActionKind, { idleOnly: true; cutsMobileData: boolean }>;

/** The Pixel's immediate answer to an action. */
export const LINK_GATEWAY_OUTCOMES = [
  'accepted',
  'busy_call',
  'busy_guard',
  'busy_action',
  'unsupported',
  'no_root',
  'failed',
] as const;

/** How an action ended, in `last_action`. The `update_*` ones only for `update_check`. */
export const LINK_GATEWAY_ACTION_ENDS = [
  'done',
  'failed',
  'no_root',
  'unsupported',
  'up_to_date',
  'update_waiting',
  'update_installing',
] as const;

/** A network's display name: 1–32 characters, none of them a control character or one that makes markup. */
function isOperatorName(name: string): boolean {
  const chars = [...name];
  return (
    chars.length >= 1 &&
    chars.length <= 32 &&
    chars.every((c) => {
      const code = c.codePointAt(0) ?? 0;
      return code > 0x1f && code !== 0x7f && !'<>&'.includes(c);
    })
  );
}

const UPDATE_ENDS = new Set<string>(['up_to_date', 'update_waiting', 'update_installing']);

// ── The actions ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Battery care's limit, as Link's: 60 to 95 in steps of 5. */
const ChargeLimitPercent = int(60, 95).multipleOf(5);

const bare = <K extends LinkGatewayActionKind>(action: K) => z.strictObject({ action: z.literal(action) });

/** One action, with its own fields only (docs/link-gateway-protocol.md 2.8). */
export const LinkGatewayAction = z.discriminatedUnion('action', [
  bare('gateway_restart'),
  bare('phone_reboot'),
  bare('update_check'),
  z
    .strictObject({
      action: z.literal('charge_limit'),
      care: z.boolean(),
      limit_percent: ChargeLimitPercent.optional(),
    })
    .refine((a) => a.care === (a.limit_percent !== undefined), {
      message: 'limit_percent with care on, and only then',
      path: ['limit_percent'],
    }),
  z
    .strictObject({
      action: z.literal('switches'),
      silent: z.boolean().optional(),
      reduce_wakes: z.boolean().optional(),
      mute_media: z.boolean().optional(),
    })
    .refine((a) => a.silent !== undefined || a.reduce_wakes !== undefined || a.mute_media !== undefined, {
      message: 'at least one switch',
    }),
  bare('mobile_reconnect'),
  bare('tether_repair'),
]);
export type LinkGatewayAction = z.infer<typeof LinkGatewayAction>;

// ── The report, the guard and an action's answer ────────────────────────────────────────────────────────────────

/**
 * The phone's messages are read strictly (an unknown field is invalid); the control socket's replies ignore fields
 * they don't know, so a newer daemon can add one. The shapes are the same, so they are made once per way of reading.
 * The cast only renames the type: strict and stripping objects infer the same data.
 */
type ObjectMaker = typeof z.object;
const strictObject = z.strictObject as unknown as ObjectMaker;

function makeShapes(obj: ObjectMaker) {
  const GuardState = obj({ held: z.boolean(), remaining_s: int(0, LINK_GATEWAY_GUARD.maxHoldS) }).refine(
    (g) => g.held || g.remaining_s === 0,
    { message: '0 when not held', path: ['remaining_s'] },
  );

  const ActionResult = obj({ outcome: z.enum(LINK_GATEWAY_OUTCOMES), id: Hex16.optional() }).refine(
    (r) => (r.outcome === 'accepted') === (r.id !== undefined),
    { message: 'id with accepted, and only then', path: ['id'] },
  );

  const LastAction = obj({
    id: Hex16,
    action: z.enum(LINK_GATEWAY_ACTIONS),
    state: z.enum(LINK_GATEWAY_ACTION_STATES),
    outcome: z.enum(LINK_GATEWAY_ACTION_ENDS).optional(),
    age_s: int(0, MAX_COUNT),
  })
    .refine((a) => a.outcome === undefined || a.state !== 'running', {
      message: 'no outcome while running',
      path: ['outcome'],
    })
    .refine((a) => !UPDATE_ENDS.has(a.outcome ?? '') || a.action === 'update_check', {
      message: 'an update outcome needs update_check',
      path: ['outcome'],
    });

  const Report = obj({
    protocol: z.literal(LINK_GATEWAY_PROTOCOL_VERSION),
    uptime_s: int(0, MAX_COUNT),
    device: obj({
      model: z.string().regex(/^[A-Za-z0-9 ._()+-]{1,40}$/),
      android: z.string().regex(/^[0-9]{1,2}(\.[0-9]{1,2}){0,2}$/),
      patch: z.iso.date(),
      system_update: z.enum(LINK_GATEWAY_SYSTEM_UPDATES),
    }),
    gateway: obj({
      version: z.string().regex(/^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}(-[a-z0-9]{1,8})?$/),
      update: z.enum(LINK_GATEWAY_GATEWAY_UPDATES),
      root: z.boolean(),
    }),
    battery: obj({
      percent: int(0, 100),
      charge: z.enum(LINK_GATEWAY_CHARGES),
      plugged: z.enum(LINK_GATEWAY_PLUGS),
      temp_deci_c: int(-500, 1000),
      health: z.enum(LINK_GATEWAY_HEALTHS),
      cycles: int(0, 100000).optional(),
      care: z.enum(LINK_GATEWAY_CARES),
      care_limit_percent: ChargeLimitPercent.optional(),
    }).refine((b) => (b.care === 'on') === (b.care_limit_percent !== undefined), {
      message: 'care_limit_percent with care on, and only then',
      path: ['care_limit_percent'],
    }),
    memory: obj({ total_mb: int(0, 1 << 20), available_mb: int(0, 1 << 20) }).refine(
      (m) => m.available_mb <= m.total_mb,
      { message: 'more available than there is', path: ['available_mb'] },
    ),
    storage: obj({ total_mb: int(0, 1 << 24), free_mb: int(0, 1 << 24) }).refine(
      (s) => s.free_mb <= s.total_mb,
      {
        message: 'more free than there is',
        path: ['free_mb'],
      },
    ),
    radio: obj({
      service: z.enum(LINK_GATEWAY_SERVICES),
      operator: z.string().refine(isOperatorName, 'Not a network name').optional(),
      rat: z.enum(LINK_GATEWAY_RATS),
      level: int(0, 4),
      rsrp: int(-156, -31).optional(),
      rsrq: int(-43, 20).optional(),
      sinr: int(-23, 40).optional(),
      roaming: z.boolean(),
      mobile_data: z.boolean(),
    }),
    tether: obj({ usb: z.enum(LINK_GATEWAY_TETHER_STATES), upstream: z.enum(LINK_GATEWAY_UPSTREAMS) }),
    link: obj({
      server: z.enum(LINK_GATEWAY_SERVER_STATES),
      calls: z.enum(LINK_GATEWAY_ROUTE_STATES),
      sms: z.enum(LINK_GATEWAY_ROUTE_STATES),
      audio: z.enum(LINK_GATEWAY_AUDIO_STATES),
      line: z.enum(LINK_GATEWAY_LINE_STATES),
    }),
    switches: obj({
      silent: z.enum(LINK_GATEWAY_SWITCH_STATES),
      reduce_wakes: z.enum(LINK_GATEWAY_SWITCH_STATES),
      mute_media: z.enum(LINK_GATEWAY_SWITCH_STATES),
    }),
    guard: GuardState,
    last_action: LastAction.optional(),
  });

  return { GuardState, ActionResult, Report };
}

const phone = makeShapes(strictObject);
const view = makeShapes(z.object);

/** The Pixel's health, as it sends it: fixed values only, never a number, text, identifier or credential. */
export const LinkGatewayReport = phone.Report;
export type LinkGatewayReport = z.infer<typeof LinkGatewayReport>;
/** The report as the control socket passes it on (fields it doesn't know are dropped). */
export const LinkGatewayReportView = view.Report;
export const LinkGatewayGuardState = phone.GuardState;
export type LinkGatewayGuardState = z.infer<typeof LinkGatewayGuardState>;
export const LinkGatewayActionResult = phone.ActionResult;
export type LinkGatewayActionResult = z.infer<typeof LinkGatewayActionResult>;

// ── The phone protocol's envelopes and boxes (section 2) ────────────────────────────────────────────────────────

const V = z.literal(LINK_GATEWAY_PROTOCOL_VERSION);

// During first pairing only, the phone wraps the credential for the server's one-use RSA key.
const PairKey = z
  .string()
  .length(392)
  .regex(/^[A-Za-z0-9+/]+$/);
const WrappedPairing = z.string().length(344).regex(BASE64).endsWith('==');
export const LinkGatewayPairRequest = z.strictObject({ v: V, public_key: PairKey });
export const LinkGatewayPairReply = z.strictObject({ v: V, wrapped: WrappedPairing });
export const LinkGatewayChallengeRequest = z.strictObject({ v: V, key_id: Hex16 });
export const LinkGatewayChallengeReply = z.strictObject({ v: V, challenge: Hex32 });
export const LinkGatewayExchangeRequest = z.strictObject({
  v: V,
  key_id: Hex16,
  challenge: Hex32,
  nonce: Hex32,
  box: Box(LINK_GATEWAY_LIMITS.requestPlainBytes),
});
export const LinkGatewayExchangeReply = z.strictObject({
  v: V,
  box: Box(LINK_GATEWAY_LIMITS.replyPlainBytes),
});

export const LINK_GATEWAY_PHONE_ERRORS = [
  'bad_request',
  'unsupported_version',
  'not_enabled',
  'unknown_key',
  'stale_challenge',
  'bad_box',
  'slow_down',
] as const;
export type LinkGatewayPhoneErrorCode = (typeof LINK_GATEWAY_PHONE_ERRORS)[number];

/** The HTTP status each plain refusal comes with. */
export const LINK_GATEWAY_PHONE_ERROR_STATUS = {
  bad_request: 400,
  unsupported_version: 400,
  not_enabled: 403,
  unknown_key: 403,
  stale_challenge: 409,
  bad_box: 401,
  slow_down: 429,
} as const satisfies Record<LinkGatewayPhoneErrorCode, number>;

const retryOnlyWithSlowDown = {
  message: 'retry_after_s only with slow_down',
  path: ['retry_after_s'],
};

/** The Pixel's plain refusal: anyone on the link could send one, so it is only ever shown. */
export const LinkGatewayPhoneError = z
  .strictObject({ v: V, error: z.enum(LINK_GATEWAY_PHONE_ERRORS), retry_after_s: int(1, 3600).optional() })
  .refine((e) => e.retry_after_s === undefined || e.error === 'slow_down', retryOnlyWithSlowDown);

export const LINK_GATEWAY_PHONE_OPS = ['status', 'guard', 'action', 'unpair'] as const;
export type LinkGatewayPhoneOp = (typeof LINK_GATEWAY_PHONE_OPS)[number];

/** A request inside a box. */
export const LinkGatewayPhoneRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('status') }),
  z.strictObject({ op: z.literal('guard'), hold_s: int(0, LINK_GATEWAY_GUARD.maxHoldS) }),
  z.strictObject({ op: z.literal('action'), action: LinkGatewayAction }),
  z.strictObject({ op: z.literal('unpair') }),
]);
export type LinkGatewayPhoneRequest = z.infer<typeof LinkGatewayPhoneRequest>;

const PHONE_REPLIES = {
  status: z.strictObject({ op: z.literal('status'), report: LinkGatewayReport }),
  guard: z.strictObject({ op: z.literal('guard'), guard: LinkGatewayGuardState }),
  action: z.strictObject({ op: z.literal('action'), result: LinkGatewayActionResult }),
  unpair: z.strictObject({ op: z.literal('unpair'), done: z.literal(true) }),
} as const satisfies Record<LinkGatewayPhoneOp, z.ZodType>;
const SealedError = z.strictObject({
  op: z.literal('error'),
  error: z.enum(['unsupported_op', 'bad_request']),
});

/** Any reply inside a box. */
export const LinkGatewayPhoneReply = z.discriminatedUnion('op', [
  PHONE_REPLIES.status,
  PHONE_REPLIES.guard,
  PHONE_REPLIES.action,
  PHONE_REPLIES.unpair,
  SealedError,
]);
export type LinkGatewayPhoneReply = z.infer<typeof LinkGatewayPhoneReply>;

/** The replies a request with this op may get: its own answer, or a sealed error. */
export function linkGatewayPhoneReplyFor(op: LinkGatewayPhoneOp) {
  return z.union([PHONE_REPLIES[op], SealedError]);
}

// ── The control socket (section 3) ──────────────────────────────────────────────────────────────────────────────

const TtlS = int(LINK_GATEWAY_LEASE.minTtlS, LINK_GATEWAY_LEASE.maxTtlS);
const BudgetMb = int(1, 1_000_000);

/** The failover settings: on or off, and a monthly limit in MiB (null for none). */
export const LinkGatewayFailoverSettings = z.strictObject({
  enabled: z.boolean(),
  budget_mb: BudgetMb.nullable(),
});
export type LinkGatewayFailoverSettings = z.infer<typeof LinkGatewayFailoverSettings>;

// Owner presses on the box only. Neither the phone protocol nor connection tools take these actions.
export const LINK_GATEWAY_ADB_ACTIONS = ['enable', 'disable', 'check', 'start', 'open', 'close'] as const;
export type LinkGatewayAdbAction = (typeof LINK_GATEWAY_ADB_ACTIONS)[number];

export const LINK_GATEWAY_MANAGEMENT_ACTIONS = ['browser', 'recovery_on', 'recovery_off'] as const;
export type LinkGatewayManagementAction = (typeof LINK_GATEWAY_MANAGEMENT_ACTIONS)[number];

export const LinkGatewayRecovery = z.object({
  enabled: z.boolean(),
  state: z.enum(['watching', 'checking', 'starting', 'verifying', 'recovered', 'attention', 'paused']),
  attempts: int(0, 100),
  last_attempt_s: int(0, 2147483647).optional(),
});
export type LinkGatewayRecovery = z.infer<typeof LinkGatewayRecovery>;

export const LinkGatewayAdb = z
  .object({
    enabled: z.boolean(),
    state: z.enum(['off', 'absent', 'unauthorized', 'unknown', 'ready', 'busy', 'unavailable']),
    version: z
      .string()
      .regex(/^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$/)
      .optional(),
    running: z.boolean().optional(),
    idle: z.boolean().optional(),
    session: z.enum(['closed', 'waiting', 'connected']),
    remaining_s: int(0, 600),
    recovery: LinkGatewayRecovery.optional(),
    diagnostics: LinkGatewayDiagnostics.optional(),
    // Display only. The live check and its authorization facts expire after one minute.
    last_check: z.object({ age_s: int(60, 599), diagnostics: LinkGatewayDiagnostics }).optional(),
    fingerprint: z
      .string()
      .regex(/^(?:[0-9A-F]{2}:){15}[0-9A-F]{2}$/)
      .optional(),
    result: z
      .enum(['started', 'already_running', 'not_idle', 'not_installed', 'unconfirmed', 'blocked'])
      .optional(),
  })
  .refine((a) => !a.recovery || a.enabled, { path: ['recovery'] })
  .refine((a) => !a.diagnostics || (a.enabled && a.state === 'ready'), { path: ['diagnostics'] })
  .refine(
    (a) =>
      !a.last_check ||
      (a.enabled &&
        a.state === 'unknown' &&
        a.version === undefined &&
        a.running === undefined &&
        a.idle === undefined),
    { path: ['last_check'] },
  )
  .refine((a) => a.session === 'connected' || a.remaining_s <= (a.session === 'waiting' ? 60 : 0), {
    message: 'A closed session has no time left and a waiting one has at most a minute',
    path: ['remaining_s'],
  });
export type LinkGatewayAdb = z.infer<typeof LinkGatewayAdb>;

/** Each op's body. Every one carries the secret; unknown fields are refused. */
export const LINK_GATEWAY_CONTROL_REQUESTS = {
  pair: LinkGatewayPairRequest.omit({ v: true }),
  provision: z.strictObject({ secret: LinkGatewaySecret, ttl_s: TtlS.optional() }),
  renew: z.strictObject({ secret: LinkGatewaySecret, ttl_s: TtlS.optional() }),
  forget: z.strictObject({ secret: LinkGatewaySecret, unpair: z.boolean().optional() }),
  status: z.strictObject({ secret: LinkGatewaySecret }),
  action: z.strictObject({ secret: LinkGatewaySecret, action: LinkGatewayAction }),
  settings: z.strictObject({ secret: LinkGatewaySecret, failover: LinkGatewayFailoverSettings }),
  adb: z.strictObject({
    secret: LinkGatewaySecret,
    action: z.enum([...LINK_GATEWAY_ADB_ACTIONS, ...LINK_GATEWAY_MANAGEMENT_ACTIONS]),
  }),
} as const satisfies Record<LinkGatewayControlOp, z.ZodType>;
export type LinkGatewayControlRequest<Op extends LinkGatewayControlOp> = z.infer<
  (typeof LINK_GATEWAY_CONTROL_REQUESTS)[Op]
>;

const ActiveLease = z.object({
  state: z.literal('active'),
  expires_in_s: int(0, LINK_GATEWAY_LEASE.maxTtlS),
});
const NoLease = z.object({ state: z.literal('none'), expires_in_s: z.never().optional() });
export const LinkGatewayLease = z.discriminatedUnion('state', [ActiveLease, NoLease]);
export type LinkGatewayLease = z.infer<typeof LinkGatewayLease>;

export const LINK_GATEWAY_PHONE_STATES = [
  'ready',
  'no_lease',
  'absent',
  'unreachable',
  'not_enabled',
  'wrong_key',
  'slow_down',
] as const;
export type LinkGatewayPhoneState = (typeof LINK_GATEWAY_PHONE_STATES)[number];

/** The Pixel as the daemon last saw it: a report only with `ready`. */
export const LinkGatewayPhone = z
  .object({
    state: z.enum(LINK_GATEWAY_PHONE_STATES),
    age_s: int(0, MAX_COUNT).optional(),
    report: LinkGatewayReportView.optional(),
  })
  .refine(
    (p) =>
      (p.state === 'ready') === (p.report !== undefined) &&
      (p.report !== undefined) === (p.age_s !== undefined),
    {
      message: 'report and age_s with ready, and only then',
      path: ['report'],
    },
  );
export type LinkGatewayPhone = z.infer<typeof LinkGatewayPhone>;

export const LINK_GATEWAY_USB_STATES = ['absent', 'waiting', 'ready'] as const;
export const LINK_GATEWAY_FAILOVER_STATES = ['off', 'standby', 'active'] as const;
export const LINK_GATEWAY_READINESS = [
  'ready',
  'disabled',
  'no_phone',
  'no_mobile_data',
  'no_service',
  'budget_spent',
  'checking',
] as const;
export const LINK_GATEWAY_PATH_STATES = ['up', 'down', 'unknown'] as const;

/** The box's backup internet through the Pixel: the daemon's own, running without the server or Dusty. */
export const LinkGatewayFailover = z
  .object({
    enabled: z.boolean(),
    state: z.enum(LINK_GATEWAY_FAILOVER_STATES),
    readiness: z.enum(LINK_GATEWAY_READINESS),
    primary: z.enum(LINK_GATEWAY_PATH_STATES),
    backup: z.enum(LINK_GATEWAY_PATH_STATES),
    since_s: int(0, MAX_COUNT),
    budget_mb: BudgetMb.nullable(),
    used_mb: int(0, MAX_COUNT),
    month: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/),
    last_outage: z
      .object({ duration_s: int(0, MAX_COUNT), used_mb: int(0, MAX_COUNT), ended_s_ago: int(0, MAX_COUNT) })
      .optional(),
  })
  .refine((f) => f.enabled === (f.state !== 'off'), {
    message: 'off exactly when not enabled',
    path: ['state'],
  })
  .refine((f) => f.enabled === (f.readiness !== 'disabled'), {
    message: 'disabled exactly when not enabled',
    path: ['readiness'],
  });
export type LinkGatewayFailover = z.infer<typeof LinkGatewayFailover>;

/** What `status` answers. It only looks. */
export const LinkGatewayStatus = z
  .object({
    v: V,
    lease: LinkGatewayLease,
    usb: z.object({ state: z.enum(LINK_GATEWAY_USB_STATES), speed_mbps: int(1, 1_000_000).optional() }),
    phone: LinkGatewayPhone,
    failover: LinkGatewayFailover,
    adb: LinkGatewayAdb.optional(),
  })
  .refine((s) => !s.adb || s.lease.state === 'active', {
    message: 'Only an active lease has USB diagnostics',
    path: ['adb'],
  });
export type LinkGatewayStatus = z.infer<typeof LinkGatewayStatus>;

export const LINK_GATEWAY_UNPAIR_RESULTS = ['done', 'unreachable', 'refused', 'skipped'] as const;

/** Each op's answer on 200. Fields a reply doesn't know are dropped. */
export const LINK_GATEWAY_CONTROL_REPLIES = {
  pair: LinkGatewayPairReply.omit({ v: true }),
  provision: z.object({ lease: LinkGatewayLease, phone: LinkGatewayPhone }),
  renew: z.object({ lease: ActiveLease }),
  forget: z.object({ lease: NoLease, unpair: z.enum(LINK_GATEWAY_UNPAIR_RESULTS) }),
  status: LinkGatewayStatus,
  action: z.object({ result: view.ActionResult }),
  settings: z.object({ failover: LinkGatewayFailover }),
  adb: z.object({ adb: LinkGatewayAdb }),
} as const satisfies Record<LinkGatewayControlOp, z.ZodType>;
export type LinkGatewayControlReply<Op extends LinkGatewayControlOp> = z.infer<
  (typeof LINK_GATEWAY_CONTROL_REPLIES)[Op]
>;

export const LINK_GATEWAY_CONTROL_ERRORS = [
  'bad_request',
  'not_found',
  'method_not_allowed',
  'too_large',
  'no_lease',
  'not_enabled',
  'wrong_key',
  'slow_down',
  'phone_unreachable',
  'unavailable',
] as const;
export type LinkGatewayControlErrorCode = (typeof LINK_GATEWAY_CONTROL_ERRORS)[number];

/** The HTTP status each control error comes with. */
export const LINK_GATEWAY_CONTROL_ERROR_STATUS = {
  bad_request: 400,
  not_found: 404,
  method_not_allowed: 405,
  too_large: 413,
  no_lease: 409,
  not_enabled: 409,
  wrong_key: 409,
  slow_down: 429,
  phone_unreachable: 503,
  unavailable: 503,
} as const satisfies Record<LinkGatewayControlErrorCode, number>;

export const LinkGatewayControlError = z
  .object({ error: z.enum(LINK_GATEWAY_CONTROL_ERRORS), retry_after_s: int(1, 3600).optional() })
  .refine((e) => e.retry_after_s === undefined || e.error === 'slow_down', retryOnlyWithSlowDown);
export type LinkGatewayControlError = z.infer<typeof LinkGatewayControlError>;
