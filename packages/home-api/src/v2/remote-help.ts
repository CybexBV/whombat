/**
 * Remote help on a Home box (2.7; Whombat docs/decisions/home.md, and remote-help.md, whose design it keeps): the owner
 * lets Whombat support into this Home box for an hour, a day or a week, at *Look* or *Look and fix*, sees who is
 * connected and what they did, and stops it at once. The support service on the Home box is Whombat's own and the only
 * judge of what support may do; support reaches the box only through its own Link, so nothing listens on any network
 * and a grant runs only while that Link is on (`link`).
 *
 * The shapes are Whombat's session ones (`@whombat/protocol/session` `RemoteHelpState`, `RemoteHelpVisit`, …): the same
 * field names, words and limits, so an app reads them the same way. Only who granted it differs: a person of this Home
 * box (`grantedBy.person`), not a Whombat account. The words and limits are copied from `@whombat/core/domain`, since
 * this package imports nothing but zod; Whombat's tests check they stay equal.
 *
 * | Call | Input | Output |
 * |---|---|---|
 * | `remoteHelp` | `{}` | `HomeRemoteHelpState` |
 * | `remoteHelp.confirmBegin` | `{level, duration, rpId?}` | `{nonce, options}` (both null: confirm in a dialog) |
 * | `remoteHelp.start` | `{level, duration, passkey?}` | `HomeRemoteHelpState` |
 * | `remoteHelp.stop` | `{}` | `HomeRemoteHelpState` |
 * | `remoteHelp.visits` | `{before?, limit?}` | `{visits}` |
 * | `remoteHelp.transcript` | `{visitId, from?}` | `{text, from, next, size}` |
 *
 * All the owner's. A refusal is `{code: 'remote_help', problem}` (`HomeRemoteHelpProblem` in `errors.ts`, Whombat's
 * refusal words plus `link_off`); a visit without a command line is `not_found` (`visit`). The owners hear `changed` with `remote_help`
 * when the state changes: a grant, a stop, an expiry, a lock-out, someone connecting or leaving.
 */
import { z } from 'zod';
import { Name, Timestamp } from '../common.js';
import { utf8Length } from '../sizes.js';
import { PasskeyAssertion } from './app-session.js';
import { PersonalPasskeyNonce, PersonalPasskeyRpId } from './passkeys.js';
import { PersonId } from './people.js';

/** The minor of major 2 that brings remote help to the Home box. */
export const HOME_REMOTE_HELP_MINOR = 7;

/* Whombat's words and limits (`@whombat/core/domain`), copied ---------------------------------------------------- */

/** *Look*: read-only commands as an unprivileged user. *Look and fix*: also root, restarts and local connections. */
export const HOME_REMOTE_HELP_LEVELS = ['look', 'fix'] as const;
export const HomeRemoteHelpLevel = z.enum(HOME_REMOTE_HELP_LEVELS);
export type HomeRemoteHelpLevel = z.infer<typeof HomeRemoteHelpLevel>;

/** How long a grant lasts. `forever` only on a test box (`foreverAllowed`): the support service decides. */
export const HOME_REMOTE_HELP_DURATIONS = ['hour', 'day', 'week', 'forever'] as const;
export const HomeRemoteHelpDuration = z.enum(HOME_REMOTE_HELP_DURATIONS);
export type HomeRemoteHelpDuration = z.infer<typeof HomeRemoteHelpDuration>;

/** The only things *Look* runs. */
export const HOME_REMOTE_HELP_LOOK_COMMANDS = [
  'help',
  'status',
  'units',
  'logs',
  'boots',
  'hardware',
  'network',
  'disks',
  'memory',
  'processes',
  'updates',
  'report',
] as const;
export const HomeRemoteHelpLookCommand = z.enum(HOME_REMOTE_HELP_LOOK_COMMANDS);
export type HomeRemoteHelpLookCommand = z.infer<typeof HomeRemoteHelpLookCommand>;

/** What a step of a visit was. */
export const HOME_REMOTE_HELP_STEP_KINDS = [
  'connected',
  'left',
  'look',
  'exec',
  'shell',
  'restart',
  'forward',
  'refused',
  'wrong_code',
] as const;
export const HomeRemoteHelpStepKind = z.enum(HOME_REMOTE_HELP_STEP_KINDS);
export type HomeRemoteHelpStepKind = z.infer<typeof HomeRemoteHelpStepKind>;

