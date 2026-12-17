/**
 * The maintenance jobs Bring in found, in the apps (Home API 2.35, `migration.maintenance`,
 * `migration.maintenance.confirm`, `docs/contracts/home-online-services.md`): who reads the review and who confirms
 * where, the totals with every source counted once, and each job by what a resident would notice. Pure and shared by
 * the web and the phone; `maintenanceReviewReact.ts` reads and sends.
 *
 * Owners and admins read it by any route; only the owner confirms, or withdraws a confirmation, on the home network or
 * the box's own Link. A job is never dropped from view: one Home makes unnecessary stays listed and counted, and earns
 * nothing until the owner confirms. Confirming records the owner's word and nothing else.
 */
import {
  HOME_MAINTENANCE_REVIEW_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  type MAINTENANCE_CONFIRM_REFUSALS,
  MAINTENANCE_EFFECTS,
  MaintenanceConfirmInput,
  type MaintenanceEffect,
  type MaintenanceOutcome,
  type MaintenanceOutput,
  type MaintenanceRow,
  maintenanceView,
} from '@whombat/home-api/v2';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_MAINTENANCE_REVIEW_WORDS } from '../i18n/messages/homeMaintenanceReview';
import { homeAppErrorText } from './api';
import { homeOnlineWhen } from './onlineAccounts';
import { fillWords } from './words';

export type { MaintenanceOutput, MaintenanceRow, MaintenanceTotals } from '@whombat/home-api/v2';
export { HOME_MAINTENANCE_REVIEW_MINOR } from '@whombat/home-api/v2';

/** Why the owner's confirmation was refused: nothing was recorded. */
export type HomeMaintenanceRefusal = (typeof MAINTENANCE_CONFIRM_REFUSALS)[number];
type Review = Extract<MaintenanceOutput, { status: 'review' }>;

export function homeMaintenanceReviewWords(locale?: string | null) {
  return clientTree(locale, HOME_MAINTENANCE_REVIEW_WORDS);
}
export type HomeMaintenanceReviewWords = ReturnType<typeof homeMaintenanceReviewWords>;

const words = (o: HomeViewOptions) => homeMaintenanceReviewWords(o.locale);
const fill = (text: string, vars: Record<string, string | number>) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));

/* Who reads it, and who confirms where --------------------------------------------------------------------------- */

/** Whether a Home box reviews maintenance jobs: Home API 2.35 or later. */
export function homeMaintenanceReviewSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_MAINTENANCE_REVIEW_MINOR;
}

export interface HomeMaintenanceAsker {
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
}

export type HomeMaintenanceAccess =
  /** Below 2.35: no review anywhere. */
  | { view: 'older' }
  /** A member, or a role not known yet: no review. */
  | { view: 'hidden' }
  | {
      view: 'shown';
      /** The owner may confirm now: connected on the home network or the box's own Link. */
      confirm: boolean;
      /** Why confirming isn't offered now; null when it is. */
      why: 'admin' | 'route' | 'offline' | null;
      owner: boolean;
      connected: boolean;
    };

/**
 * What a page offers of the review now, as the contract's `maintenanceView` decides: a role the app doesn't know yet
 * counts as a member, and a session that isn't open as a Whombat's route, so nothing is offered that Home would refuse.
 */
export function homeMaintenanceReviewAccess(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  asker: HomeMaintenanceAsker,
): HomeMaintenanceAccess {
  if (!api || !homeMaintenanceReviewSpoken(api)) return { view: 'older' };
  const role: HomeRole = asker.role ?? 'member';
  const route: HomeRoute = asker.connected && asker.route ? asker.route : 'whombat';
  const seen = maintenanceView(api.minor, { role, route });
  if (!seen.read) return { view: 'hidden' };
  const owner = role === 'owner';
  return {
    view: 'shown',
    confirm: seen.confirm,
    why: seen.confirm ? null : !owner ? 'admin' : !asker.connected ? 'offline' : 'route',
    owner,
    connected: asker.connected,
  };
}

/** Why confirming isn't offered, in words; null when it is. */
export function homeMaintenanceAccessText(
  access: HomeMaintenanceAccess,
  o: HomeViewOptions = {},
): string | null {
  if (access.view !== 'shown' || access.why === null) return null;
  return words(o).access[access.why];
}

/* The totals ----------------------------------------------------------------------------------------------------- */

export interface HomeMaintenanceTotalsView {
  /** `41 automations and scripts brought in`. */
  headline: string;
  /** Every source once: maintenance, not maintenance, and those too large to judge. */
  sources: string[];
  /** Every maintenance job once, by outcome. */
  outcomes: { key: 'obsolete' | 'homeFeature' | 'stays' | 'mixed'; text: string; count: number }[];
  confirmed: string;
  /** Steps a bound left unvisited; null when none. */
  skipped: string | null;
  version: string;
}

