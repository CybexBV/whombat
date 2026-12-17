/**
 * Home API 2.35: maintenance jobs reviewed by what a resident would notice (`migration.maintenance`,
 * `migration.maintenance.confirm`), for a home moving from Home Assistant.
 *
 * Bring in judges every automation and script that purges history, reloads, restarts, backs up, updates, refreshes a
 * reading or runs code, by its effect rather than its service's name. Every source is counted once
 * (`maintenance + notMaintenance + unjudged = sources`, `obsolete + homeFeature + stays + mixed = maintenance`), and
 * every maintenance job keeps its row:
 *
 * - `obsolete`: the Home box makes it unnecessary (it applies changes when saved, prunes its own history, restarts its
 *   own services, updates itself). It is never dropped, and earns no credit until the owner confirms its effect isn't
 *   needed.
 * - `home_feature`: the Home box gives the effect through a feature of its own (its backups, its read schedule); the
 *   owner confirms the feature does what the job did. A job that leans on the Home box's backups is confirmed only while
 *   they are on (`feature_off`).
 * - `stays`: the Home box can't or mustn't take it over (it runs code, updates device firmware, powers the host, pauses
 *   history); it stays with Home Assistant and needs no confirmation, as there is nothing to confirm.
 * - `mixed`: the original also has other steps, which are translated as usual; its maintenance steps are still listed.
 *
 * Each step says where it is among the original's steps, its service (only the domain for code, `shell_command.*`),
 * its effect and outcome and a fixed reason whose effect and outcome it must match (`MAINTENANCE_REASON_TERMS`). No
 * value, entity, template, address, file or Home Assistant id is copied: an original is the ledger's reference (`lo_…`
 * for an automation, `lp_…` for a script) with the name to show. A walk Bring in had to cut short is never called pure
 * maintenance, and a source past its bounds is counted, not judged (`unjudged`).
 *
 * Owners and admins read it in their own session by any route; only the owner confirms, or withdraws a confirmation,
 * on the home network or the box's own Link, naming the revision seen (`stale` otherwise). Confirming never switches,
 * deletes, translates or runs anything: it records the owner's word. Refusals are answers of the calls. Below 2.35 the
 * calls are unknown.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { Count, Name, Timestamp } from '../common.js';
import type { HomeCallSpec } from './calls.js';
import { HOME_MEDIA_MINOR } from './media-steps.js';
import { LedgerOriginalRef, LedgerPartRef } from './migration-ledger.js';
import type { HomeRole } from './people.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings the maintenance review: the same as media's. */
export const HOME_MAINTENANCE_REVIEW_MINOR = HOME_MEDIA_MINOR;

/** The most originals the review lists (the rest are counted), on one page, and steps listed for one original. */
export const MAINTENANCE_LISTED_MAX = 2_000;
export const MAINTENANCE_PAGE_MAX = 64;
export const MAINTENANCE_STEPS_SHOWN_MAX = 32;

/** What a resident would notice if the job ran, or stopped running. */
export const MAINTENANCE_EFFECTS = [
  'none',
  'history_kept',
  'backup_made',
  'software_updated',
  'device_updated',
  'system_restarted',
  'reading_refreshed',
  'notifications_cleared',
  'unknown',
] as const;
export const MaintenanceEffect = z.enum(MAINTENANCE_EFFECTS);
export type MaintenanceEffect = z.infer<typeof MaintenanceEffect>;
export const MAINTENANCE_OUTCOMES = ['obsolete', 'home_feature', 'stays'] as const;
export const MaintenanceOutcome = z.enum(MAINTENANCE_OUTCOMES);
export type MaintenanceOutcome = z.infer<typeof MaintenanceOutcome>;

/**
 * Why a step has its outcome, with the effect and outcome each reason goes with. The apps say each in words of their
 * own; the Home box sends only the code.
 */
