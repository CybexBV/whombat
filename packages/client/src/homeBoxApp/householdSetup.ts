/**
 * Whombat Home's Settings and shared screens (Home API 2.13): the person's own sharing apart from the owner's setup,
 * what replacing a device would touch, the energy diagnostics, and the wall and widget's own expiring projection with
 * neutral labels. Built only from what Home supplied, like the everyday views in `household.ts`.
 */
import {
  type DeviceImpact,
  type EnergyDiagnostics,
  type HoldEnd,
  SharedTargetsPage,
  type TargetIntent,
  type TargetPermissions,
} from '@whombat/home-api/v2';
import { formatHomeNumber, formatHomeWatts } from '../homeBox/format';
import type { HomeViewOptions } from '../homeBox/when';
import { homeClock } from '../homeBox/when';
import {
  fillHousehold as fill,
  type HouseholdRow,
  type HouseholdWords,
  homeHouseholdWords,
  householdAsOf,
} from './household';
import { ROOM_TARGET_PAGES_MAX, RoomReadError } from './roomPilot';

/**
 * A shared screen's whole projection: every page of `targets.shared`, in Home's order, as one page that runs out when
 * its first page does. A repeated target or cursor, or a page that isn't one, fails the read.
 */
export async function readSharedTargets(
  read: (after: string | undefined) => Promise<unknown>,
): Promise<SharedTargetsPage> {
  const targets: SharedTargetsPage['targets'] = [];
  const seen = new Set<string>();
  let expires: string | null = null;
  let after: string | undefined;
  for (let i = 0; i < ROOM_TARGET_PAGES_MAX; i++) {
    const parsed = SharedTargetsPage.safeParse(await read(after));
    if (!parsed.success) throw new RoomReadError('invalid shared page');
    const page = parsed.data;
    for (const t of page.targets) {
      if (seen.has(t.target)) throw new RoomReadError('repeated target');
      seen.add(t.target);
      targets.push(t);
    }
    if (expires === null || Date.parse(page.expires) < Date.parse(expires)) expires = page.expires;
    if (page.next === null) return { privacy: 'shared', expires, targets, next: null };
    if (page.next === after) throw new RoomReadError('cursor repeated');
    after = page.next;
  }
  throw new RoomReadError('too many pages');
}

/** A number with at most one decimal, trailing zero dropped. */
function short(value: number, locale?: string | null): string {
  return formatHomeNumber(value, Number.isInteger(value) ? 0 : 1, locale);
}

/* Settings, impact and diagnostics -------------------------------------------------------------------------------- */

export interface HouseholdSettingsView {
  share: { on: boolean | null; title: string; detail: string; canStop: boolean };
  /** Only for an account Home lets set up or diagnose this home; null for everyone else. */
  setup: { devices: boolean; impact: boolean; diagnostics: boolean } | null;
}

/** Settings: the person's own sharing first, the owner's setup apart, from Home's permissions for this session. */
export function householdSettingsView(input: {
  permissions: TargetPermissions | null;
  sharing: boolean | null;
  /** Whether the session is open and current: a cached or paused view withdraws nothing and sets nothing up. */
  active: boolean;
  locale?: string | null;
}): HouseholdSettingsView {
  const w = homeHouseholdWords(input.locale);
  const p = input.permissions;
  const detail =
    input.sharing === null
      ? w.settings.shareUnknown
      : input.sharing
        ? w.settings.shareOn
        : w.settings.shareOff;
  return {
    share: {
      on: input.sharing,
      title: w.settings.share,
      detail,
      canStop: input.active && input.sharing === true && (p?.shareSelf ?? true),
    },
    setup:
      input.active && p && (p.configure || p.diagnose)
        ? { devices: p.configure, impact: p.configure, diagnostics: p.diagnose }
        : null,
  };
}

