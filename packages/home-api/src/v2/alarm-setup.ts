/**
 * Home API 2.34: the owner sets up the local alarm (`alarm.setup`, `alarm.setup.preview`, `alarm.setup.save`,
 * `alarm.operation`), alone, in their own session on the home network or the box's own Link
 * (`alarmSetupRouteAllowed`), never through a Whombat, a shared screen, an assistant or the box's root socket.
 *
 * - **Read.** `alarm.setup` answers the saved setup (`alarm-model.ts`), its revision and digest, how it runs (`off` or
 *   `shadow`) and what an undo would go back to.
 * - **Preview.** `alarm.setup.preview` takes a draft, or `undo`, at the revision seen. The Home box reviews it against
 *   its own equipment and people exactly as a save will, and answers every problem by path and fixed code, the outputs
 *   the alarm would own and those it would free, each person's grants gained and lost, what a save clears (latches,
 *   lockouts, transfer evidence), the partitions that must be disarmed first, and, when nothing stands in the way, a
 *   single-use token for that owner, that change and that revision, for `ALARM_SETUP_CONFIRM_SECONDS`.
 * - **Save off.** `alarm.setup.save` names the token and the revision. The Home box reviews the change again and saves
 *   it only when nothing differs, always `off`, with no transfer evidence, every partition disarmed and nothing latched.
 *   A new setup, a restored one or a removal is one save; nothing physical is replayed.
 * - **Undo.** The Home box keeps the setup saved before the last save, once. Undo previews and saves going back to it
 *   (`restore`), or removing the alarm when there was none (`remove`); after an undo there is nothing to undo.
 * - **Rehearse.** `alarm.operation` switches between `off` and `shadow` at the revision and digest seen. In shadow the
 *   alarm computes and records what it would do (arming, delays, triggers, latches, the walk test) and withholds every
 *   siren, lock, gate and alert. 2.34 has no way to drive equipment: no live operation, no transfer evidence, no output
 *   connected.
 *
 * Refusals are answers of the calls with fixed words, so 2.34 adds no error code. Below 2.34 the calls are unknown.
 */
import { z } from 'zod';
import { Timestamp, ValueId } from '../common.js';
import {
  ALARM_ACCESS_MAX,
  ALARM_GRANTS_MAX,
  ALARM_LATCH_KINDS,
  ALARM_PARTITIONS_MAX,
  ALARM_SIRENS_MAX,
  ALARM_SOUNDERS_MAX,
  AlarmDigest,
  AlarmItemId,
  AlarmOperation,
  AlarmRuns,
  AlarmSetup,
  AlarmSetupRevision,
} from './alarm-model.js';
import { SetupConfirm } from './device-channels.js';
import { PersonId } from './people.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/** The routes the owner's setup calls may come by, reads included. */
export const ALARM_SETUP_ROUTES = ['home_network', 'own_link'] as const satisfies readonly HomeRoute[];
export function alarmSetupRouteAllowed(route: HomeRoute): boolean {
  return (ALARM_SETUP_ROUTES as readonly HomeRoute[]).includes(route);
}

/** How long a preview's token holds. */
export const ALARM_SETUP_CONFIRM_SECONDS = 300;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const ids = (max: number) => z.array(AlarmItemId).max(max).refine(unique, 'each once');
const OUTPUTS_MAX = ALARM_SIRENS_MAX + ALARM_ACCESS_MAX + ALARM_SOUNDERS_MAX;

const refused = <W extends z.ZodType>(why: W) =>
  z.strictObject({ status: z.literal('refused'), why, revision: AlarmSetupRevision });

/* `alarm.setup` -------------------------------------------------------------------------------------------------- */

/**
 * What an undo would do now: save again the setup kept from before the last save (`previous`, with the revision and
 * digest it had), or remove the alarm because there was none before (`none`).
 */
export const AlarmUndo = z.discriminatedUnion('to', [
  z.strictObject({ to: z.literal('previous'), revision: AlarmSetupRevision.min(1), digest: AlarmDigest }),
  z.strictObject({ to: z.literal('none') }),
]);
export type AlarmUndo = z.infer<typeof AlarmUndo>;

export const AlarmSetupInput = z.strictObject({});
export type AlarmSetupInput = z.infer<typeof AlarmSetupInput>;

