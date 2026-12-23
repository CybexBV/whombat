/**
 * Whombat Home session operation envelope (docs/decisions/home.md): one shared request (`homeBox.call`) carrying
 * `@whombat/home-api`'s `HomeCall` in and `HomeAnswer` out, for Home API 1.x and 2 alike: an answer's error is any
 * code either major has. Kept in `@whombat/protocol` without adding a dependency on `@whombat/home-api`;
 * `packages/home-api/test/names.test.ts` and `v2-roundtrip.test.ts` check the shapes stay in step.
 */
import { z } from 'zod';

const HomeApiVersionShape = z.object({
  major: z.number().int().min(1).max(65_535),
  minor: z.number().int().min(0).max(65_535),
});

export const HomeTimestamp = z.iso.datetime({ offset: true });
const WhoMustUpdate = z.enum(['whombat', 'home_box']);
export const HomeId = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);
export const HomeValueWordShape = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);
export const HomeValueId = z
  .string()
  .regex(/^([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\.([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)$/);
const HomeName = z.string().trim().min(1).max(80);
export const HomeRequestId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
export const HomeStateWordShape = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
export const HomeUnitShape = z.enum(['°C', '%', 'W', 'kWh', 'V', 'A', 'lx', 'm/s', 'mm/h', 'h', 'K', 'm³']);
export const HomeReadingShape = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('number'), value: z.number(), unit: HomeUnitShape }),
  z.object({ kind: z.literal('on'), on: z.boolean() }),
  z.object({ kind: z.literal('open'), open: z.boolean() }),
  z.object({ kind: z.literal('presence'), present: z.boolean() }),
  z.object({ kind: z.literal('state'), state: HomeStateWordShape }),
  z.object({
    kind: z.literal('colour'),
    hue: z.number().min(0).max(360),
    saturation: z.number().min(0).max(100),
  }),
]);
/** Home API 1.2's `ValueRange`: what a control may set (from 2.8, also `colour`). */
const HomeValueRange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('on') }),
  z.object({ kind: z.literal('open') }),
  z
    .object({
      kind: z.literal('number'),
      min: z.number(),
      max: z.number(),
      step: z.number().positive(),
      unit: HomeUnitShape,
    })
    .refine((r) => r.min < r.max, 'min below max')
    .refine((r) => r.step <= r.max - r.min, 'a step fits the range'),
  z.object({
    kind: z.literal('state'),
    states: z
      .array(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/))
      .min(2)
      .max(16),
  }),
  z.object({ kind: z.literal('colour') }),
]);
const HomeRole = z.enum(['owner', 'admin', 'member']);
const LinkJob = z.enum(['backups', 'updates', 'screens', 'agents']);