/** What a device's replacement would touch, for review only. Only the reader's own favourites are counted. */
export function householdImpactView(
  impact: DeviceImpact,
  name: string,
  locale?: string | null,
): { title: string; rows: HouseholdRow[]; note: string } {
  const w = homeHouseholdWords(locale);
  const rows: HouseholdRow[] = [
    {
      id: 'channels',
      glyph: 'lamp',
      tone: null,
      title:
        impact.channels.length === 0
          ? w.impact.noChannels
          : impact.channels.length === 1
            ? w.impact.channel
            : fill(w.impact.channels, { n: impact.channels.length }),
      detail: name,
      to: null,
    },
    {
      id: 'shared',
      glyph: 'plug',
      tone: impact.sharedWith.length ? 'amber' : null,
      title: w.impact.shared,
      detail:
        impact.sharedWith.length === 0
          ? w.impact.sharedNone
          : impact.sharedWith.length === 1
            ? w.impact.sharedOne
            : fill(w.impact.sharedDetail, { n: impact.sharedWith.length }),
      to: null,
    },
    {
      id: 'uses',
      glyph: 'calendar',
      tone: null,
      title: w.impact.uses,
      detail: fill(w.impact.usesDetail, { rules: impact.rules.length, scenes: impact.scenes.length }),
      to: null,
    },
    {
      id: 'favourites',
      glyph: 'users',
      tone: null,
      title: w.impact.favourites,
      detail: impact.favourites.length
        ? fill(w.impact.favouritesDetail, { n: impact.favourites.length })
        : w.impact.favouritesNone,
      to: null,
    },
    {
      id: 'history',
      glyph: 'history',
      tone: null,
      title: w.impact.history,
      detail: impact.history.length
        ? fill(w.impact.historyDetail, { n: impact.history.length })
        : w.impact.historyNone,
      to: null,
    },
  ];
  return { title: fill(w.impact.title, { name }), rows, note: w.impact.reviewOnly };
}

/** Energy diagnostics: selection, billing, household load, the controller's inputs, each phase and its price apart. */
export function householdDiagnosticsView(
  d: EnergyDiagnostics,
  o: HomeViewOptions,
): { title: string; rows: HouseholdRow[] } {
  const w = homeHouseholdWords(o.locale);
  const dw = w.diagnostics;
  const euro = (n: number) =>
    new Intl.NumberFormat(o.locale ?? undefined, {
      style: 'currency',
      currency: 'EUR',
      maximumFractionDigits: 2,
    }).format(n);
  const rows: HouseholdRow[] = [];
  for (const m of d.meters) {
    const billing =
      m.billing === null
        ? dw.billingNone
        : m.billing.value === m.selected.value
          ? dw.billingSame
          : dw.billingOther;
    const liveState = m.live?.state;
    const live =
      m.live && liveState === 'available' && m.live.watts !== null
        ? ` · ${fill(dw.live, { watts: formatHomeWatts(m.live.watts, o.locale) })}`
        : m.live && liveState !== undefined && liveState !== 'available'
          ? ` · ${dw.health[liveState]}`
          : '';
    const meterUnhealthy =
      m.selected.state !== 'available' || (liveState !== undefined && liveState !== 'available');
    rows.push({
      id: `meter:${m.role}`,
      glyph: 'gauge',
      tone: meterUnhealthy ? 'amber' : null,
      title: fill(dw.meter, { role: dw.role[m.role] }),
      detail: `${fill(dw.meterDetail, { state: dw.health[m.selected.state], billing })}${live}`,
      to: null,
    });
  }
  const loadBase =
    d.homeLoad.source === 'calculated'
      ? dw.homeLoadCalculated
      : d.homeLoad.source === 'victron'
        ? dw.homeLoadMeasured
        : dw.homeLoadNone;
  const loadDetail =
    d.homeLoad.state === 'available' || d.homeLoad.source === 'none'
      ? loadBase
      : `${dw.health[d.homeLoad.state]} · ${loadBase}`;
  rows.push({
    id: 'home-load',
    glyph: 'house',
    tone: d.homeLoad.state === 'available' ? null : 'amber',
    title: dw.homeLoad,
    detail: loadDetail,
    to: null,
  });
  const ctl = d.controller;
  if (!ctl)
    rows.push({
      id: 'controller',
      glyph: 'activity',
      tone: null,
      title: dw.controllerNone,
      detail: '',
      to: null,
    });
  else {
    const grid = ctl.grid.watts !== null ? ` · ${formatHomeWatts(ctl.grid.watts, o.locale)}` : '';
    rows.push({
      id: 'controller',
      glyph: 'activity',
      tone: ctl.grid.state === 'available' ? null : 'amber',
      title: fill(dw.controller, { mode: dw.mode[ctl.mode] }),
      detail: `${fill(dw.controllerDetail, { source: dw.source[ctl.grid.source], state: dw.health[ctl.grid.state] })}${grid}`,
      to: null,
    });
    const states = ctl.phases.phaseStates ?? [ctl.phases.state, ctl.phases.state, ctl.phases.state];
    const phases = ctl.phases.amps.map((amps, i) => {
      const state = states[i] ?? 'missing';
      const value =
        state !== 'available'
          ? dw.health[state]
          : amps === null
            ? dw.health.missing
            : `${short(amps, o.locale)} A`;
      return fill(dw.phase, { n: i + 1, value });
    });
    const unknownTotal = ctl.phases.amps.some((a) => a === null) || states.some((s) => s !== 'available');
    rows.push({
      id: 'phases',
      glyph: 'zap',
      tone: unknownTotal ? 'amber' : null,
      title: dw.phases,
      detail: `${phases.join('. ')}.${unknownTotal ? ` ${dw.total}` : ''}`,
      to: null,
    });
    const t = ctl.tariff;
    const source = t.source === 'none' ? dw.source.none : dw.source[t.source];
    const tariffUnhealthy = t.fallback || t.state !== 'available';
    const tariffDetail =
      t.perKwh === null
        ? t.state !== 'available'
          ? `${dw.health[t.state]} · ${dw.tariffNone}`
          : dw.tariffNone
        : t.fallback && t.externalState
          ? fill(dw.tariffFallback, {
              price: euro(t.perKwh),
              source,
              state: dw.health[t.externalState].toLocaleLowerCase(),
            })
          : t.state !== 'available'
            ? `${dw.health[t.state]} · ${fill(dw.tariffDetail, { price: euro(t.perKwh), source })}`
            : fill(dw.tariffDetail, { price: euro(t.perKwh), source });
    rows.push({
      id: 'tariff',
      glyph: 'clock',
      tone: tariffUnhealthy ? 'amber' : null,
      title: dw.tariff,
      detail: tariffDetail,
      to: null,
    });
  }
  rows.push({
    id: 'ha',
    glyph: 'plug',
    tone: null,
    title: dw.ha,
    detail: dw.haState[d.homeAssistant],
    to: null,
  });
  return { title: dw.title, rows };
}