export const AlarmSetupOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('setup'),
      revision: AlarmSetupRevision,
      /** Null before there is one, after a removal, and while the saved one can't be read (`alarm` says `fault`). */
      setup: AlarmSetup.nullable(),
      digest: AlarmDigest.nullable(),
      operation: AlarmRuns,
      savedAt: Timestamp.nullable(),
      undo: AlarmUndo.nullable(),
    })
    .refine(
      (s) => (s.setup === null) === (s.digest === null) && (s.setup === null) === (s.savedAt === null),
      'a setup with its digest and time',
    )
    .refine((s) => s.setup === null || s.revision > 0, 'a saved setup has a revision')
    .refine((s) => s.setup !== null || s.operation === 'off', 'nothing runs without a setup')
    .refine(fitsHomePage),
  refused(z.literal('route')),
]);
export type AlarmSetupOutput = z.infer<typeof AlarmSetupOutput>;

/* `alarm.setup.preview` ------------------------------------------------------------------------------------------ */

export const AlarmSetupPreviewInput = z.discriminatedUnion('from', [
  /** A draft the owner made here, or a saved setup they changed; the setup's own bound keeps it in one message. */
  z.strictObject({ from: z.literal('draft'), revision: AlarmSetupRevision, setup: AlarmSetup }),
  /** Going back to what `alarm.setup`'s `undo` says. */
  z.strictObject({ from: z.literal('undo'), revision: AlarmSetupRevision }),
]);
export type AlarmSetupPreviewInput = z.infer<typeof AlarmSetupPreviewInput>;

/**
 * Where the Home box found a draft wrong for its equipment or people. Its own rules (the schema's too) by `shape`,
 * `too_many`, `duplicate`, `unknown_reference`, `out_of_range`, `mode_unsupported`, `not_bypassable`, `shared_value`,
 * `bad_command` and `bad_person`; its equipment by `no_device`, `no_value` (the device has no such value),
 * `wrong_reading` (the value reads another kind than its role needs), `not_writable` (no driver writes the output),
 * `wrong_target` (the command doesn't fit that kind of device), `other_writer` (a rule or scene writes it too: one
 * physical output has one writer), `ambiguous_writer` (more than one route reaches it), `unknown_channel` (Home can't
 * describe what stands behind it); its people by `not_on_box` and `no_disarm` (nobody may disarm a partition).
 */
export const ALARM_SETUP_ISSUES = [
  'shape',
  'too_many',
  'duplicate',
  'unknown_reference',
  'out_of_range',
  'mode_unsupported',
  'not_bypassable',
  'shared_value',
  'bad_command',
  'bad_person',
  'no_device',
  'no_value',
  'wrong_reading',
  'not_writable',
  'wrong_target',
  'other_writer',
  'ambiguous_writer',
  'unknown_channel',
  'not_on_box',
  'no_disarm',
  /* From 2.59: a door that is no lock or gate of this home; a shared device or duress contact nobody has. */
  'not_a_door',
  'no_way',
  /* Anyone on the home network can write this reading (a broker without a login or encryption): no zone may watch it. */
  'open_network',
] as const;
export const AlarmSetupIssueCode = z.enum(ALARM_SETUP_ISSUES);
export type AlarmSetupIssueCode = z.infer<typeof AlarmSetupIssueCode>;

/** A place in a setup, as the Home box's review names it: `zones[3].input`, `partitions[0].delays.armed_home.exitS`. */
export const AlarmSetupPath = z
  .string()
  .max(96)
  .regex(
    /^(?:|revision|(?:partitions|zones|sirens|access|grants|doors|sounders|shared|duressTo)(?:\[\d{1,2}\])?(?:\.[A-Za-z_]{1,32}(?:\[\d{1,2}\])?){0,3})$/,
  );
export type AlarmSetupPath = z.infer<typeof AlarmSetupPath>;

export const AlarmSetupIssue = z.strictObject({ path: AlarmSetupPath, code: AlarmSetupIssueCode });
export type AlarmSetupIssue = z.infer<typeof AlarmSetupIssue>;

/** Something to know that doesn't stand in the way: a sensor with no reading yet, which the walk test confirms. */
export const AlarmSetupNote = z.strictObject({ path: AlarmSetupPath, code: z.literal('no_reading') });
export type AlarmSetupNote = z.infer<typeof AlarmSetupNote>;

export const AlarmOwnedOutput = z.strictObject({
  kind: z.enum(['siren', 'access', 'sounder']),
  id: AlarmItemId,
  valueId: ValueId,
});
export type AlarmOwnedOutput = z.infer<typeof AlarmOwnedOutput>;

export const AlarmGrantSet = z.strictObject({
  arm: ids(ALARM_PARTITIONS_MAX),
  disarm: ids(ALARM_PARTITIONS_MAX),
  access: ids(ALARM_ACCESS_MAX),
});
export type AlarmGrantSet = z.infer<typeof AlarmGrantSet>;

const KEYS = ['arm', 'disarm', 'access'] as const;
const empty = (g: AlarmGrantSet) => KEYS.every((k) => g[k].length === 0);