/** Why the box stopped a step: it needs *Look and fix*, a wrong help code, the certificate, a bound, a command. */
export const HOME_REMOTE_HELP_REFUSALS = [
  'level',
  'code',
  'certificate',
  'limit',
  'unknown_command',
  'bad_arguments',
] as const;
export const HomeRemoteHelpRefusal = z.enum(HOME_REMOTE_HELP_REFUSALS);
export type HomeRemoteHelpRefusal = z.infer<typeof HomeRemoteHelpRefusal>;

/** Whombat's bounds of remote help, the same on a Home box. */
export const HOME_REMOTE_HELP_LIMITS = {
  visitIdleS: 900,
  keepDays: 90,
  keepBytes: 500 * 2 ** 20,
  wrongCodes: 5,
  stepsPerVisit: 2_000,
  stepsShown: 200,
  commandLineChars: 500,
  nameChars: 40,
  transcriptBytesPerVisit: 50 * 2 ** 20,
  connectedMax: 8,
} as const;

/** A help code: six characters of Crockford's base32, upper case (shown `KQ7·2MX`). */
export const HOME_REMOTE_HELP_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{6}$/;
/** A systemd unit a step names (`whombat-home-box.service`). */
export const HOME_REMOTE_HELP_UNIT_RE = /^[A-Za-z0-9@._-]{1,80}$/;
/** The longest `seconds` a step says (ten years: a command line on a Forever grant). */
export const HOME_REMOTE_HELP_STEP_SECONDS_MAX = 315_360_000;

/* The Home box's own bounds -------------------------------------------------------------------------------------- */

/** A `remoteHelp.confirmBegin` nonce lives this long in the session, for one `remoteHelp.start`. */
export const HOME_REMOTE_HELP_CONFIRM_TTL_S = 300;
/** At most this many visits an answer of `remoteHelp.visits` holds. */
export const HOME_REMOTE_HELP_VISITS_MAX = 10;
/** At most this many bytes of UTF-8 text a slice of `remoteHelp.transcript` holds. */
export const HOME_REMOTE_HELP_TRANSCRIPT_SLICE_BYTES = 16_384;

/* Shapes --------------------------------------------------------------------------------------------------------- */

/** Text drawn on one line: any script, no control, format or surrogate code points, no separator but a space. */
const displayLine = (max: number) =>
  z.string().regex(new RegExp(`^(?:[^\\p{Cc}\\p{Cf}\\p{Cs}\\p{Z}]| ){1,${max}}$`, 'u'));
const B64U = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);

export const HomeRemoteHelpCode = z.string().regex(HOME_REMOTE_HELP_CODE_RE);
/** Who visits, as the owner reads it (`Whombat support`): never an id. */
export const HomeRemoteHelpWho = displayLine(HOME_REMOTE_HELP_LIMITS.nameChars);
/** A visit's id: safe in a path. */
export const HomeRemoteHelpVisitId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export type HomeRemoteHelpVisitId = z.infer<typeof HomeRemoteHelpVisitId>;

/**
 * A step of a visit, as the support service records it: `command` (a `look`), `units` (`logs` of those parts, the part
 * a `restart` restarted), `line` (an `exec`'s command line, one line), `seconds` (how long a `shell` lasted), `target`
 * (a `forward`'s address or socket) with its `bytes`, `reason` (a `refused`). Typed input is never recorded.
 * `homeRemoteHelpStepValid` checks what the schema can't.
 */
export const HomeRemoteHelpStep = z.object({
  at: Timestamp,
  kind: HomeRemoteHelpStepKind,
  command: HomeRemoteHelpLookCommand.optional(),
  units: z.array(z.string().regex(HOME_REMOTE_HELP_UNIT_RE)).max(8).optional(),
  line: displayLine(HOME_REMOTE_HELP_LIMITS.commandLineChars).optional(),
  seconds: z.number().int().min(0).max(HOME_REMOTE_HELP_STEP_SECONDS_MAX).optional(),
  target: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[\x20-\x7e]*$/)
    .optional(),
  bytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  reason: HomeRemoteHelpRefusal.optional(),
});
export type HomeRemoteHelpStep = z.infer<typeof HomeRemoteHelpStep>;

/**
 * What the schema can't say of a step: a `look` names its `command`, and only `logs` names `units`; an `exec` has its
 * `line`; a `shell` its `seconds`; a `restart` exactly one unit; a `forward` its `target`; a `refused` its `reason`;
 * `bytes` only on a `forward`.
 */
