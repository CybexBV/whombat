/**
 * The controls each person is offered on a Home box's climate, water and charging (Home API 2.33) and the input each
 * sends, the refusals in words, the owner's dry run, the owner's grants of one item's controls to a member, and a
 * charger's payment requests, which Home never pays. Pure and shared by the web and the phone, beside `workflows.ts`.
 * Everything here rehearses: nothing is ever live, and a payment request is a record, never a payment.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type ChargerRow,
  type ClimateEquipmentRow,
  type HomeRole,
  type PaymentRequestRow,
  RequestId,
  type WaterFaultRow,
  type WaterScope,
  WORKFLOW_GRANT_MAX_DAYS,
  WORKFLOW_GRANT_OPS,
  type WorkflowControlRefusal,
  type WorkflowGrantOp,
  type WorkflowGrantRow,
  type WorkflowHoldRow,
  type WorkflowItemRef,
  type WorkflowKind,
  type WorkflowPaymentRefusal,
  type WorkflowPreview,
  type WorkflowSetupRefusal,
  type WorkflowsControlInput,
  WorkflowsControlInput as WorkflowsControlInputSchema,
  type WorkflowsGrantsInput,
  WorkflowsGrantsInput as WorkflowsGrantsInputSchema,
  type WorkflowsOutput,
  type WorkflowsSummary,
  workflowGrantOpens,
} from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { homeRoleView } from './people';
import { fillWords } from './words';
import {
  HOME_WORKFLOW_GRANT_ITEM,
  type HomeWorkflowHeld,
  type HomeWorkflowNames,
  type HomeWorkflowRowView,
  type HomeWorkflowsAccess,
  type HomeWorkflowTone,
  homeWorkflowCommandText,
  homeWorkflowDay,
  homeWorkflowDuration,
  homeWorkflowHeldOpens,
  homeWorkflowIssueWhere,
  homeWorkflowItemKey,
  homeWorkflowItemLabel,
  homeWorkflowList,
  homeWorkflowLiveText,
  homeWorkflowMay,
  homeWorkflowMoney,
  homeWorkflowPersonLabel,
  homeWorkflowReasonText,
  homeWorkflowScopeRef,
  homeWorkflowsWords,
  type WorkflowGrantRefusal,
} from './workflows';
import type { HomeWorkflowSetupItem } from './workflowsSetup';

/** A figure in the reader's way of writing numbers. */
const num = (value: number, decimals: number, o: HomeViewOptions) =>
  formatHomeNumber(value, decimals, o.locale);

/* Controls --------------------------------------------------------------------------------------------------- */

/** The lengths a person chooses from: climate's override, water's run and hold, a charger's pause or charge now. */
export const HOME_WORKFLOW_OVERRIDE_MINUTES = [60, 180, 480, 1_440] as const;
export const HOME_WORKFLOW_RUN_SECONDS = [300, 600, 900, 1_800] as const;
export const HOME_WORKFLOW_HOLD_MINUTES = [60, 360, 1_440, 10_080] as const;
export const HOME_WORKFLOW_CHARGE_MINUTES = [30, 60, 120, 240, 480, 1_440] as const;

/** What a control button does: the contract's action, the item, and for some which operation. */
export type HomeWorkflowControlOffer =
  | { action: 'climate.override'; equipment: string; end: boolean }
  | { action: 'climate.switch_off' }
  | { action: 'water.run'; zone: string }
  | { action: 'water.hold'; scope: WaterScope }
  | { action: 'water.release'; scope: WaterScope }
  | { action: 'water.stop_all' }
  | { action: 'water.clear_fault'; fault: string }
  | { action: 'water.switch_off' }
  | { action: 'charging.override'; charger: string; op: 'pause' | 'charge_now' | 'end' }
  | { action: 'charging.resume'; charger: string }
  | { action: 'charging.switch_off' };