/* Shared screens ------------------------------------------------------------------------------------------------- */

/** Who looks at a shared screen. Home API 2.13 has no guest or installer grant, so those see nothing. */
export type SharedScreenKind = 'wall' | 'guest' | 'installer';

export interface SharedTileView {
  target: string;
  revision: number;
  kind: 'light' | 'blind';
  /** A neutral label: “Light 1”, “Blind 1”. Never a person's name for it. */
  label: string;
  value: string;
  hint: string;
  lit: boolean;
  pending: boolean;
  /** Structured reading basis from Home (`measured`, `inferred`, `unknown`), never parsed from text. */
  basis: SharedTargetsPage['targets'][number]['basis'];
  /** Structured confirmation status from Home, with unmeasured confirmations downgraded to unknown. */
  result: SharedTargetsPage['targets'][number]['result'];
  /** What a tap reviews; null when held, unknown or not allowed. */
  action: { label: string; spoken: string; confirm: string; intent: TargetIntent } | null;
}

export interface SharedScreenView {
  state: 'ready' | 'unavailable';
  title: string;
  heading: string;
  tiles: SharedTileView[];
  /** “As of 12 Dec, 22:01”: when this screen read Home. */
  stamp: string | null;
  note: string | null;
}

function holdText(w: HouseholdWords, end: HoldEnd, o: HomeViewOptions): string {
  return 'at' in end ? fill(w.shared.held, { time: homeClock(end.at, o) }) : w.shared.heldSession;
}

/**
 * A shared screen's tiles from its own projection (`targets.shared`), with neutral labels and no reason, name,
 * presence or history. An expired or missing projection shows nothing; a guest or installer has no grant in 2.13.
 */