export const MAINTENANCE_REASON_TERMS = {
  /** Reloading configuration: the Home box applies a change when it is saved. */
  applied_on_save: { effect: 'none', outcome: 'obsolete' },
  /** Log levels, log clears, configuration checks: the Home box keeps its own logs. */
  own_logs: { effect: 'none', outcome: 'obsolete' },
  /** Saving state: the Home box saves its state as it changes. */
  saves_state: { effect: 'none', outcome: 'obsolete' },
  /** Restarting Home Assistant or an add-on: the Home box restarts its own services when one stops. */
  self_restarting: { effect: 'system_restarted', outcome: 'obsolete' },
  /** Rebooting or shutting down the host: the Home box never does that from a routine. */
  host_power: { effect: 'system_restarted', outcome: 'stays' },
  /** Making a backup: the Home box makes its own encrypted backups. */
  own_backups: { effect: 'backup_made', outcome: 'home_feature' },
  /** Restoring a backup: the Home box never does that from a routine. */
  never_restores: { effect: 'unknown', outcome: 'stays' },
  /** Purging history: the Home box prunes its own history in tiers, and may keep more. */
  own_history: { effect: 'history_kept', outcome: 'obsolete' },
  /** Purging chosen readings' history: the Home box can't yet, and would keep them longer. */
  chosen_history: { effect: 'history_kept', outcome: 'stays' },
  /** Pausing or resuming history: the Home box can't pause its history. */
  history_pause: { effect: 'history_kept', outcome: 'stays' },
  /** Reading a value sooner: the Home box reads each device on its own schedule. */
  read_schedule: { effect: 'reading_refreshed', outcome: 'home_feature' },
  /** Clearing Home Assistant's notification list: the Home box has none. */
  no_notification_list: { effect: 'notifications_cleared', outcome: 'obsolete' },
  /** Home Assistant's own updates: the Home box updates itself through its signed channel. */
  own_updates: { effect: 'software_updated', outcome: 'obsolete' },
  /** Device firmware or add-on updates: never from a routine; an owner updates a device on its page. */
  device_firmware: { effect: 'device_updated', outcome: 'stays' },
  /** Code or an outside call: the Home box never runs it and can't tell what it changes. */
  runs_code: { effect: 'unknown', outcome: 'stays' },
} as const satisfies Record<string, { effect: MaintenanceEffect; outcome: MaintenanceOutcome }>;
export type MaintenanceReason = keyof typeof MAINTENANCE_REASON_TERMS;
export const MAINTENANCE_REASONS = Object.keys(MAINTENANCE_REASON_TERMS) as [
  MaintenanceReason,
  ...MaintenanceReason[],
];
export const MaintenanceReasonCode = z.enum(MAINTENANCE_REASONS);

/** Where a step is among an original's steps: `actions[1].then[0]`, `sequence[0].choose[1].sequence[2]`. */
export const MAINTENANCE_PATH_RE =
  /^(?:actions?|sequence)(?:\[\d{1,5}\])?(?:\.(?:then|else|default|sequence|repeat|choose|parallel)(?:\[\d{1,5}\])?)*$/;
/** A service as `domain.service`, or only its domain for code and outside calls (`shell_command.*`). */
export const MAINTENANCE_SERVICE_RE = /^[a-z][a-z0-9_]{0,40}\.(?:[a-z0-9_]{1,40}|\*)$/;

const RANK: Readonly<Record<MaintenanceOutcome, number>> = { obsolete: 0, home_feature: 1, stays: 2 };
const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

export const MaintenanceStep = z
  .strictObject({
    path: z.string().max(256).regex(MAINTENANCE_PATH_RE),
    service: z.string().max(64).regex(MAINTENANCE_SERVICE_RE),
    effect: MaintenanceEffect,
    outcome: MaintenanceOutcome,
    reason: MaintenanceReasonCode,
  })
  .refine((s) => {
    const terms = MAINTENANCE_REASON_TERMS[s.reason];
    return terms.effect === s.effect && terms.outcome === s.outcome;
  }, 'the reason’s effect and outcome');
export type MaintenanceStep = z.infer<typeof MaintenanceStep>;