/** A control the person is offered, with its words, how they may use it and the lengths to choose from. */
export interface HomeWorkflowControlView {
  key: string;
  offer: HomeWorkflowControlOffer;
  label: string;
  /** What a screen reader hears: the action and the item it acts on. */
  spoken: string;
  /** The sheet's line: what it does, always to the rehearsal only. */
  confirm: string;
  /** `grant`: a member's, opened only by a grant Home checks. */
  by: 'role' | 'grant';
  /** Lengths to choose from (seconds for a run, minutes otherwise), empty when it takes none. */
  lengths: readonly { value: number; label: string }[];
  /** A safe stop that takes no review: stopping all watering. */
  stop: boolean;
}

/**
 * What a member's grant must open for an offer, as the contract's `workflowGrantNeeded` says for the control it sends:
 * one item and any of these operations. Ending a charger's pause or charge now takes either; a hold of a supply or the
 * whole system, handing a charger back and every other control take a role. Null when no grant opens it.
 */
export function homeWorkflowOfferWant(
  offer: HomeWorkflowControlOffer,
): { item: WorkflowItemRef; ops: readonly WorkflowGrantOp[] } | null {
  switch (offer.action) {
    case 'climate.override':
      return { item: { item: 'equipment', id: offer.equipment }, ops: ['override'] };
    case 'water.run':
      return { item: { item: 'zone', id: offer.zone }, ops: ['run'] };
    case 'water.hold':
      return offer.scope.kind === 'zone'
        ? { item: { item: 'zone', id: offer.scope.id }, ops: ['hold'] }
        : null;
    case 'charging.override':
      return {
        item: { item: 'charger', id: offer.charger },
        ops: offer.op === 'end' ? ['pause', 'charge_now'] : [offer.op],
      };
    default:
      return null;
  }
}

function offerKey(offer: HomeWorkflowControlOffer): string {
  return JSON.stringify(offer);
}

/**
 * One control as the person may use it now, or null: their role opens it by this route, or (a member, locally) their
 * own grant on that item opens that operation now, as the summary listed it (`held`); without that list a member is
 * offered no item's controls. Running controls only while the rehearsal runs, stopping all watering whenever water is
 * set up.
 */
export function homeWorkflowControlView(
  offer: HomeWorkflowControlOffer,
  access: HomeWorkflowsAccess,
  state: WorkflowsSummary['setup'] | null,
  names: HomeWorkflowNames,
  o: HomeViewOptions,
  held: HomeWorkflowHeld | null = null,
): HomeWorkflowControlView | null {
  if (access.view !== 'shown' || state === null || state === 'none') return null;
  const want = homeWorkflowOfferWant(offer);
  const by = homeWorkflowMay(access, offer.action, want !== null);
  if (!by) return null;
  if (by === 'grant' && (!want || !homeWorkflowHeldOpens(held, access.kind, want))) return null;
  const running = state === 'on';
  const stopping = offer.action.endsWith('switch_off') || offer.action === 'water.stop_all';
  if (!running && !stopping && offer.action !== 'water.clear_fault' && offer.action !== 'water.release')
    return null;
  if (offer.action.endsWith('switch_off') && state !== 'on' && state !== 'invalid') return null;
  const w = homeWorkflowsWords(o.locale);
  const a = w.control.action;
  const k = access.kind;
  const label = (() => {
    switch (offer.action) {
      case 'climate.override':
        return offer.end ? a.endOverride : a.override;
      case 'climate.switch_off':
        return a.climateOff;
      case 'water.run':
        return a.run;
      case 'water.hold':
        return a.hold;
      case 'water.release':
        return a.release;
      case 'water.stop_all':
        return a.stopAll;
      case 'water.clear_fault':
        return a.clearFault;
      case 'water.switch_off':
        return a.waterOff;
      case 'charging.override':
        return offer.op === 'pause' ? a.pause : offer.op === 'charge_now' ? a.chargeNow : a.endCharge;
      case 'charging.resume':
        return a.resume;
      case 'charging.switch_off':
        return a.chargingOff;
    }
  })();
  const ref: WorkflowItemRef | null =
    offer.action === 'climate.override'
      ? { item: 'equipment', id: offer.equipment }
      : offer.action === 'water.run'
        ? { item: 'zone', id: offer.zone }
        : offer.action === 'water.hold' || offer.action === 'water.release'
          ? homeWorkflowScopeRef(offer.scope)
          : offer.action === 'charging.override' || offer.action === 'charging.resume'
            ? { item: 'charger', id: offer.charger }
            : null;
  const spoken = ref
    ? fillWords(w.control.of, { action: label, item: homeWorkflowItemLabel(ref, k, names, o) })
    : label;
  const c = w.control.confirm;
  const confirm =
    offer.action === 'climate.switch_off'
      ? c.climateOff
      : offer.action === 'water.switch_off'
        ? c.waterOff
        : offer.action === 'charging.switch_off'
          ? c.chargingOff
          : offer.action === 'water.stop_all'
            ? c.stopAll
            : offer.action === 'water.clear_fault'
              ? c.clearFault
              : offer.action === 'charging.resume'
                ? c.resume
                : offer.action === 'water.release'
                  ? c.release
                  : (offer.action === 'climate.override' && offer.end) ||
                      (offer.action === 'charging.override' && offer.op === 'end')
                    ? c.endOverride
                    : c.plain;
  const minutes = (all: readonly number[]) =>
    all.map((m) => ({ value: m, label: homeWorkflowDuration(m * 60, o) }));
  const lengths =
    offer.action === 'climate.override' && !offer.end
      ? minutes(HOME_WORKFLOW_OVERRIDE_MINUTES)
      : offer.action === 'water.run'
        ? HOME_WORKFLOW_RUN_SECONDS.map((s) => ({ value: s, label: homeWorkflowDuration(s, o) }))
        : offer.action === 'water.hold'
          ? minutes(HOME_WORKFLOW_HOLD_MINUTES)
          : offer.action === 'charging.override' && offer.op !== 'end'
            ? minutes(HOME_WORKFLOW_CHARGE_MINUTES)
            : [];
  return {
    key: offerKey(offer),
    offer,
    label,
    spoken,
    confirm,
    by,
    lengths,
    stop: offer.action === 'water.stop_all',
  };
}