export const HomeErrorShape = z.discriminatedUnion('code', [
  z.object({ code: z.literal('not_paired') }),
  z.object({ code: z.literal('unreachable'), since: HomeTimestamp, device: HomeId.optional() }),
  z.object({
    code: z.literal('unsupported_version'),
    homeBox: HomeApiVersionShape,
    whoMustUpdate: WhoMustUpdate,
  }),
  z.object({ code: z.literal('unknown_call'), call: z.string().max(64) }),
  z.object({ code: z.literal('owners_only') }),
  z.object({
    code: z.literal('not_found'),
    what: z.enum([
      'room',
      'device',
      'value',
      'difference',
      'preview',
      'backup',
      'person',
      'way',
      'invite',
      'join',
      'box',
      'tunnel',
      /* Home API 2.1: a screen applying a scene can hear `scene`. */
      'rule',
      'scene',
      'draft',
      /* Home API 2.4: the move from Home Assistant. */
      'review_item',
      'room_group',
      /* Home API 2.6: floors and discovered network candidates. */
      'floor',
      'discovered',
      /* Home API 2.7: a remote help visit without a command line. */
      'visit',
      /* Home API 2.9: a connector, a build, a connector's setup, a sign-in of the builder. */
      'connector',
      'build',
      'setup',
      'signin',
      /* Home API 2.14: a dashboard, a suggestion of the AI move. */
      'dashboard',
      'proposal',
    ]),
  }),
  z.object({ code: z.literal('invalid_input'), paths: z.array(z.string().max(120)).max(8) }),
  z.object({ code: z.literal('no_box_waiting') }),
  z.object({ code: z.literal('wrong_letters') }),
  z.object({ code: z.literal('too_many_tries'), until: HomeTimestamp }),
  z.object({ code: z.literal('already_paired') }),
  z.object({ code: z.literal('expired') }),
  z.object({ code: z.literal('busy'), until: HomeTimestamp }),
  z.object({
    code: z.literal('home_assistant'),
    problem: z.enum(['not_connected', 'unreachable', 'refused', 'not_admin', 'no_knx', 'not_found']),
  }),
  z.object({ code: z.literal('too_big') }),
  z.object({
    code: z.literal('import_source'),
    source: z.enum(['github', 'upload', 'zip']),
    problem: z.enum(['unreadable', 'not_found', 'too_big', 'no_config']),
  }),
  z.object({ code: z.literal('wrong_recovery_code') }),
  // Home API 1.2: control. Only an asker at 1.2 makes the calls that answer these.
  z.object({ code: z.literal('paused'), since: HomeTimestamp, by: HomeName.nullable() }),
  z.object({ code: z.literal('out_of_range'), value: HomeValueId, range: HomeValueRange }),
  z.object({
    code: z.literal('not_controllable'),
    value: HomeValueId,
    // From Home API 2.46 a setting that cannot displace an existing choice has no review.
    why: z.enum(['read_only', 'not_on_this_screen', 'unlock_first', 'held']),
  }),
  z.object({
    code: z.literal('not_confirmed'),
    request: HomeRequestId,
    value: HomeValueId,
    sentAt: HomeTimestamp,
  }),
  // Home API 2: a Home box shared by several people.
  z.object({ code: z.literal('not_linked') }),
  z.object({ code: z.literal('not_allowed'), need: HomeRole }),
  z.object({ code: z.literal('job_off'), job: LinkJob }),
  z.object({ code: z.literal('already_joined') }),
  z.object({ code: z.literal('waiting_approval'), until: HomeTimestamp }),
  z.object({ code: z.literal('not_approved') }),
  z.object({ code: z.literal('invite'), problem: z.enum(['unknown', 'expired', 'used', 'other_box']) }),
  z.object({ code: z.literal('removed') }),
  z.object({
    code: z.literal('full'),
    what: z.enum(['people', 'ways', 'invites', 'joins', 'boxes', 'rules', 'scenes', 'dashboards']),
  }),
  z.object({ code: z.literal('only_owner') }),
  z.object({ code: z.literal('tunnel'), problem: z.enum(['closed', 'too_many']) }),
  // Home API 2.4: a step of the move from Home Assistant out of its order.
  z.object({
    code: z.literal('migration'),
    problem: z.enum(['not_brought_in', 'control_first', 'rooms_first', 'hand_back_first', 'not_in_shadow']),
  }),
  // Home API 2.7: remote help couldn't be turned on.
  z.object({
    code: z.literal('remote_help'),
    problem: z.enum([
      'passkey_required',
      'passkey_failed',
      'forever_not_allowed',
      'remote_help_unavailable',
      'remote_help_busy',
      'link_off',
    ]),
  }),
  // Home API 2.62: nothing came along from this Whombat.
  z.object({
    code: z.literal('bring'),
    problem: z.enum(['passkey_required', 'passkey_new', 'passkey_failed', 'expired']),
  }),
  // Home API 2.8: Matter commissioning failed.
  z.object({
    code: z.literal('matter'),
    problem: z.enum([
      'invalid_code',
      'ble_only',
      'not_found',
      'timeout',
      'wrong_passcode',
      'commissioning_failed',
      'busy',
      'door_lock_unsupported',
    ]),
  }),
  // Home API 2.9: a connectors or builder call changed nothing.
  z.object({
    code: z.literal('connector'),
    problem: z.enum([
      'learning_off',
      'signed_out',
      'build_running',
      'low_memory',
      'no_room',
      'not_learnable',
      'not_ready',
      'built_in',
      'allowed_not_offered',
      'link_off',
      'ended',
    ]),
  }),
  // Home API 2.14: a dashboard saved meanwhile, a rule that can't be changed here or taken over before its check, the
  // AI move.
  z.object({ code: z.literal('conflict'), what: z.enum(['dashboard']), revision: z.number().int().min(1) }),
  z.object({ code: z.literal('rule_not_editable'), rule: z.string().regex(/^hr_[a-z2-7]{16}$/) }),
  z.object({
    code: z.literal('check_needed'),
    rule: z.string().regex(/^hr_[a-z2-7]{16}$/),
    state: z.enum(['waiting', 'different', 'unsupported']),
  }),
  z.object({
    code: z.literal('move_ai'),
    problem: z.enum(['learning_off', 'signed_out', 'low_memory', 'busy', 'no_home_assistant', 'not_running']),
  }),
  // Home API 2.46. Only a person's own session can receive or confirm a connector review.
  z.strictObject({
    code: z.literal('confirm_control'),
    value: HomeValueId,
    request: HomeRequestId,
    name: HomeName,
    setting: HomeName,
    range: HomeValueRange,
    set: z.union([
      z.boolean(),
      z.number(),
      HomeStateWordShape,
      z.object({ hue: z.number().min(0).max(360), saturation: z.number().min(0).max(100) }),
    ]),
    at: HomeTimestamp,
    expires: HomeTimestamp,
    review: z.uuid(),
    nextRequest: HomeRequestId,
  }),
  // Home API 2.46: a `control` on a target's value that Home's engine didn't send (a screen's, through this Whombat).
  z.object({
    code: z.literal('held'),
    value: HomeValueId,
    request: HomeRequestId,
    target: z.string().regex(/^ht_[a-z2-7]{16}$/),
    revision: z.number().int().min(0),
    name: HomeName,
    intent: z.object({
      action: z.string().regex(/^[a-z]{1,16}$/),
      value: z.union([z.boolean(), z.number(), z.string().max(16)]),
    }),
    at: HomeTimestamp,
    clock: z.enum(['trusted', 'untrusted']),
    problem: z.enum([
      'changed',
      'protection',
      'other_writer',
      'waiting',
      'stale',
      'needs_plan',
      'confirmation_required',
    ]),
  }),
]);