/**
 * One original with maintenance steps. `maintenance` is the strongest outcome of its steps (`stays` over
 * `home_feature` over `obsolete`); `outcome` is it, or `mixed` when it has other steps or its walk was cut short.
 * `needsOwner`: it earns credit only once the owner confirms (`confirmed`).
 */
export const MaintenanceRow = z
  .strictObject({
    source: z.enum(['automation', 'script']),
    ref: z.union([LedgerOriginalRef, LedgerPartRef]),
    name: Name,
    /** As it was in Home Assistant: a disabled job is still accounted for. */
    enabled: z.boolean(),
    outcome: z.enum([...MAINTENANCE_OUTCOMES, 'mixed']),
    maintenance: MaintenanceOutcome,
    effects: z.array(MaintenanceEffect).min(1).max(MAINTENANCE_EFFECTS.length).refine(unique, 'each once'),
    steps: z.array(MaintenanceStep).min(1).max(MAINTENANCE_STEPS_SHOWN_MAX),
    /** Its maintenance steps past those shown. */
    moreSteps: Count,
    needsOwner: z.boolean(),
    confirmed: z.strictObject({ at: Timestamp }).nullable(),
  })
  .refine((r) => (r.source === 'automation') === r.ref.startsWith('lo_'), 'an automation is an original')
  .refine(
    (r) => r.outcome === 'mixed' || r.outcome === r.maintenance,
    'its outcome is its maintenance or mixed',
  )
  .refine((r) => r.steps.every((s) => r.effects.includes(s.effect)), 'each step’s effect listed')
  .refine((r) => r.steps.every((s) => RANK[s.outcome] <= RANK[r.maintenance]), 'the strongest outcome')
  .refine(
    (r) => r.moreSteps > 0 || r.steps.some((s) => s.outcome === r.maintenance),
    'the strongest outcome is a step’s',
  )
  .refine((r) => r.needsOwner === (r.maintenance !== 'stays'), 'the owner confirms what Home takes over')
  .refine((r) => r.confirmed === null || r.needsOwner, 'only what needs the owner is confirmed');
export type MaintenanceRow = z.infer<typeof MaintenanceRow>;

/** The review as it stands: it changes with a new Bring in and with every confirmation. */
export const MaintenanceRevision = z.int().min(1).max(1_000_000_000);

export const MaintenanceTotals = z
  .strictObject({
    sources: Count,
    maintenance: Count,
    obsolete: Count,
    homeFeature: Count,
    stays: Count,
    mixed: Count,
    notMaintenance: Count,
    /** Sources past the walk's bounds: counted, not judged. */
    unjudged: Count,
    /** Originals the owner confirmed. */
    confirmed: Count,
  })
  .refine((t) => t.maintenance + t.notMaintenance + t.unjudged === t.sources, 'every source once')
  .refine((t) => t.obsolete + t.homeFeature + t.stays + t.mixed === t.maintenance, 'every job once')
  .refine((t) => t.confirmed <= t.maintenance - t.stays, 'only what needs the owner is confirmed');
export type MaintenanceTotals = z.infer<typeof MaintenanceTotals>;

export const MaintenanceInput = z.strictObject({ after: Cursor.optional() });
export type MaintenanceInput = z.infer<typeof MaintenanceInput>;

export const MaintenanceOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('review'),
      revision: MaintenanceRevision,
      /** The review's own rules' version: a new one judges again. */
      version: z.int().min(1).max(1_000),
      totals: MaintenanceTotals,
      /** Steps not visited because a bound was reached. */
      skipped: Count,
      rows: z.array(MaintenanceRow).max(MAINTENANCE_PAGE_MAX),
      next: Cursor.nullable(),
    })
    .refine((o) => unique(o.rows.map((r) => r.ref)), 'each original once')
    .refine(fitsHomePage),
  /** Nothing brought in to review yet. */
  z.strictObject({ status: z.literal('none') }),
]);
export type MaintenanceOutput = z.infer<typeof MaintenanceOutput>;