/** What one person may do after the change and could not before (`gains`), and the other way round (`loses`). */
export const AlarmGrantChange = z
  .strictObject({ person: PersonId, gains: AlarmGrantSet, loses: AlarmGrantSet })
  .refine((c) => !empty(c.gains) || !empty(c.loses), 'a change')
  .refine((c) => KEYS.every((k) => c.gains[k].every((id) => !c.loses[k].includes(id))), 'gained or lost');
export type AlarmGrantChange = z.infer<typeof AlarmGrantChange>;

export const AlarmSetupPreview = z
  .strictObject({
    status: z.literal('preview'),
    /** The setup's revision now; the save must find it unchanged. */
    revision: AlarmSetupRevision,
    change: z.enum(['save', 'restore', 'remove']),
    /** Whether the Home box can run what it would save: no issue. */
    ready: z.boolean(),
    /** The digest of the setup that would run; null for a removal or when not ready. */
    digest: AlarmDigest.nullable(),
    issues: z.array(AlarmSetupIssue).max(64),
    notes: z.array(AlarmSetupNote).max(64),
    /** Every output the alarm would own afterwards, and those it would give up. */
    owns: z.array(AlarmOwnedOutput).max(OUTPUTS_MAX),
    frees: z.array(ValueId).max(OUTPUTS_MAX),
    /** Per person, every grant that changes. */
    grants: z.array(AlarmGrantChange).max(ALARM_GRANTS_MAX * 2),
    /** What a save clears: every latch (acknowledged or not), every lockout and any transfer evidence on record. */
    clears: z.strictObject({
      latches: z
        .int()
        .min(0)
        .max(ALARM_PARTITIONS_MAX * ALARM_LATCH_KINDS.length),
      lockouts: z
        .int()
        .min(0)
        .max(ALARM_PARTITIONS_MAX + ALARM_ACCESS_MAX),
      evidence: z.boolean(),
    }),
    /** Partitions not disarmed now (nor in fault): a save waits until a person disarms them. */
    armed: ids(ALARM_PARTITIONS_MAX),
    confirm: SetupConfirm.nullable(),
    expires: Timestamp.nullable(),
  })
  .refine((p) => p.ready === (p.issues.length === 0), 'ready when nothing is wrong')
  .refine(
    (p) =>
      p.change === 'remove'
        ? p.digest === null && p.issues.length === 0 && p.notes.length === 0 && p.owns.length === 0
        : (p.digest !== null) === p.ready,
    'a removal runs nothing; a ready setup has its digest',
  )
  .refine(
    (p) =>
      (p.confirm !== null) === (p.expires !== null) &&
      (p.confirm !== null) === (p.ready && p.armed.length === 0),
    'a token only when nothing stands in the way',
  )
  .refine((p) => unique(p.grants.map((g) => g.person)), 'one change per person')
  .refine((p) => unique(p.owns.map((o) => o.valueId)) && unique(p.frees), 'each output once')
  .refine(fitsHomePage);
export type AlarmSetupPreview = z.infer<typeof AlarmSetupPreview>;

/**
 * Why there is no preview: another route than the home network or the box's own Link (`route`), the setup changed since
 * the revision named (`stale`), or nothing to go back to (`nothing_to_undo`).
 */
export const ALARM_PREVIEW_REFUSALS = ['route', 'stale', 'nothing_to_undo'] as const;
export const AlarmSetupPreviewOutput = z.discriminatedUnion('status', [
  AlarmSetupPreview,
  refused(z.enum(ALARM_PREVIEW_REFUSALS)),
]);
export type AlarmSetupPreviewOutput = z.infer<typeof AlarmSetupPreviewOutput>;

/* `alarm.setup.save` --------------------------------------------------------------------------------------------- */

export const AlarmSetupSaveInput = z.strictObject({ revision: AlarmSetupRevision, confirm: SetupConfirm });
export type AlarmSetupSaveInput = z.infer<typeof AlarmSetupSaveInput>;

/**
 * Why nothing was saved: `route`; the setup changed since (`stale`); the token is late (`expired`), used, another
 * owner's or unknown (`unknown_confirm`); the Home box's review now differs from the preview, as when equipment, a
 * writer or a person changed (`changed`); a partition is armed (`disarm_first`); the alarm could not write it
 * (`not_saved`); another Core runs the alarm (`fenced`); too much at once (`busy`). In every case nothing changed, and
 * the owner previews again.
 */
export const ALARM_SAVE_REFUSALS = [
  'route',
  'stale',
  'expired',
  'unknown_confirm',
  'changed',
  'disarm_first',
  'not_saved',
  'fenced',
  'busy',
] as const;
export const AlarmSaveRefusal = z.enum(ALARM_SAVE_REFUSALS);
export type AlarmSaveRefusal = z.infer<typeof AlarmSaveRefusal>;