export function sharedScreenView(input: {
  kind: SharedScreenKind;
  page: SharedTargetsPage | null;
  /** When this screen received the page (its own clock). */
  receivedAt: number | null;
  localNow: number;
  o: HomeViewOptions;
  /** Targets this screen has a choice on its way for (revision-bound map preferred, or legacy target set). */
  pending?: ReadonlySet<string> | ReadonlyMap<string, number>;
}): SharedScreenView {
  const w = homeHouseholdWords(input.o.locale);
  const title =
    input.kind === 'guest' ? w.shared.guest : input.kind === 'installer' ? w.shared.installer : w.shared.home;
  const none = (note: string): SharedScreenView => ({
    state: 'unavailable',
    title,
    heading: w.shared.lightsBlinds,
    tiles: [],
    stamp: null,
    note,
  });
  if (input.kind !== 'wall') return none(w.shared.unavailable);
  const page = input.page;
  const expiresMs = page ? Date.parse(page.expires) : Number.NaN;
  if (
    !page ||
    input.receivedAt === null ||
    !Number.isFinite(input.receivedAt) ||
    !Number.isFinite(input.localNow) ||
    !Number.isFinite(expiresMs) ||
    expiresMs <= input.localNow ||
    expiresMs <= input.receivedAt
  )
    return none(w.shared.unavailable);
  let lights = 0;
  let blinds = 0;
  const tiles = page.targets.map((t): SharedTileView => {
    const label =
      t.kind === 'light' ? fill(w.shared.light, { n: ++lights }) : fill(w.shared.blind, { n: ++blinds });
    const known = t.basis !== 'unknown';
    const result: SharedTileView['result'] =
      t.result === 'confirmed' && t.basis !== 'measured' ? 'unknown' : t.result;
    const value = !known
      ? w.shared.unknown
      : t.kind === 'light'
        ? t.power === 'on'
          ? w.shared.on
          : t.power === 'off'
            ? w.shared.off
            : w.shared.unknown
        : t.percent === null
          ? w.shared.unknown
          : fill(w.shared.percentOpen, { n: short(t.percent, input.o.locale) });
    const terminal = result === 'confirmed' || result === 'not_confirmed' || result === 'held';
    const localPending =
      input.pending instanceof Map
        ? input.pending.get(t.target) === t.revision && !terminal
        : (input.pending?.has(t.target) ?? false) && !terminal;
    const pending = result === 'pending' || localPending;
    const activeEnd =
      t.end &&
      (!('at' in t.end) || (Number.isFinite(Date.parse(t.end.at)) && Date.parse(t.end.at) > input.localNow))
        ? t.end
        : null;
    const held = result === 'held' || activeEnd !== null;
    const hint = pending
      ? w.shared.waiting
      : held && activeEnd
        ? holdText(w, activeEnd, input.o)
        : held
          ? w.shared.inEffect
          : result === 'not_confirmed'
            ? w.shared.notConfirmed
            : !known
              ? w.shared.unknown
              : t.basis === 'measured'
                ? w.shared.measured
                : w.shared.estimated;
    let action: SharedTileView['action'] = null;
    if (!pending && !held && known) {
      if (t.kind === 'light' && t.controls.includes('power') && t.power !== 'unknown') {
        const on = t.power === 'on';
        const word = on ? w.act.turnOff : w.act.turnOn;
        action = {
          label: word,
          spoken: `${word} · ${label}`,
          confirm: fill(w.shared.confirm, { value, action: word }),
          intent: { action: 'power', value: !on },
        };
      } else if (t.kind === 'blind' && t.controls.includes('position') && t.percent !== null) {
        const closing = t.percent > 0;
        const word = closing ? w.act.reviewClose : w.act.reviewOpen;
        action = {
          label: word,
          spoken: `${word} · ${label}`,
          confirm: fill(w.shared.confirm, { value, action: closing ? w.act.close : w.act.open }),
          intent: { action: 'position', value: closing ? 0 : 100 },
        };
      }
    }
    return {
      target: t.target,
      revision: t.revision,
      kind: t.kind,
      label,
      value,
      hint,
      lit: t.kind === 'light' && known && t.power === 'on',
      pending,
      basis: t.basis,
      result,
      action,
    };
  });
  return {
    state: 'ready',
    title,
    heading: w.shared.lightsBlinds,
    tiles,
    stamp: householdAsOf(input.receivedAt, input.o),
    note: null,
  };
}