/** The owner confirms that the Home box covers what this job did (`confirm: true`), or withdraws it. */
export const MaintenanceConfirmInput = z.strictObject({
  revision: MaintenanceRevision,
  ref: z.union([LedgerOriginalRef, LedgerPartRef]),
  confirm: z.boolean(),
});
export type MaintenanceConfirmInput = z.infer<typeof MaintenanceConfirmInput>;

/**
 * Why nothing changed: another route (`route`); a review changed since the revision named (`stale`); nothing brought
 * in to review (`none`); no maintenance job with that reference (`unknown_original`); a job that stays with Home
 * Assistant, which has nothing to confirm (`stays`); the Home box's own feature the job leans on is off now
 * (`feature_off`, its backups).
 */
export const MAINTENANCE_CONFIRM_REFUSALS = [
  'route',
  'stale',
  'none',
  'unknown_original',
  'stays',
  'feature_off',
] as const;

export const MaintenanceConfirmOutput = z.discriminatedUnion('status', [
  z
    .strictObject({ status: z.literal('done'), revision: MaintenanceRevision, row: MaintenanceRow })
    .refine((o) => o.row.needsOwner, 'only what needs the owner'),
  z
    .strictObject({
      status: z.literal('refused'),
      why: z.enum(MAINTENANCE_CONFIRM_REFUSALS),
      revision: MaintenanceRevision.nullable(),
    })
    .refine(
      (o) => (o.revision === null) === (o.why === 'route' || o.why === 'none'),
      'the revision now, when there is one',
    ),
]);
export type MaintenanceConfirmOutput = z.infer<typeof MaintenanceConfirmOutput>;

/* Routes and calls ------------------------------------------------------------------------------------------------ */

export const MAINTENANCE_CALL_NAMES = ['migration.maintenance', 'migration.maintenance.confirm'] as const;
export type MaintenanceCallName = (typeof MAINTENANCE_CALL_NAMES)[number];

/** Reading by any route of the person; confirming only on the home network or the box's own Link. */
export const MAINTENANCE_CALL_ROUTES = {
  'migration.maintenance': ['home_network', 'own_link', 'whombat'],
  'migration.maintenance.confirm': ['home_network', 'own_link'],
} as const satisfies Record<MaintenanceCallName, readonly HomeRoute[]>;

export function maintenanceRouteAllowed(call: MaintenanceCallName, route: HomeRoute): boolean {
  return (MAINTENANCE_CALL_ROUTES[call] as readonly HomeRoute[]).includes(route);
}

/** What an app offers: below 2.35 nothing; else the review for owners and admins, and confirming for the owner, locally. */
export function maintenanceView(
  minor: number,
  asker: { readonly role: HomeRole; readonly route: HomeRoute },
): { readonly read: boolean; readonly confirm: boolean } {
  if (!Number.isSafeInteger(minor) || minor < HOME_MAINTENANCE_REVIEW_MINOR)
    return { read: false, confirm: false };
  const read = asker.role === 'owner' || asker.role === 'admin';
  return {
    read,
    confirm: asker.role === 'owner' && maintenanceRouteAllowed('migration.maintenance.confirm', asker.route),
  };
}

const spec = <I extends z.ZodType, O extends z.ZodType>(
  input: I,
  output: O,
  need: HomeRole,
  changes: HomeCallSpec['changes'],
) => ({
  input,
  output,
  answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
  need: need as HomeCallSpec['need'],
  whombatOwner: false,
  screens: false,
  agents: false,
  changes,
  since: HOME_MAINTENANCE_REVIEW_MINOR,
});

/** The two calls, for `HOME_CALLS`: read by owners and admins, confirmed by the owner. */
export const MAINTENANCE_REVIEW_CALL_SPECS = {
  'migration.maintenance': spec(MaintenanceInput, MaintenanceOutput, 'admin', 'nothing'),
  'migration.maintenance.confirm': spec(
    MaintenanceConfirmInput,
    MaintenanceConfirmOutput,
    'owner',
    'home_records',
  ),
} as const satisfies Record<MaintenanceCallName, HomeCallSpec>;