export function homeRemoteHelpStepValid(step: HomeRemoteHelpStep): boolean {
  const units = step.units?.length ?? 0;
  if (step.bytes !== undefined && step.kind !== 'forward') return false;
  switch (step.kind) {
    case 'look':
      return step.command !== undefined && (units === 0 || step.command === 'logs');
    case 'exec':
      return step.line !== undefined;
    case 'shell':
      return step.seconds !== undefined;
    case 'restart':
      return units === 1;
    case 'forward':
      return step.target !== undefined;
    case 'refused':
      return step.reason !== undefined;
    default:
      return true;
  }
}

/**
 * A visit: one certificate, from its first connection until it expires or 15 minutes pass without one (`endedAt` null
 * while it lasts). `steps` the newest that fit, oldest first, `truncated` when it had more; `transcriptBytes` the
 * command-line output kept (`remoteHelp.transcript`; 0: none).
 */
export const HomeRemoteHelpVisit = z.object({
  id: HomeRemoteHelpVisitId,
  who: HomeRemoteHelpWho,
  level: HomeRemoteHelpLevel,
  startedAt: Timestamp,
  endedAt: Timestamp.nullable(),
  steps: z.array(HomeRemoteHelpStep).max(HOME_REMOTE_HELP_LIMITS.stepsShown),
  truncated: z.boolean(),
  transcriptBytes: z.number().int().min(0).max(HOME_REMOTE_HELP_LIMITS.transcriptBytesPerVisit),
});
export type HomeRemoteHelpVisit = z.infer<typeof HomeRemoteHelpVisit>;

/**
 * The grant: its level, since when, until when (null: Forever), the person of this Home box who granted it (or last
 * changed it), and the help code support needs, where one is required.
 */
export const HomeRemoteHelpGrant = z.object({
  level: HomeRemoteHelpLevel,
  since: Timestamp,
  until: Timestamp.nullable(),
  grantedBy: z.object({ person: PersonId, name: Name }),
  helpCode: HomeRemoteHelpCode.nullable(),
});
export type HomeRemoteHelpGrant = z.infer<typeof HomeRemoteHelpGrant>;

/** Someone connected now: their visit, who, since when. */
export const HomeRemoteHelpConnected = z.object({
  visitId: HomeRemoteHelpVisitId,
  who: HomeRemoteHelpWho,
  since: Timestamp,
});
export type HomeRemoteHelpConnected = z.infer<typeof HomeRemoteHelpConnected>;

/**
 * Remote help as the owner sees it: whether it works on this Home box (`available`), whether it offers Forever and
 * needs a help code, the grant (null: off), who is connected, and whether the box's own Link is on now (`link`): support
 * reaches the box only through it, so with it off nobody can come in and a new grant is refused (`link_off`).
 * `homeRemoteHelpStateValid` checks the rest.
 */
export const HomeRemoteHelpState = z.object({
  available: z.boolean(),
  foreverAllowed: z.boolean(),
  helpCodeRequired: z.boolean(),
  grant: HomeRemoteHelpGrant.nullable(),
  connected: z.array(HomeRemoteHelpConnected).max(HOME_REMOTE_HELP_LIMITS.connectedMax),
  link: z.boolean(),
});
export type HomeRemoteHelpState = z.infer<typeof HomeRemoteHelpState>;

/**
 * What the schema can't say of a state: nobody connected without a grant; a grant only where it is `available`; a help
 * code exactly when one is required; Forever only where allowed; each visit connected once.
 */
export function homeRemoteHelpStateValid(s: HomeRemoteHelpState): boolean {
  if (new Set(s.connected.map((c) => c.visitId)).size !== s.connected.length) return false;
  if (s.grant === null) return s.connected.length === 0;
  if (!s.available) return false;
  if ((s.grant.helpCode !== null) !== s.helpCodeRequired) return false;
  return s.grant.until !== null || s.foreverAllowed;
}

/* Calls ---------------------------------------------------------------------------------------------------------- */

export const HomeRemoteHelpNothing = z.strictObject({});

/**
 * The owner is about to turn it on for this choice. `rpId`: the RP the device holds its passkey under, as in
 * `personalPasskey.begin`.
 */
export const HomeRemoteHelpConfirmBeginInput = z.strictObject({
  level: HomeRemoteHelpLevel,
  duration: HomeRemoteHelpDuration,
  rpId: PersonalPasskeyRpId.optional(),
});

