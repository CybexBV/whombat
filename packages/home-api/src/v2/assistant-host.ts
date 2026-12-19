/**
 * Home API 2.47: the Whombat assistant on the Home box itself (`assistant.host`). A suitable Home box can run the
 * standard Whombat assistant setup on its own hardware. This call lets the owner see whether it can and how it
 * stands, and lets them approve one step of its life with a short code typed at the box. It never installs, starts or
 * stops anything by itself.
 *
 * - **Status.** `status` reads what the box's own root service last reported about the assistant on this host: its
 *   state, why the hardware can't run it (`reasons`, only when `unsupported`), why it failed (`failure`, only when
 *   `failed`), whether it uses the internet from the box (`internet`), whether the owner lets the box download updates
 *   through its own Link and directly (`downloads`), what the owner may approve now (`offers`) and whether an approval
 *   waits at the box (`pending`, its step and end, never its code). A box that hasn't reported, or whose report can't
 *   be read, is `unknown` and offers nothing. `revision` names what was read, so an approval names what the owner saw.
 * - **Approve one step.** `authorize` names one step (`purpose`): `install` (first setup or retry a failed setup),
 *   `start` (also after `disable`), `stop`, `disable` (preserve the installed disk and keep it off) or `discard`
 *   (clear a failed first setup, including an unfinished disk if present). Only a step the state
 *   offers (`ASSISTANT_HOST_OFFERS`). `install` also names the disclosure the app showed
 *   (`ASSISTANT_HOST_DISCLOSURE`) and repeats the `internet` it said, so the owner never approves an install whose
 *   internet use differs from what they read. The answer, once, is a short numeric code with its end: the owner types
 *   it at the Home box's own console, which does the step only when the box accepts the code.
 * - **The code.** `ASSISTANT_HOST_CODE_DIGITS` random digits, held in memory only, for one step, for
 *   `ASSISTANT_HOST_CODE_SECONDS` and `ASSISTANT_HOST_CODE_ATTEMPTS` tries at the box. It is used up when accepted, and
 *   ends when a new approval replaces it (one at a time), the box restarts, the owner who approved stops being the owner
 *   or loses the way in they approved from, the box is unpaired, or the state no longer offers its step. Nothing else
 *   repeats it: `status`, logs and the box's sockets never carry it, and no input takes one.
 * - **Nothing else in it.** The answers carry the fixed words and flags above and nothing the host reported beside them:
 *   never a claim secret, a key, an address, a model, a token or a person's data.
 *
 * It is the owner's alone: `status` on any route of their own session; `authorize` only in their own app session on the
 * home network (`assistantHostRouteAllowed`), never through a Whombat's relay or the box's own Link, never an admin's,
 * a linked Whombat's screen's or assistant's, and never the box's root socket for support
 * (`assistantHostForSupport`). Refusals are answers of the call, so no new error reaches an older app. Below 2.47 the
 * call is unknown.
 */
import { z } from 'zod';
import { Timestamp } from '../common.js';
import type { HomeCallSpec } from './call-spec.js';
import type { HomeRole } from './people.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings the assistant on the Home box. */
export const HOME_ASSISTANT_HOST_MINOR = 47;

/* Words and limits ------------------------------------------------------------------------------------------------ */

/**
 * How the assistant stands on this host: not known (`unknown`: no report, or one that can't be read); the hardware
 * can't run it (`unsupported`); it can be installed (`available`); being installed (`installing`); `running`; installed
 * and stopped (`stopped`); the first setup failed (`failed`); installed and kept off by the owner (`disabled`),
 * or Home cannot prove that the disk is safe to recover (`attention`, no approvals).
 */
export const ASSISTANT_HOST_STATES = [
  'unknown',
  'unsupported',
  'available',
  'installing',
  'running',
  'stopped',
  'failed',
  'disabled',
  'attention',
] as const;
export const AssistantHostState = z.enum(ASSISTANT_HOST_STATES);
export type AssistantHostState = z.infer<typeof AssistantHostState>;

/**
 * Why the hardware can't run it: too little memory, too little free storage, a processor too slow or without what it
 * needs, a processor family it isn't built for, or a Home box that isn't an appliance it can be set up on.
 */
export const ASSISTANT_HOST_REASONS = ['memory', 'storage', 'cpu', 'architecture', 'not_appliance'] as const;
export const AssistantHostReason = z.enum(ASSISTANT_HOST_REASONS);
export type AssistantHostReason = z.infer<typeof AssistantHostReason>;