/** Input of `homeBox.call`: matches `@whombat/home-api` `HomeCall`. */
export const HomeBoxCallInput = z.object({
  api: HomeApiVersionShape,
  lang: z.enum(['en', 'nl']),
  call: z.string().regex(/^[a-z][a-zA-Z]{0,31}(?:\.[a-z][a-zA-Z]{0,31}){0,2}$/),
  input: z.unknown(),
});
export type HomeBoxCallInput = z.infer<typeof HomeBoxCallInput>;

/** Output of `homeBox.call`: matches `@whombat/home-api` `HomeAnswer`. */
export const HomeBoxCallOutput = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), api: HomeApiVersionShape, output: z.unknown() }),
  z.object({ ok: z.literal(false), api: HomeApiVersionShape, error: HomeErrorShape }),
]);
export type HomeBoxCallOutput = z.infer<typeof HomeBoxCallOutput>;

/**
 * Input of `homeBox.haFiles` (session minor 138, `HOME_HA_FOLDER_MINOR`; docs/decisions/home.md HOM-275): the Whombat's
 * own Home Assistant connection whose folder it reads over SSH for Bring in, as `ha.candidates` named it. The export
 * stream's bytes are a zip (`HOME_HA_FOLDER_CONTENT_TYPE`) of only the files Home Bring in opens; the app hands it to
 * the Home box's `import.preview` from `{kind: 'zip'}`. The Whombat's owner only.
 */
export const HomeBoxHaFilesInput = z.strictObject({
  connection: z.string().regex(/^con_[A-Za-z0-9_-]{1,64}$/),
});
export type HomeBoxHaFilesInput = z.infer<typeof HomeBoxHaFilesInput>;

/** What `homeBox.haFiles` streams: a zip. */
export const HOME_HA_FOLDER_CONTENT_TYPE = 'application/zip';

/** The export op's output, as its stream carries it: the zip's bytes. */
export const HomeBoxHaFilesZip = z.custom<Uint8Array>((v) => v instanceof Uint8Array, 'a zip');