/** What `navigator.credentials.get` takes, as JSON: always for one of the owner's passkeys on this Home box. */
export const HomeRemoteHelpRequestOptions = z.object({
  challenge: B64U(86),
  rpId: PersonalPasskeyRpId,
  allowCredentials: z
    .array(
      z.object({
        id: B64U(1_364),
        type: z.literal('public-key'),
        transports: z
          .array(
            z
              .string()
              .min(1)
              .max(32)
              .regex(/^[a-z][a-z-]*$/),
          )
          .max(16)
          .optional(),
      }),
    )
    .max(16),
  userVerification: z.enum(['required', 'preferred', 'discouraged']),
  timeout: z.number().int().min(1_000).max(600_000).optional(),
});
export type HomeRemoteHelpRequestOptions = z.infer<typeof HomeRemoteHelpRequestOptions>;

/**
 * With a passkey of the owner's on this Home box under that RP ID: a nonce the session keeps for
 * `HOME_REMOTE_HELP_CONFIRM_TTL_S` (a new begin replaces it) and the options for the touch, whose challenge is
 * Whombat's `passkeyRemoteHelpChallengeBase64url({nonce, endpoint, level, duration})` (purpose `whombat-remote-help/1`)
 * with `endpoint` the Home box's PeerId. The app computes it again and signs nothing else. Without one, both null: the
 * app confirms in a dialog.
 */
export const HomeRemoteHelpConfirmBeginOutput = z
  .object({
    nonce: PersonalPasskeyNonce.nullable(),
    options: HomeRemoteHelpRequestOptions.nullable(),
  })
  .refine((b) => (b.nonce === null) === (b.options === null), 'a nonce comes with its options');
export type HomeRemoteHelpConfirmBeginOutput = z.infer<typeof HomeRemoteHelpConfirmBeginOutput>;

/**
 * Turn it on, or change its level or time. `passkey`: the touch over the begin's challenge for this same choice; it
 * uses the begin up. An owner without a passkey here sends none. Refusals: `passkey_required`, `passkey_failed`,
 * `forever_not_allowed`, `remote_help_unavailable`, `remote_help_busy`, `link_off`.
 */
export const HomeRemoteHelpStartInput = z.strictObject({
  level: HomeRemoteHelpLevel,
  duration: HomeRemoteHelpDuration,
  passkey: PasskeyAssertion.optional(),
});

/** “What support did”, newest first: `limit` (default and at most `HOME_REMOTE_HELP_VISITS_MAX`) visits older than `before`. */
export const HomeRemoteHelpVisitsInput = z.strictObject({
  before: HomeRemoteHelpVisitId.optional(),
  limit: z.number().int().min(1).max(HOME_REMOTE_HELP_VISITS_MAX).optional(),
});

/**
 * The visits, each with the newest steps that fit: the whole answer fits one frame (`HOME_LINK_FRAME_MAX_BYTES`), so
 * the Home box leaves out a visit's older steps (`truncated`) until it does.
 */
export const HomeRemoteHelpVisits = z.object({
  visits: z.array(HomeRemoteHelpVisit).max(HOME_REMOTE_HELP_VISITS_MAX),
});
export type HomeRemoteHelpVisits = z.infer<typeof HomeRemoteHelpVisits>;

const TranscriptByte = z.number().int().min(0).max(HOME_REMOTE_HELP_LIMITS.transcriptBytesPerVisit);

/** A visit's command-line output from byte `from` (0 when absent). */
export const HomeRemoteHelpTranscriptInput = z.strictObject({
  visitId: HomeRemoteHelpVisitId,
  from: TranscriptByte.optional(),
});

/**
 * A slice of a visit's command-line output: UTF-8 text from byte `from`, at most
 * `HOME_REMOTE_HELP_TRANSCRIPT_SLICE_BYTES` of it, cut on a character boundary; `next` the byte to ask from, null at the
 * end; `size` the whole record's bytes. Terminal control sequences are taken out, new lines and tabs stay.
 */
export const HomeRemoteHelpTranscriptSlice = z
  .object({
    text: z.string().refine((t) => utf8Length(t) <= HOME_REMOTE_HELP_TRANSCRIPT_SLICE_BYTES, 'too long'),
    from: TranscriptByte,
    next: TranscriptByte.nullable(),
    size: TranscriptByte,
  })
  .refine(
    (s) => s.from <= s.size && (s.next === null || (s.next > s.from && s.next <= s.size)),
    'out of order',
  );
export type HomeRemoteHelpTranscriptSlice = z.infer<typeof HomeRemoteHelpTranscriptSlice>;