/** Why the first setup failed: the download, checking what came, room to keep it, starting it, or another. */
export const ASSISTANT_HOST_FAILURES = ['download', 'verification', 'storage', 'start', 'other'] as const;
export const AssistantHostFailure = z.enum(ASSISTANT_HOST_FAILURES);
export type AssistantHostFailure = z.infer<typeof AssistantHostFailure>;

/** The steps an approval is for. */
export const ASSISTANT_HOST_PURPOSES = ['install', 'start', 'stop', 'disable', 'discard'] as const;
export const AssistantHostPurpose = z.enum(ASSISTANT_HOST_PURPOSES);
export type AssistantHostPurpose = z.infer<typeof AssistantHostPurpose>;

/** The steps each state offers, in this order. An approval for any other is refused `not_offered`. */
export const ASSISTANT_HOST_OFFERS = {
  unknown: [],
  unsupported: [],
  available: ['install'],
  // The console cannot accept an approval while it is installing the guest.
  installing: [],
  running: ['stop', 'disable'],
  stopped: ['start', 'disable'],
  failed: ['install', 'discard'],
  disabled: ['start'],
  attention: [],
} as const satisfies Record<AssistantHostState, readonly AssistantHostPurpose[]>;

export function assistantHostOffers(state: AssistantHostState): readonly AssistantHostPurpose[] {
  return ASSISTANT_HOST_OFFERS[state];
}

/** The version of the install disclosure an app shows before it asks for an install's code. */
export const ASSISTANT_HOST_DISCLOSURE = 1;

/** The code: this many digits, valid this long, for this many tries at the box. */
export const ASSISTANT_HOST_CODE_DIGITS = 6;
export const ASSISTANT_HOST_CODE_SECONDS = 300;
export const ASSISTANT_HOST_CODE_ATTEMPTS = 5;
/** Approvals a Home box gives in an hour, so an app stuck in a loop can't keep the console's code changing. */
export const ASSISTANT_HOST_AUTHORIZE_PER_HOUR = 10;

/** The one route an approval may come by: the home network, never a relay. */
export const ASSISTANT_HOST_ROUTES = ['home_network'] as const satisfies readonly HomeRoute[];

export function assistantHostRouteAllowed(route: HomeRoute): boolean {
  return (ASSISTANT_HOST_ROUTES as readonly HomeRoute[]).includes(route);
}

/** What the owner saw: 128 bits the Home box derives from the report and the download choices, in lower-case hex. */
export const AssistantHostRevision = z.string().regex(/^[0-9a-f]{32}$/);
export type AssistantHostRevision = z.infer<typeof AssistantHostRevision>;

export const AssistantHostCode = z.string().regex(new RegExp(`^[0-9]{${ASSISTANT_HOST_CODE_DIGITS}}$`));
export type AssistantHostCode = z.infer<typeof AssistantHostCode>;

/* `assistant.host`: input ----------------------------------------------------------------------------------------- */

export const AssistantHostInput = z.discriminatedUnion('action', [
  /** How the assistant stands on this host. */
  z.strictObject({ action: z.literal('status') }),
  z.discriminatedUnion('purpose', [
    /** Approve installing it, as the disclosure the app showed says, internet use included. */
    z.strictObject({
      action: z.literal('authorize'),
      purpose: z.literal('install'),
      revision: AssistantHostRevision,
      disclosure: z.literal(ASSISTANT_HOST_DISCLOSURE),
      internet: z.boolean(),
    }),
    /** Approve starting, stopping or switching it off. */
    z.strictObject({
      action: z.literal('authorize'),
      purpose: z.enum(['start', 'stop', 'disable', 'discard']),
      revision: AssistantHostRevision,
    }),
  ]),
]);
export type AssistantHostInput = z.infer<typeof AssistantHostInput>;
export type AssistantHostAuthorizeInput = Extract<AssistantHostInput, { action: 'authorize' }>;

/* `assistant.host`: output ---------------------------------------------------------------------------------------- */

/**
 * Why no code was made, checked in this order (`assistantHostAuthorizeCheck`): another route (`route`); the host's
 * report can't be read (`unknown`); a change since the revision named (`stale`); a step the state doesn't offer
 * (`not_offered`); an install whose disclosure or internet use isn't the one the box has now (`disclosure`); already
 * `ASSISTANT_HOST_AUTHORIZE_PER_HOUR` approvals this hour (`too_often`).
 */
