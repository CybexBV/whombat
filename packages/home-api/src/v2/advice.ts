/** Private, on-box suggestions and the result of the last isolated recovery check. */
import { z } from 'zod';
import { Count, Lang, RuleId, Timestamp, Version } from '../common.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { RuleDraftInput } from './rules.js';
import { fitsHomePage } from './targets.js';

export const HOME_ADVICE_MINOR = 64;
const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const line = z.string().max(320).regex(/\S/);
const at = Timestamp.max(35);

// An idea can prefill the ordinary editor. It has no authority to edit an existing rule or take over equipment.
const newRoutine = RuleDraftInput.refine(
  ({ rule, takesOver, body }) =>
    !rule &&
    !takesOver.length &&
    body.kind === 'steps' &&
    body.when.length === 1 &&
    body.when[0]?.on === 'time' &&
    !body.until &&
    !body.onlyIf.length &&
    body.do.length === 1 &&
    body.do[0]?.do === 'set',
);
export const HomeSuggestion = z
  .strictObject({
    id: key,
    kind: z.enum(['habit', 'override', 'conflict']),
    title: line,
    explanation: line,
    change: line,
    days: Count.min(1),
    occurrences: Count.min(1),
    replay: z
      .strictObject({
        days: Count.min(1).max(7),
        starts: Count,
        conflicts: Count,
        unknown: Count,
        incomplete: z.boolean(),
      })
      .optional(),
    draft: newRoutine.optional(),
    rule: RuleId.optional(),
  })
  .refine((item) => !item.draft || (item.kind === 'habit' && !item.rule && !!item.replay));
export type HomeSuggestion = z.infer<typeof HomeSuggestion>;

export const HomeSuggestions = z
  .strictObject({
    enabled: z.boolean(),
    since: at.nullable(),
    revision: key,
    items: z.array(HomeSuggestion).max(12),
    truncated: z.boolean(),
  })
  .refine((r) => (r.enabled ? !!r.since : !r.since && !r.items.length && !r.truncated))
  .refine(fitsHomePage);
export type HomeSuggestions = z.infer<typeof HomeSuggestions>;

const choice = { language: Lang, revision: key };
export const HomeSuggestionChoice = z.discriminatedUnion('op', [
  z.strictObject({ ...choice, op: z.enum(['enable', 'disable']) }),
  z.strictObject({ ...choice, op: z.literal('dismiss'), id: key }),
]);
export type HomeSuggestionChoice = z.infer<typeof HomeSuggestionChoice>;

// A failed or interrupted attempt must not erase the date of an earlier successful rehearsal.
export const HomeBackupVerification = z
  .strictObject({
    state: z.enum(['never', 'running', 'verified', 'failed', 'unavailable']),
    attemptedAt: at.optional(),
    verifiedAt: at.optional(),
    backupAt: at.optional(),
    verifiedBackupAt: at.optional(),
    reason: z.enum(['fetch', 'open', 'restore', 'check', 'resources', 'unavailable']).optional(),
  })
  .refine(
    (v) =>
      !!v.verifiedAt === !!v.verifiedBackupAt &&
      (v.state !== 'verified' ||
        (!!v.verifiedAt && !!v.backupAt && v.backupAt === v.verifiedBackupAt && !v.reason)),
  );
export type HomeBackupVerification = z.infer<typeof HomeBackupVerification>;

// Only counts leave the box. Comparing two copies of a week never establishes physical delivery.
export const HOME_REHEARSAL_MINOR = 65;
const candidate = { version: Version, checkedAt: at };
const rules = Count.max(1024);
const actions = Count.max(20_000);
export const HomeUpdateRehearsal = z
  .discriminatedUnion('state', [
    z.strictObject({ state: z.literal('never') }),
    z.strictObject({ state: z.literal('unavailable'), ...candidate }),
    z.strictObject({
      state: z.literal('compared'),
      ...candidate,
      complete: z.boolean(),
      rules,
      checked: rules,
      changed: rules,
      removed: actions,
      added: actions,
      heatingRemoved: actions,
    }),
  ])
  .refine(
    (r) =>
      r.state !== 'compared' ||
      (r.checked <= r.rules &&
        r.changed <= r.rules &&
        r.heatingRemoved <= r.removed &&
        (!r.complete || r.checked === r.rules) &&
        (r.changed > 0 || (!r.added && !r.removed)) &&
        (r.checked > 0 || (!r.added && !r.removed))),
  );
export type HomeUpdateRehearsal = z.infer<typeof HomeUpdateRehearsal>;

const owner = { need: 'owner', since: HOME_ADVICE_MINOR } as const;
export const ADVICE_CALL_SPECS = {
  'rules.suggestions': { ...read(z.strictObject({ language: Lang }), HomeSuggestions), ...owner },
  'rules.suggestions.set': {
    ...read(HomeSuggestionChoice, HomeSuggestions),
    ...owner,
    changes: 'home_records',
  },
  'updates.rehearsal': {
    ...read(z.strictObject({}), HomeUpdateRehearsal),
    need: 'owner',
    since: HOME_REHEARSAL_MINOR,
  },
  'backup.verification': { ...read(z.strictObject({}), HomeBackupVerification), ...owner },
} as const satisfies Record<string, HomeCallSpec>;