/** The review's totals in words: every count the Home box gave, none left out. */
export function homeMaintenanceTotalsView(
  review: Review,
  o: HomeViewOptions = {},
): HomeMaintenanceTotalsView {
  const w = words(o).totals;
  const t = review.totals;
  const n = (f: (count: number, vars?: Record<string, string | number>) => string, count: number) =>
    f(count, { count });
  return {
    headline: n(w.sources, t.sources),
    sources: [
      n(w.maintenance, t.maintenance),
      n(w.notMaintenance, t.notMaintenance),
      ...(t.unjudged > 0 ? [n(w.unjudged, t.unjudged)] : []),
    ],
    outcomes: (
      [
        ['obsolete', t.obsolete, w.obsolete],
        ['homeFeature', t.homeFeature, w.homeFeature],
        ['stays', t.stays, w.stays],
        ['mixed', t.mixed, w.mixed],
      ] as const
    ).map(([key, count, f]) => ({ key, count, text: n(f, count) })),
    confirmed: n(w.confirmed, t.confirmed),
    skipped: review.skipped > 0 ? n(w.skipped, review.skipped) : null,
    version: fill(w.version, { version: review.version }),
  };
}

/* A job ---------------------------------------------------------------------------------------------------------- */

export interface HomeMaintenanceStepView {
  key: string;
  /** Where it is among the original's steps, as Home Assistant wrote it: `actions[1].then[0]`. */
  path: string;
  /** `recorder.purge`, or only the domain for code: `shell_command.*`. */
  service: string;
  outcome: string;
  reason: string;
}

export interface HomeMaintenanceRowView {
  ref: string;
  name: string;
  source: string;
  /** Off in Home Assistant: still accounted for. */
  disabled: string | null;
  outcome: MaintenanceRow['outcome'];
  outcomeText: string;
  outcomeLine: string;
  /** `warn` while it waits for the owner; `ok` once confirmed; `plain` when there is nothing to confirm. */
  tone: 'ok' | 'warn' | 'plain';
  effects: string;
  steps: HomeMaintenanceStepView[];
  more: string | null;
  needsOwner: boolean;
  confirmed: boolean;
  /** Confirmed when, waiting for whom, or nothing to confirm. */
  state: string;
  /** What the owner confirms, in words; null when there is nothing to confirm. */
  ask: string | null;
}

function effectsText(effects: readonly MaintenanceEffect[], o: HomeViewOptions): string {
  const w = words(o).effects;
  const hasEffect = effects.some((e) => e !== 'none');
  return MAINTENANCE_EFFECTS.filter((e) => effects.includes(e) && (e !== 'none' || !hasEffect))
    .map((e) => w[e])
    .join(', ');
}

/** One job in words, for `access`, at `now`. */
export function homeMaintenanceRowView(
  row: MaintenanceRow,
  access: HomeMaintenanceAccess,
  now: number,
  o: HomeViewOptions = {},
): HomeMaintenanceRowView {
  const w = words(o);
  const owner = access.view === 'shown' && access.owner;
  const confirmed = row.confirmed !== null;
  const asks = row.maintenance as Exclude<MaintenanceOutcome, 'stays'>;
  return {
    ref: row.ref,
    name: row.name,
    source: w.source[row.source],
    disabled: row.enabled ? null : w.disabled,
    outcome: row.outcome,
    outcomeText: w.outcome[row.outcome],
    outcomeLine: w.outcomeLine[row.outcome],
    tone: !row.needsOwner ? 'plain' : confirmed ? 'ok' : 'warn',
    effects: fill(w.effectsLine, { effects: effectsText(row.effects, o) }),
    steps: row.steps.map((s, i) => ({
      key: `${i}:${s.path}`,
      path: s.path,
      service: s.service,
      outcome: w.stepOutcome[s.outcome],
      reason: w.reasons[s.reason],
    })),
    more: row.moreSteps > 0 ? w.moreSteps(row.moreSteps, { count: row.moreSteps }) : null,
    needsOwner: row.needsOwner,
    confirmed,
    state: !row.needsOwner
      ? w.nothingToConfirm
      : row.confirmed
        ? fill(w.confirmedAt, { when: homeOnlineWhen(row.confirmed.at, now, o) })
        : owner
          ? w.waiting
          : w.waitingOwner,
    ask: row.needsOwner ? w.ask[asks] : null,
  };
}

/* The owner's confirmation --------------------------------------------------------------------------------------- */

/** A confirmation (or its withdrawal) as sent, at the revision the owner saw, checked against the contract. */
export function homeMaintenanceConfirmInput(revision: number, ref: string, confirm: boolean) {
  return MaintenanceConfirmInput.parse({ revision, ref, confirm });
}

export function homeMaintenanceDoneText(name: string, confirm: boolean, o: HomeViewOptions = {}): string {
  const w = words(o).done;
  return fill(confirm ? w.confirmed : w.withdrawn, { name });
}

export function homeMaintenanceRefusalText(why: HomeMaintenanceRefusal, o: HomeViewOptions = {}): string {
  return words(o).refused[why];
}

/** A failed read or change in words; a Home box that doesn't know the calls says it doesn't review jobs yet. */
export function homeMaintenanceErrorText(error: unknown, o: HomeViewOptions = {}): string {
  if (error instanceof HomeBoxV2Error && error.error.code === 'unknown_call') return words(o).access.older;
  return homeAppErrorText(error, o);
}