export const ASSISTANT_HOST_REFUSALS = [
  'route',
  'unknown',
  'stale',
  'not_offered',
  'disclosure',
  'too_often',
] as const;
export const AssistantHostRefusal = z.enum(ASSISTANT_HOST_REFUSALS);
export type AssistantHostRefusal = z.infer<typeof AssistantHostRefusal>;
/** The refusals that come with no revision: nothing was read. */
const REFUSED_WITHOUT_REVISION: ReadonlySet<AssistantHostRefusal> = new Set(['route', 'unknown']);

const Reasons = z
  .array(AssistantHostReason)
  .max(ASSISTANT_HOST_REASONS.length)
  .refine((all) => new Set(all).size === all.length, 'each reason once');
const Offers = z
  .array(AssistantHostPurpose)
  .max(ASSISTANT_HOST_PURPOSES.length)
  .refine((all) => new Set(all).size === all.length, 'each step once');

/** Whether the owner lets the box download updates now: through its own Link, and directly from the internet. */
export const AssistantHostDownloads = z.strictObject({ ownLink: z.boolean(), direct: z.boolean() });
export type AssistantHostDownloads = z.infer<typeof AssistantHostDownloads>;

/** An approval that waits at the box: its step and when it ends. Never its code. */
export const AssistantHostPending = z.strictObject({ purpose: AssistantHostPurpose, expires: Timestamp });
export type AssistantHostPending = z.infer<typeof AssistantHostPending>;

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** `status`'s answer. */
export const AssistantHostStatus = z
  .strictObject({
    status: z.literal('host'),
    /** What was read; null when nothing could be (`unknown`). */
    revision: AssistantHostRevision.nullable(),
    state: AssistantHostState,
    reasons: Reasons,
    failure: AssistantHostFailure.nullable(),
    /** Whether the assistant, set up as the box's operator set it up, uses the internet from the Home box. */
    internet: z.boolean(),
    downloads: AssistantHostDownloads,
    /** File pinned by this Home image. Never a URL, a path or a caller's choice of installer. */
    installerFile: z
      .string()
      .max(80)
      .regex(/^whombat-installer-v[0-9]+(?:\.[0-9]+)+\.iso$/)
      .optional(),
    offers: Offers,
    pending: AssistantHostPending.nullable(),
    /** When the host last reported; null when it didn't. */
    reported: Timestamp.nullable(),
  })
  .refine((s) => (s.revision === null) === (s.state === 'unknown'), 'a revision whenever the report was read')
  .refine((s) => s.reasons.length > 0 === (s.state === 'unsupported'), 'reasons exactly when unsupported')
  .refine((s) => (s.failure !== null) === (s.state === 'failed'), 'a failure exactly when failed')
  .refine((s) => sameList(s.offers, ASSISTANT_HOST_OFFERS[s.state]), 'the steps the state offers')
  .refine((s) => s.state !== 'unknown' || !s.internet, 'no internet use known when nothing is');
export type AssistantHostStatus = z.infer<typeof AssistantHostStatus>;

export const AssistantHostOutput = z.discriminatedUnion('status', [
  AssistantHostStatus,
  /**
   * An approval's answer, the only one with the code: show it to the owner now, keep it nowhere. The owner types it at
   * the Home box's console before `expires`, for exactly this step.
   */
  z.strictObject({
    status: z.literal('authorized'),
    purpose: AssistantHostPurpose,
    code: AssistantHostCode,
    expires: Timestamp,
    attempts: z.number().int().min(1).max(ASSISTANT_HOST_CODE_ATTEMPTS),
    revision: AssistantHostRevision,
  }),
  z
    .strictObject({
      status: z.literal('refused'),
      why: AssistantHostRefusal,
      revision: AssistantHostRevision.nullable(),
    })
    .refine(
      (r) => (r.revision === null) === REFUSED_WITHOUT_REVISION.has(r.why),
      'the revision now, when the report was read',
    ),
]);
export type AssistantHostOutput = z.infer<typeof AssistantHostOutput>;
export type AssistantHostAuthorized = Extract<AssistantHostOutput, { status: 'authorized' }>;