/** The controls of one row of a part, in the order a row shows them; a member's only as `held` opens them. */
export function homeWorkflowRowControls(
  row: HomeWorkflowRowView,
  part: WorkflowsOutput['part'],
  source: unknown,
  access: HomeWorkflowsAccess,
  state: WorkflowsSummary['setup'] | null,
  names: HomeWorkflowNames,
  o: HomeViewOptions,
  held: HomeWorkflowHeld | null = null,
): HomeWorkflowControlView[] {
  const offers: HomeWorkflowControlOffer[] = [];
  if (part === 'equipment') {
    const r = source as ClimateEquipmentRow;
    offers.push({ action: 'climate.override', equipment: r.equipment, end: false });
    if (r.override?.by === 'person')
      offers.push({ action: 'climate.override', equipment: r.equipment, end: true });
  } else if (part === 'chargers') {
    const r = source as ChargerRow;
    if (r.phase === 'yielded') offers.push({ action: 'charging.resume', charger: r.charger });
    else {
      offers.push({ action: 'charging.override', charger: r.charger, op: 'pause' });
      offers.push({ action: 'charging.override', charger: r.charger, op: 'charge_now' });
      if (r.override) offers.push({ action: 'charging.override', charger: r.charger, op: 'end' });
    }
  } else if (part === 'faults') {
    const r = source as WaterFaultRow;
    if (r.latched) offers.push({ action: 'water.clear_fault', fault: r.fault });
  } else if (part === 'holds' && access.view === 'shown' && access.kind === 'water') {
    const r = source as WorkflowHoldRow;
    if (r.hold === 'owner_hold') {
      const scope: WaterScope | null =
        r.item.item === 'system'
          ? { kind: 'system' }
          : (r.item.item === 'zone' || r.item.item === 'supply') && r.item.id
            ? { kind: r.item.item, id: r.item.id }
            : null;
      if (scope) offers.push({ action: 'water.release', scope });
    }
  }
  void row;
  return offers
    .map((offer) => homeWorkflowControlView(offer, access, state, names, o, held))
    .filter((v): v is HomeWorkflowControlView => v !== null);
}

/**
 * What the asker holds of one item, in words (“Yours until 16 January: Water now and Hold”), or null when their own
 * grant opens nothing there now.
 */