export const AlarmSetupSaveOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('saved'),
      change: z.enum(['save', 'restore', 'remove']),
      /** The new revision; 0 after a removal. */
      revision: AlarmSetupRevision,
      digest: AlarmDigest.nullable(),
      /** A saved setup always starts off. */
      operation: z.literal('off'),
    })
    .refine((s) => (s.change === 'remove') === (s.digest === null), 'a removal has no digest')
    .refine((s) => (s.change === 'remove') === (s.revision === 0), 'a removal leaves no revision'),
  refused(AlarmSaveRefusal),
]);
export type AlarmSetupSaveOutput = z.infer<typeof AlarmSetupSaveOutput>;

/* `alarm.operation` ---------------------------------------------------------------------------------------------- */

/** Switch the saved setup off or into shadow, naming the revision and digest seen. */
export const AlarmOperationInput = z.strictObject({
  revision: AlarmSetupRevision.min(1),
  digest: AlarmDigest,
  operation: AlarmOperation,
});
export type AlarmOperationInput = z.infer<typeof AlarmOperationInput>;

/**
 * Why it didn't switch: `route`; another setup than the one named (`stale`); no setup at all (`no_setup`); a partition is
 * armed and the alarm would stop watching it (`disarm_first`, switching off only); and `not_saved`, `fenced`, `busy`.
 */
export const ALARM_OPERATION_REFUSALS = [
  'route',
  'stale',
  'no_setup',
  'disarm_first',
  'not_saved',
  'fenced',
  'busy',
] as const;
export const AlarmOperationRefusal = z.enum(ALARM_OPERATION_REFUSALS);
export type AlarmOperationRefusal = z.infer<typeof AlarmOperationRefusal>;

export const AlarmOperationOutput = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('set'),
    revision: AlarmSetupRevision.min(1),
    operation: AlarmOperation,
  }),
  refused(AlarmOperationRefusal),
]);
export type AlarmOperationOutput = z.infer<typeof AlarmOperationOutput>;

/* Helpers -------------------------------------------------------------------------------------------------------- */

/**
 * Every grant that changes from `before` to `after` (either null for no alarm), per person in id order: what they gain
 * and what they lose. A partition, lock or gate that goes away takes its grants with it.
 */
export function alarmGrantChanges(
  before: Pick<AlarmSetup, 'grants'> | null,
  after: Pick<AlarmSetup, 'grants'> | null,
): AlarmGrantChange[] {
  const of = (s: Pick<AlarmSetup, 'grants'> | null) => new Map((s?.grants ?? []).map((g) => [g.person, g]));
  const was = of(before);
  const now = of(after);
  const people = [...new Set([...was.keys(), ...now.keys()])].sort();
  const out: AlarmGrantChange[] = [];
  for (const person of people) {
    const a = was.get(person);
    const b = now.get(person);
    const diff = (from: readonly string[], to: readonly string[]) => to.filter((id) => !from.includes(id));
    const gains = Object.fromEntries(KEYS.map((k) => [k, diff(a?.[k] ?? [], b?.[k] ?? [])])) as AlarmGrantSet;
    const loses = Object.fromEntries(KEYS.map((k) => [k, diff(b?.[k] ?? [], a?.[k] ?? [])])) as AlarmGrantSet;
    if (!empty(gains) || !empty(loses)) out.push({ person, gains, loses });
  }
  return out;
}

const SAVE_WHY: Readonly<Record<string, AlarmSaveRefusal>> = {
  disarm_first: 'disarm_first',
  not_saved: 'not_saved',
  fenced: 'fenced',
  busy: 'busy',
  not_ready: 'changed',
};

/**
 * The refusal the owner hears for the reason the Home box's alarm gave a save. A review that fails now is `changed`;
 * any other reason (none arises from a call the contract took) is `stale`: nothing changed and the owner reads again.
 */
export function alarmSaveRefusal(why: string): AlarmSaveRefusal {
  return Object.hasOwn(SAVE_WHY, why) ? (SAVE_WHY[why] as AlarmSaveRefusal) : 'stale';
}

const OPERATION_WHY: Readonly<Record<string, AlarmOperationRefusal>> = {
  disarm_first: 'disarm_first',
  not_saved: 'not_saved',
  fenced: 'fenced',
  busy: 'busy',
  off: 'no_setup',
};

/** The refusal the owner hears for the reason the alarm gave a switch; anything else is `stale`, as for a save. */
export function alarmOperationRefusal(why: string): AlarmOperationRefusal {
  return Object.hasOwn(OPERATION_WHY, why) ? (OPERATION_WHY[why] as AlarmOperationRefusal) : 'stale';
}