/**
 * Whether `output` is an answer the Home box may give to `input`: `host` to `status`; `authorized` for exactly the
 * step asked, at the revision named; `refused` to an approval. An app drops any other, and a code with it.
 */
export function assistantHostAnswers(input: AssistantHostInput, output: AssistantHostOutput): boolean {
  switch (output.status) {
    case 'host':
      return input.action === 'status';
    case 'authorized':
      return (
        input.action === 'authorize' && output.purpose === input.purpose && output.revision === input.revision
      );
    case 'refused':
      return input.action === 'authorize';
  }
}

/* The check the Home box makes, in order --------------------------------------------------------------------------- */

/** What the Home box holds now, for an approval's checks. */
export interface AssistantHostBoxNow {
  readonly route: HomeRoute;
  /** `status` as the box would answer it now. */
  readonly view: Pick<AssistantHostStatus, 'revision' | 'state' | 'internet'>;
  /** Approvals the box gave in the hour before now. */
  readonly authorizedLastHour: number;
}

/**
 * An approval, checked in the order `ASSISTANT_HOST_REFUSALS` gives. One that passes replaces any approval the box
 * holds; the box then makes the code and answers `authorized`.
 */
export function assistantHostAuthorizeCheck(
  input: AssistantHostAuthorizeInput,
  box: AssistantHostBoxNow,
):
  | { readonly do: 'authorize' }
  | {
      readonly do: 'refuse';
      readonly why: AssistantHostRefusal;
      readonly revision: AssistantHostRevision | null;
    } {
  if (!assistantHostRouteAllowed(box.route)) return { do: 'refuse', why: 'route', revision: null };
  const { revision, state, internet } = box.view;
  if (revision === null || state === 'unknown') return { do: 'refuse', why: 'unknown', revision: null };
  if (input.revision !== revision) return { do: 'refuse', why: 'stale', revision };
  if (!(assistantHostOffers(state) as readonly string[]).includes(input.purpose))
    return { do: 'refuse', why: 'not_offered', revision };
  if (
    input.purpose === 'install' &&
    (input.disclosure !== ASSISTANT_HOST_DISCLOSURE || input.internet !== internet)
  )
    return { do: 'refuse', why: 'disclosure', revision };
  if (
    !Number.isSafeInteger(box.authorizedLastHour) ||
    box.authorizedLastHour >= ASSISTANT_HOST_AUTHORIZE_PER_HOUR
  )
    return { do: 'refuse', why: 'too_often', revision };
  return { do: 'authorize' };
}

/** The box's root socket reads the status for support and never asks for a code: support never approves a step. */
export function assistantHostForSupport(input: unknown): boolean {
  return (
    typeof input === 'object' &&
    input !== null &&
    !Array.isArray(input) &&
    (input as { action?: unknown }).action === 'status'
  );
}

/* For the apps --------------------------------------------------------------------------------------------------- */

/**
 * What an app shows of the assistant on a Home box: nothing below 2.47 (`older`) or to anyone but the owner
 * (`unavailable`); the status to the owner (`status`); and the steps to approve too, on the home network only
 * (`approve`).
 */
export function assistantHostView(
  minor: number,
  asker: { readonly role: HomeRole; readonly route: HomeRoute },
): 'older' | 'unavailable' | 'status' | 'approve' {
  if (!Number.isSafeInteger(minor) || minor < HOME_ASSISTANT_HOST_MINOR) return 'older';
  if (asker.role !== 'owner') return 'unavailable';
  return assistantHostRouteAllowed(asker.route) ? 'approve' : 'status';
}

/* The call -------------------------------------------------------------------------------------------------------- */

export const ASSISTANT_HOST_CALL_NAMES = ['assistant.host'] as const;
export type AssistantHostCallName = (typeof ASSISTANT_HOST_CALL_NAMES)[number];

/** For `HOME_CALLS`: the owner's alone. An approval changes nothing by itself; the console does the step. */
export const ASSISTANT_HOST_CALL_SPECS = {
  'assistant.host': {
    input: AssistantHostInput,
    output: AssistantHostOutput,
    answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
    need: 'owner' as HomeCallSpec['need'],
    whombatOwner: false,
    screens: false,
    agents: false,
    changes: 'nothing' as HomeCallSpec['changes'],
    since: HOME_ASSISTANT_HOST_MINOR,
  },
} as const satisfies Record<AssistantHostCallName, HomeCallSpec>;