export function homeWorkflowHeldLine(
  held: HomeWorkflowHeld | null | undefined,
  ref: WorkflowItemRef | null,
  o: HomeViewOptions,
): string | null {
  if (!held || !ref || ref.item !== HOME_WORKFLOW_GRANT_ITEM[held.kind]) return null;
  const item = held.items.find((i) => i.ref.id === ref.id);
  if (!item?.until || !item.ops.length) return null;
  return fillWords(homeWorkflowsWords(o.locale).control.yours, {
    date: homeWorkflowDay(item.until, held.now, o),
    ops: homeWorkflowOpsText(item.ops, o),
  });
}

/** What a water zone does now, from the runs and queue read: watering, waiting, or neither once both were read. */
function zoneStates(pages: readonly WorkflowsOutput[]): ((zone: string) => string) | null {
  const runs = pages.filter((p) => p.part === 'runs');
  const queue = pages.filter((p) => p.part === 'queue');
  if (!runs.length || !queue.length) return null;
  const watering = new Set(runs.flatMap((p) => (p.part === 'runs' ? p.runs.map((r) => r.zone) : [])));
  const waiting = new Set(queue.flatMap((p) => (p.part === 'queue' ? p.queue.map((r) => r.zone) : [])));
  return (zone) => (watering.has(zone) ? 'running' : waiting.has(zone) ? 'queued' : 'idle');
}

/** One water zone as the controls list it: its name, what it does and what the person holds of it, its controls. */
export interface HomeWorkflowZoneControls {
  ref: WorkflowItemRef;
  label: string;
  /** What it does now and what the person holds of it, when known; empty otherwise. */
  detail: string;
  controls: HomeWorkflowControlView[];
}

/**
 * The family's own controls, not of one row: switching it off, stopping all watering, holding the whole system or a
 * supply, and water's per-zone run and hold. The zones are every configured one, idle or not, with its saved name, as
 * the summary lists them (`held`); a Home box that doesn't list them leaves the zones the app knows from rows that
 * name one, and only those it has controls for. A member's are only what their own grant opens now.
 */
export function homeWorkflowFamilyControls(
  access: HomeWorkflowsAccess,
  state: WorkflowsSummary['setup'] | null,
  items: ReadonlyMap<string, WorkflowItemRef>,
  names: HomeWorkflowNames,
  o: HomeViewOptions,
  more: { held?: HomeWorkflowHeld | null; pages?: readonly WorkflowsOutput[] } = {},
): {
  family: HomeWorkflowControlView[];
  zones: HomeWorkflowZoneControls[];
} {
  if (access.view !== 'shown') return { family: [], zones: [] };
  const held = more.held && more.held.kind === access.kind ? more.held : null;
  const view = (offer: HomeWorkflowControlOffer) =>
    homeWorkflowControlView(offer, access, state, names, o, held);
  const keep = (all: (HomeWorkflowControlView | null)[]) =>
    all.filter((v): v is HomeWorkflowControlView => v !== null);
  // Holds of the whole system and of each supply sit side by side: each shows what it holds, not only “Hold”.
  const named = (v: HomeWorkflowControlView | null) => (v ? { ...v, label: v.spoken } : null);
  const kind = access.kind;
  const family = keep(
    kind === 'water'
      ? [
          view({ action: 'water.stop_all' }),
          named(view({ action: 'water.hold', scope: { kind: 'system' } })),
          ...[...items.values()]
            .filter((r) => r.item === 'supply' && r.id)
            .map((r) => named(view({ action: 'water.hold', scope: { kind: 'supply', id: r.id as string } }))),
          view({ action: 'water.switch_off' }),
        ]
      : kind === 'climate'
        ? [view({ action: 'climate.switch_off' })]
        : [view({ action: 'charging.switch_off' })],
  );
  const collator = new Intl.Collator(formatLocaleOf(o.locale));
  const zoneRefs =
    kind !== 'water'
      ? []
      : held
        ? held.items.map((i) => i.ref)
        : [...items.values()].filter((r) => r.item === 'zone' && r.id);
  const doing = held && state === 'on' ? zoneStates(more.pages ?? []) : null;
  const words = homeWorkflowsWords(o.locale).control;
  const zones = zoneRefs
    .map((ref) => {
      const id = ref.id as string;
      const detail = [doing ? words.zoneState[doing(id) as 'running' | 'queued' | 'idle'] : null];
      detail.push(homeWorkflowHeldLine(held, ref, o));
      return {
        ref,
        label: homeWorkflowItemLabel(ref, 'water', names, o),
        detail: detail.filter(Boolean).join(' · '),
        controls: keep([
          view({ action: 'water.run', zone: id }),
          view({ action: 'water.hold', scope: { kind: 'zone', id } }),
        ]),
      };
    })
    // Without the configured list, a zone shows only for its controls; with it, every zone shows, idle or not.
    .filter((z) => held !== null || z.controls.length > 0)
    .sort((a, b) => collator.compare(a.label, b.label));
  return { family, zones };
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A new request id for one control, setup save or start: random, never derived from what it does. */
export function homeWorkflowRequest(): string {
  const bytes = new Uint8Array(22);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return RequestId.parse(`wf${[...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('')}`);
}

/**
 * The control to send for an offer, at the revision the person saw, with a length where it takes one; null when it
 * isn't one the contract takes (a length out of its bounds, an id of the wrong form). Stopping all watering names no
 * revision: stopping is never stale.
 */
export function homeWorkflowControlInput(
  offer: HomeWorkflowControlOffer,
  choice: { length?: number | null },
  revision: number,
  request: string,
): WorkflowsControlInput | null {
  const length = choice.length ?? null;
  const base = { revision, request };
  const raw: unknown = (() => {
    switch (offer.action) {
      case 'climate.override':
        return {
          action: offer.action,
          ...base,
          equipment: offer.equipment,
          minutes: offer.end ? null : length,
        };
      case 'water.run':
        return { action: offer.action, ...base, zone: offer.zone, seconds: length };
      case 'water.hold':
        return { action: offer.action, ...base, scope: offer.scope, minutes: length };
      case 'water.release':
        return { action: offer.action, ...base, scope: offer.scope };
      case 'water.stop_all':
        return { action: offer.action, request };
      case 'water.clear_fault':
        return { action: offer.action, ...base, fault: offer.fault };
      case 'charging.override':
        return {
          action: offer.action,
          ...base,
          charger: offer.charger,
          override: offer.op === 'end' ? null : { kind: offer.op, minutes: length },
        };
      case 'charging.resume':
        return { action: offer.action, ...base, charger: offer.charger };
      default:
        return { action: offer.action, ...base };
    }
  })();
  const read = WorkflowsControlInputSchema.safeParse(raw);
  return read.success ? read.data : null;
}

/* Refusals ------------------------------------------------------------------------------------------------------ */

export function homeWorkflowControlRefusalText(why: WorkflowControlRefusal, o: HomeViewOptions): string {
  return homeWorkflowsWords(o.locale).control.refused[why];
}
export function homeWorkflowSetupRefusalText(why: WorkflowSetupRefusal, o: HomeViewOptions): string {
  return homeWorkflowsWords(o.locale).setup.refused[why];
}
export function homeWorkflowGrantRefusalText(why: WorkflowGrantRefusal, o: HomeViewOptions): string {
  return homeWorkflowsWords(o.locale).grants.refused[why];
}
export function homeWorkflowPaymentRefusalText(why: WorkflowPaymentRefusal, o: HomeViewOptions): string {
  return homeWorkflowsWords(o.locale).payments.refused[why];
}

/* The owner's dry run ------------------------------------------------------------------------------------------- */

export interface HomeWorkflowPreviewView {
  issues: readonly { key: string; text: string; where: string; blocking: boolean }[];
  issuesMore: string | null;
  changes: readonly string[];
  writes: readonly { key: string; title: string; detail: string }[];
  writesMore: string | null;
  dryRun: readonly { key: string; title: string; detail: string; protective: boolean }[];
  dryRunMore: string | null;
  live: string;
  /** Whether a save may be asked: no blocking issue, a token, and its time not run out. */
  canSave: boolean;
  /** When the token runs out, or that it did, or what blocks it. */
  holds: string;
}

/** The dry run as the owner reads it before saving. */
export function homeWorkflowPreviewView(
  preview: WorkflowPreview,
  items: Readonly<Record<string, readonly HomeWorkflowSetupItem[]>> | null,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
  /** The plainer names of a setup's parts (`homeWorkflowPlainSections`), from 2.57 and 2.58. */
  plain: Readonly<Record<string, string>> | null = null,
): HomeWorkflowPreviewView {
  const w = homeWorkflowsWords(o.locale);
  const c = w.setup.check;
  const kind = preview.kind;
  const sections: Readonly<Record<string, string>> = { ...w.setup.sections, ...plain };
  const expires = preview.expires ? Date.parse(preview.expires) : Number.NaN;
  const live = preview.confirm !== null && Number.isFinite(expires) && now < expires;
  const more = (n: number, words: (n: number, v?: Record<string, string>) => string) =>
    n > 0 ? words(n, { count: String(n) }) : null;
  return {
    issues: preview.issues.map((i, n) => ({
      key: `${n}|${i.path}|${i.code}`,
      text: w.setup.issue[i.code],
      where: homeWorkflowIssueWhere(i.path, kind, items, names, o, plain) || i.path,
      blocking: i.blocking,
    })),
    issuesMore: more(preview.issuesMore, c.more),
    changes: preview.changes
      .filter((s) => s.added + s.changed + s.removed > 0)
      .map((s) =>
        fillWords(c.change, {
          section: sections[s.section] ?? s.section,
          added: String(s.added),
          changed: String(s.changed),
          removed: String(s.removed),
        }),
      ),
    writes: preview.writes.map((x, n) => ({
      key: `${n}|${homeWorkflowItemKey(x.item)}|${x.valueId}`,
      title: fillWords(c.write, { item: homeWorkflowItemLabel(x.item, kind, names, o), op: c.ops[x.op] }),
      detail: c.measured(x.measuredBy.length, { count: String(x.measuredBy.length) }),
    })),
    writesMore: more(preview.writesMore, c.writesMore),
    dryRun: preview.dryRun.map((d, n) => ({
      key: `${n}|${homeWorkflowItemKey(d.item)}|${d.valueId}`,
      title: homeWorkflowItemLabel(d.item, kind, names, o),
      detail: [
        homeWorkflowCommandText(d.command, o),
        fillWords(w.record.because, { reason: homeWorkflowReasonText(d.reason, o) }),
      ].join(' · '),
      protective: d.protective,
    })),
    dryRunMore: more(preview.dryRunMore, c.dryRunMore),
    live: homeWorkflowLiveText(preview.live, o),
    canSave: live,
    holds:
      preview.confirm === null
        ? c.blocked
        : live && preview.expires
          ? fillWords(c.holds, { time: homeClock(preview.expires, o) })
          : c.expired,
  };
}

/* Grants ------------------------------------------------------------------------------------------------------ */

/** The grant lengths the owner chooses from, in days. */
export const HOME_WORKFLOW_GRANT_DAYS = [1, 7, 30, WORKFLOW_GRANT_MAX_DAYS] as const;
export type HomeWorkflowGrantDays = (typeof HOME_WORKFLOW_GRANT_DAYS)[number];

export function homeWorkflowGrantDaysText(days: HomeWorkflowGrantDays, o: HomeViewOptions): string {
  return homeWorkflowsWords(o.locale).duration.days(days, { count: String(days) });
}

/** What a grant opens, in words. */
export function homeWorkflowOpsText(ops: readonly WorkflowGrantOp[], o: HomeViewOptions): string {
  const w = homeWorkflowsWords(o.locale).grants.ops;
  return homeWorkflowList(
    ops.map((op) => w[op]),
    o,
  );
}

export interface HomeWorkflowGrantView {
  grant: string;
  person: string;
  name: string;
  kind: WorkflowKind;
  item: string;
  ops: readonly WorkflowGrantOp[];
  state: 'open' | 'role_changed' | 'ended';
  detail: string;
  revokeLabel: string;
  row: WorkflowGrantRow;
}

const GRANT_ITEM: Readonly<Record<WorkflowKind, string>> = HOME_WORKFLOW_GRANT_ITEM;

/** The item kind a family's grants are for: climate's equipment, water's zones, charging's chargers. */
export function homeWorkflowGrantItemKind(kind: WorkflowKind): string {
  return GRANT_ITEM[kind];
}

/** One grant as a row says it: what it opens until when, or why it doesn't open anything now. */
export function homeWorkflowGrantView(
  grant: WorkflowGrantRow,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
): HomeWorkflowGrantView {
  const w = homeWorkflowsWords(o.locale);
  const ref = { item: GRANT_ITEM[grant.kind], id: grant.item };
  const item = `${w.families[grant.kind]} · ${homeWorkflowItemLabel(ref, grant.kind, names, o)}`;
  const opens = workflowGrantOpens(grant, { kind: grant.kind, item: grant.item, ops: grant.ops }, now);
  const state = opens
    ? 'open'
    : grant.roleNow !== 'member' && now < Date.parse(grant.until)
      ? 'role_changed'
      : 'ended';
  const what = homeWorkflowOpsText(grant.ops, o);
  const tail =
    state === 'open'
      ? fillWords(w.grants.until, { date: homeWorkflowDay(grant.until, now, o) })
      : state === 'role_changed'
        ? w.grants.roleChanged
        : w.grants.ended;
  return {
    grant: grant.grant,
    person: grant.person,
    name: grant.name,
    kind: grant.kind,
    item,
    ops: grant.ops,
    state,
    detail: `${what} · ${tail}`,
    revokeLabel: fillWords(w.grants.revokeOf, { item, name: grant.name }),
    row: grant,
  };
}

/** The grants by person (by name), each person's by item. */
export function homeWorkflowGrantsByPerson(
  grants: readonly WorkflowGrantRow[],
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
): { person: string; name: string; detail: string; grants: HomeWorkflowGrantView[] }[] {
  const collator = new Intl.Collator(formatLocaleOf(o.locale));
  const by = new Map<string, { name: string; role: HomeRole; grants: HomeWorkflowGrantView[] }>();
  for (const g of grants) {
    const held = by.get(g.person) ?? { name: g.name, role: g.roleNow, grants: [] };
    held.grants.push(homeWorkflowGrantView(g, names, now, o));
    by.set(g.person, held);
  }
  return [...by.entries()]
    .map(([person, p]) => ({
      person,
      name: p.name,
      detail: homeRoleView(p.role, o.locale).label,
      grants: p.grants.sort((a, b) => collator.compare(a.item, b.item)),
    }))
    .sort((a, b) => collator.compare(a.name, b.name));
}

/** What the owner has chosen so far for a new grant; nothing is chosen for them. */
export interface HomeWorkflowGrantDraft {
  person: string | null;
  /** The item's key (`homeWorkflowItemKey`) within the family. */
  item: string | null;
  ops: readonly WorkflowGrantOp[];
  days: HomeWorkflowGrantDays | null;
}

export const HOME_WORKFLOW_GRANT_EMPTY: HomeWorkflowGrantDraft = {
  person: null,
  item: null,
  ops: [],
  days: null,
};

export type HomeWorkflowGrantMissing = 'person' | 'item' | 'ops' | 'days';

/**
 * The grant to ask for (without the revision, which is the list's when it is sent), or what is still missing. The
 * person must be a member the people list has now, the item one the app knows of this family, the operations the
 * family's own.
 */
export function homeWorkflowGrantChoice(
  kind: WorkflowKind,
  draft: HomeWorkflowGrantDraft,
  items: readonly WorkflowItemRef[],
  people: readonly { readonly person: string; readonly role: HomeRole }[],
):
  | { ok: true; input: Omit<Extract<WorkflowsGrantsInput, { action: 'set' }>, 'revision'> }
  | { ok: false; missing: readonly HomeWorkflowGrantMissing[] } {
  const missing: HomeWorkflowGrantMissing[] = [];
  const person = people.find((p) => p.person === draft.person && p.role === 'member') ?? null;
  const item =
    items.find((r) => r.item === GRANT_ITEM[kind] && homeWorkflowItemKey(r) === draft.item) ?? null;
  const allowed = WORKFLOW_GRANT_OPS[kind] as readonly WorkflowGrantOp[];
  const ops = allowed.filter((op) => draft.ops.includes(op));
  if (!person) missing.push('person');
  if (!item?.id) missing.push('item');
  if (!ops.length) missing.push('ops');
  if (!draft.days) missing.push('days');
  if (!person || !item?.id || !ops.length || !draft.days) return { ok: false, missing };
  const input = {
    action: 'set' as const,
    revision: 1,
    person: person.person,
    kind,
    item: item.id,
    ops,
    days: draft.days,
  };
  if (!WorkflowsGrantsInputSchema.safeParse(input).success) return { ok: false, missing: ['item'] };
  const { revision: _revision, ...rest } = input;
  return { ok: true, input: rest };
}

/** The members the owner may give controls to, by name, with their role's words. */
export function homeWorkflowGrantPeople(
  people: { readonly people: readonly { person: string; name: string; role: HomeRole }[] } | null | undefined,
  o: HomeViewOptions,
): { person: string; label: string; role: HomeRole }[] {
  if (!people) return [];
  const collator = new Intl.Collator(formatLocaleOf(o.locale));
  return people.people
    .filter((p) => p.role === 'member')
    .sort((a, b) => collator.compare(a.name, b.name))
    .map((p) => ({ person: p.person, label: p.name, role: p.role }));
}

export function homeWorkflowGrantMissingText(missing: HomeWorkflowGrantMissing, o: HomeViewOptions): string {
  const f = homeWorkflowsWords(o.locale).grants.form;
  return missing === 'person'
    ? f.choosePerson
    : missing === 'item'
      ? f.chooseItem
      : missing === 'ops'
        ? f.chooseOps
        : f.chooseDays;
}

/* Payment requests -------------------------------------------------------------------------------------------- */

export interface HomeWorkflowPaymentView {
  request: string;
  title: string;
  detail: string;
  /** The amount, or null when withheld. */
  amount: string | null;
  status: PaymentRequestRow['status'];
  statusText: string;
  tone: HomeWorkflowTone;
  /** What the owner may decide: settle and cancel while it awaits review; only cancel while withheld. */
  settle: boolean;
  cancel: boolean;
  settleLabel: string;
  cancelLabel: string;
  row: PaymentRequestRow;
}

/** One payment request as the owner reads it: never a payment, always a record to settle outside Home. */
export function homeWorkflowPaymentView(
  row: PaymentRequestRow,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
): HomeWorkflowPaymentView {
  const w = homeWorkflowsWords(o.locale).payments;
  const charger = homeWorkflowItemLabel({ item: 'charger', id: row.charger }, 'charging', names, o);
  const date = homeWorkflowDay(row.created, now, o);
  const bits: string[] = [fillWords(w.session, { date })];
  if (row.energyKwh !== null)
    bits.push(
      fillWords(w.line, {
        energy: `${num(row.energyKwh, 2, o)} kWh`,
        price: homeWorkflowMoney(row.pricePerKwhMinor, row.currency, o),
      }),
    );
  else bits.push(w.withheld);
  if (row.closed && row.closedBy)
    bits.push(
      fillWords(w.closed, {
        status: w.status[row.status],
        date: homeWorkflowDay(row.closed, now, o),
        name: homeWorkflowPersonLabel(row.closedBy, names, o),
      }),
    );
  const open = row.status === 'awaiting_review' || row.status === 'withheld';
  return {
    request: row.request,
    title: charger,
    detail: bits.join(' · '),
    amount: row.amountMinor !== null ? homeWorkflowMoney(row.amountMinor, row.currency, o) : null,
    status: row.status,
    statusText: w.status[row.status],
    tone: row.status === 'withheld' ? 'warn' : row.status === 'awaiting_review' ? 'calm' : 'good',
    settle: row.status === 'awaiting_review',
    cancel: open,
    settleLabel: fillWords(w.settleOf, { charger, date }),
    cancelLabel: fillWords(w.cancelOf, { charger, date }),
    row,
  };
}
