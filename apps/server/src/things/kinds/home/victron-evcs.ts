/**
 * A Victron EV Charging Station on its own (docs/decisions/victron.md): what it does now, this session and in total, and
 * its controls — charging on or off, its mode, the current and autostart. One read is one Modbus TCP session to the
 * station; a button is a write session of its own that checks the value against the station's limits, writes it and
 * reads it back. A fault at the station (an earth leakage, welded contacts, too hot) is worth a look from the start.
 */
import type { ThingControl } from '@whombat/core';
import type { CatalogConnectionRow } from '../../../connections/types';
import { badRequest } from '../../../lib/errors';
import type { Services } from '../../../services';
import { chargerUnsafe, EV_STOPPING_NOTE, EVCS_EARTH, EVCS_WELDED } from '../../../victron/controls';
import {
  EVCS_FAULTS,
  EVCS_MODES,
  EVCS_SETTINGS,
  type EvcsChange,
  type EvcsReading,
  type EvcsSetting,
  type EvcsValue,
  OTHER_STATION,
  readEvcs,
  STATION_MANUAL_TEXT,
  setEvcs,
  stationNow,
} from '../../../victron/evcs';
import { type SessionOptions, VictronError, withModbus } from '../../../victron/session';
import { evcsPhrase, pastTense } from '../../../victron/words';
import type { KindCheck, KindNotice } from '../../quiet/types';
import { cap, clip, line, span, thousands } from '../../words';
import { cachedRead, forgetConnectionReads, latestRead } from '../read';
import type { KindAction, KindActionInput, KindActionWords, KindModule } from '../registry';
import { countLine, inventory, liveControls, slotPanels } from '../slots';
import type { KindView } from '../types';
import { type ButtonCtx, button, type ThingPageButton } from './shapes';
import { victronApiError, watts } from './victron-controls';

export const EVCS_CHECKS: readonly KindCheck[] = [
  // A fault stops charging and may be a safety matter (earth leakage, welded contacts).
  {
    check: 'victron_evcs.fault',
    name: 'Faults at the charging station',
    nature: 'problem',
    perItem: false,
    startsOn: true,
  },
];

const SET = 'set';
const WHAT = 'the charging station';
const SESSION: Pick<SessionOptions, 'what' | 'unitId'> = { what: 'The charging station', unitId: 1 };
const PAGE_TTL_MS = 10_000;

const keyOf = (row: Pick<CatalogConnectionRow, 'id'>) => `victron-evcs:${row.id}`;

export interface EvcsRead {
  reading: EvcsReading;
  readAt: Date;
}

export function loadEvcs(services: Services, row: CatalogConnectionRow, now: Date): Promise<EvcsRead> {
  return withModbus(services, row, { ...SESSION, effect: 'things.read', writes: false }, async (link) => ({
    reading: await readEvcs(link),
    readAt: now,
  }));
}

const MODE_WORDS: Readonly<Record<string, string>> = {
  manual: 'Manual',
  auto: 'Auto',
  scheduled: 'Scheduled',
};

/** “2.4 kWh”, “1,835 kWh”. */
const kwh = (n: number) => `${n >= 100 ? thousands(Math.round(n)) : Math.round(n * 10) / 10} kWh`;

/** The lowest current the station takes. */
const minOf = (r: EvcsReading) => r.minCurrent ?? 6;

/** A setting's value in the page's words. */
export function evcsValueWords(setting: EvcsSetting, v: EvcsValue | null): string {
  if (v === null) return 'Not known';
  if (setting === 'mode') return MODE_WORDS[String(v)] ?? String(v);
  if (setting === 'current') return `${v} A`;
  return v ? 'On' : 'Off';
}

/* Worth a look ------------------------------------------------------------------------------------------------------ */

export function evcsNotices(r: EvcsReading): KindNotice[] {
  if (!EVCS_FAULTS.has(r.status)) return [];
  const title = clip(`The charging station reports: ${r.statusText}`, 120);
  return [
    {
      id: 'fault',
      tone: 'bad',
      icon: 'plug',
      title,
      // Welded contacts may not open, and an earth fault can make it unsafe to touch: only an installer should look.
      detail:
        r.status === EVCS_WELDED
          ? 'Its power contacts may be stuck closed, so it may not have stopped and its cable may still carry power. Don’t use it and call your installer.'
          : EVCS_EARTH.has(r.status)
            ? 'It found a fault in its earth connection or current leaking away, which can make it unsafe to touch. Don’t use it and call your installer.'
            : 'It stopped charging because of a fault. Check the cable and the car, and call an installer if it stays.',
      link: {
        kind: 'ask',
        label: 'Look into it',
        question: clip(`My Victron charging station says “${r.statusText}”. What should I do?`, 300),
      },
      nature: 'problem',
      check: 'victron_evcs.fault',
      ignore: { lifts: 'fixed', words: 'Until it’s healthy again.' },
      episode: String(r.status),
      ...(title.length > 40 ? { badge: 'A fault at the station' } : {}),
    },
  ];
}

/* The page ---------------------------------------------------------------------------------------------------------- */

export function evcsControls(r: EvcsReading, buttons: ButtonCtx): ThingControl[] {
  // Each press is bound to the station the page shows (its serial): another one at the address since is left alone.
  const btn = (spec: Omit<ThingPageButton, 'allowed' | 'reason'>) =>
    button(buttons, { ...spec, target: `${spec.target}~${r.serial}` });
  const min = minOf(r);
  const max = Math.max(min, r.maxCurrent);
  const controls: ThingControl[] = [
    {
      id: 'charging',
      label: 'Charging',
      icon: 'plug',
      // Switched off, it lowers its current and opens its contactor a moment later: until then it still draws power.
      state: r.charging ? 'On' : r.power > 0 ? 'Stopping' : 'Off',
      on: r.charging,
      toggle: btn({
        action: SET,
        target: 'charging',
        value: !r.charging,
        label: r.charging ? 'Stop' : 'Start',
      }),
    },
    {
      id: 'mode',
      label: 'Mode',
      icon: 'switch',
      state: evcsValueWords('mode', r.mode),
      buttons: EVCS_MODES.filter((m) => m !== r.mode).map((m) =>
        btn({ action: SET, target: 'mode', value: m, label: MODE_WORDS[m] ?? m }),
      ),
    },
    // The current is the manual mode's (Auto and Scheduled set their own), and a station that doesn't say its lowest
    // current now can't be given one: the tile says why.
    r.mode !== 'manual' || r.minUnknown
      ? {
          id: 'current',
          label: 'Charging current',
          icon: 'plug',
          state: clip(
            `${r.setCurrent} A · ${r.mode !== 'manual' ? 'Only in Manual mode' : 'Lowest current not known'}`,
            60,
          ),
        }
      : {
          id: 'current',
          label: 'Charging current',
          icon: 'plug',
          state: clip(`${r.setCurrent} A · up to ${r.maxCurrent} A`, 60),
          stepper: {
            value: Math.min(max, Math.max(min, r.setCurrent)),
            min,
            max,
            step: 1,
            unit: 'A',
            button: btn({ action: SET, target: 'current', label: 'Set current' }),
          },
        },
    {
      id: 'autostart',
      label: 'Start by itself',
      icon: 'switch',
      state: r.autostart ? 'On' : 'Off',
      on: r.autostart,
      toggle: btn({
        action: SET,
        target: 'autostart',
        value: !r.autostart,
        label: r.autostart ? 'Turn off' : 'Turn on',
      }),
    },
  ];
  // Welded contacts may not open, and a station that didn't say its serial can't be held to: nothing is offered to
  // change, and each tile says why.
  const why =
    r.status === EVCS_WELDED
      ? 'Welded contacts: call your installer'
      : EVCS_EARTH.has(r.status)
        ? 'Earth fault: call your installer'
        : !r.serial
          ? 'Look again in a moment'
          : null;
  if (!why) return controls;
  return controls.map(({ toggle: _t, buttons: _b, stepper: _s, ...c }) => ({
    ...c,
    state: clip(`${c.state} · ${why}`, 60),
  }));
}

export function evcsView(read: EvcsRead, buttons: ButtonCtx): KindView {
  const r = read.reading;
  const notices = evcsNotices(r);
  const name = r.name || r.model || 'Charging station';
  return {
    ...slotPanels({
      live: liveControls({
        id: 'controls',
        title: 'Controls',
        groups: [{ id: 'station', title: clip(name, 60), items: evcsControls(r, buttons) }],
      }),
      inventory: inventory({
        id: 'charging-now',
        title: 'Charging now',
        meta: clip(r.statusText, 120),
        items: [
          countLine({
            id: 'power',
            figureKey: 'power',
            icon: 'power',
            title: 'Power',
            value: watts(r.power),
          }),
          countLine({
            id: 'session',
            figureKey: 'session',
            icon: 'battery',
            title: 'This session',
            value: kwh(r.sessionEnergy),
            ...(r.sessionTime > 0 ? { note: span(r.sessionTime * 1000) } : {}),
          }),
          countLine({
            id: 'total',
            figureKey: 'total',
            icon: 'plug',
            title: 'In total',
            value: kwh(r.totalEnergy),
          }),
        ],
      }),
    }),
    notices,
    tabs: [],
    facts: [
      ...(r.model ? [line(`${clip(r.model, 40)} **${clip(r.firmware, 20)}**`)] : []),
      line(`**${clip(r.statusText, 60)}**`),
    ],
    // Its state is the badge, a fault too: with the fault check off the page doesn't say “Running fine” over it.
    status: { status: 'ok' as const, badge: clip(r.statusText, 40) },
    // A fault is said whether or not its notice is watched; welded contacts with what to do.
    verdict:
      r.status === EVCS_WELDED
        ? 'The charging station reports welded contacts. Don’t use it and call your installer.'
        : EVCS_EARTH.has(r.status)
          ? 'The charging station reports an earth fault. Don’t use it and call your installer.'
          : EVCS_FAULTS.has(r.status)
            ? `The charging station reports a fault: ${r.statusText.toLowerCase()}.`
            : r.charging && r.power > 0
              ? `Charging the car at ${watts(r.power)}: ${kwh(r.sessionEnergy)} so far.`
              : `The charging station is fine: ${r.statusText.toLowerCase()}.`,
    actions: [],
    readAt: read.readAt,
    refreshS: 15,
    suggestions: ['How much did I charge this week?', 'When does the car charge?'],
  };
}

export function evcsUnavailableView(message: string): KindView {
  return {
    ...slotPanels({
      more: [
        {
          kind: 'text',
          id: 'not-answering',
          title: 'The charging station isn’t answering',
          body: clip(message, 1000),
        },
      ],
    }),
    notices: [],
    tabs: [],
    facts: [],
    actions: [],
    readAt: null,
    suggestions: [],
    problem: clip(message, 200),
  };
}

/* The action -------------------------------------------------------------------------------------------------------- */

/** The setting a press means and its value, checked against the station's limits in plain words. */
/** An Undo's target names the station it was made on: `current~HQ2207ABCDE`. */
function evcsTarget(target: unknown): { setting: string; station?: string } | null {
  if (typeof target !== 'string') return null;
  const at = target.indexOf('~');
  return at < 0 ? { setting: target } : { setting: target.slice(0, at), station: target.slice(at + 1) };
}

export function planEvcs(
  r: EvcsReading,
  target: unknown,
  value: unknown,
): { setting: EvcsSetting; value: EvcsValue } {
  const t = evcsTarget(target);
  if (!t || !(EVCS_SETTINGS as readonly string[]).includes(t.setting)) throw badRequest('Say which setting.');
  const setting = t.setting as EvcsSetting;
  if (setting === 'mode') {
    if (typeof value !== 'string' || !(EVCS_MODES as readonly string[]).includes(value))
      throw badRequest('Choose manual, auto or scheduled.');
    return { setting, value: value as EvcsValue };
  }
  if (setting === 'current') {
    // Auto and Scheduled set their own current: only Manual mode's can be changed.
    if (r.mode !== 'manual') throw new VictronError('refused', STATION_MANUAL_TEXT);
    const n = typeof value === 'number' ? value : Number.NaN;
    if (!Number.isInteger(n) || n < minOf(r) || n > r.maxCurrent)
      throw badRequest(`Choose a current from ${minOf(r)} to ${r.maxCurrent} A.`);
    return { setting, value: n };
  }
  if (typeof value !== 'boolean') throw badRequest('It is on or off.');
  return { setting, value };
}

export function evcsResult(change: EvcsChange) {
  const phrase = evcsPhrase(change.setting, change.value) ?? `change the ${change.setting}`;
  const title = clip(pastTense(phrase), 200);
  const detail = change.before === null ? undefined : evcsValueWords(change.setting, change.before);
  if (!change.taken)
    return {
      message: clip(
        `Whombat asked ${WHAT} to ${phrase}, but it hasn’t shown the change yet. Look again in a moment.`,
        300,
      ),
      // Done recently keeps what was asked, not a change the station never showed.
      title: clip(`Asked ${WHAT} to ${phrase}`, 200),
      uncertain: true as const,
      ...(detail ? { detail } : {}),
    };
  // Undo puts it back only on this station (known by its serial), while it still shows what the change left.
  const undo =
    change.serial !== '' &&
    change.undoable &&
    change.before !== null &&
    change.after !== null &&
    change.before !== change.after
      ? {
          target: `${change.setting}~${change.serial}`,
          value: change.before,
          expect: change.after,
        }
      : undefined;
  const stopping = change.setting === 'charging' && change.value === false ? ` ${EV_STOPPING_NOTE}` : '';
  return { message: `${title}.${stopping}`, title, ...(detail ? { detail } : {}), ...(undo ? { undo } : {}) };
}

const evcsSet: KindAction = async ({ services, row }, { target, value, expect }) => {
  if (value === undefined) throw badRequest('Say what to set it to.');
  try {
    return await withModbus(
      services,
      row,
      { ...SESSION, effect: 'things.action', writes: true },
      async (link) => {
        const before = await readEvcs(link);
        // Welded contacts may still carry power, an earth fault can make it unsafe: never “already off”, nothing changed.
        const unsafe = chargerUnsafe(before.status);
        if (unsafe) throw new VictronError('refused', unsafe);
        const plan = planEvcs(before, target, value);
        // A press from a page that showed another station is left alone, “already so” too.
        const station = evcsTarget(target)?.station;
        if (station !== undefined && station !== before.serial)
          throw new VictronError('refused', OTHER_STATION);
        // Already so only as the station says it just now: it may have been changed from its own app meanwhile.
        const now = await stationNow(link, plan.setting);
        if (expect === undefined && now === plan.value)
          return {
            // Off but still drawing for a moment: a second Stop says it is stopping, not that it stopped.
            message: `It is already ${evcsValueWords(plan.setting, plan.value).toLowerCase()}.${
              plan.setting === 'charging' && plan.value === false && before.power > 0
                ? ` ${EV_STOPPING_NOTE}`
                : ''
            }`,
            title: clip(pastTense(evcsPhrase(plan.setting, plan.value) ?? 'change it'), 200),
            unchanged: true,
          };
        return evcsResult(
          await setEvcs(link, plan.setting, plan.value, {
            ...(expect !== undefined ? { expect } : {}),
            ...(station !== undefined ? { station } : {}),
          }),
        );
      },
    );
  } catch (err) {
    throw victronApiError(err, WHAT);
  } finally {
    forgetConnectionReads(services, row.id);
  }
};

export function describeEvcs(input: KindActionInput): KindActionWords | null {
  const t = evcsTarget(input.target);
  if (!t || input.value === undefined) return null;
  const phrase = evcsPhrase(t.setting, input.value);
  return phrase ? { title: clip(cap(phrase), 120), lines: [] } : null;
}

const problemText = (err: unknown) =>
  err instanceof VictronError ? err.message : 'Whombat couldn’t reach the charging station just now.';

export const EVCS_KIND: KindModule = {
  checks: EVCS_CHECKS,
  asksFirst: 'every change asks first',
  actions: { [SET]: evcsSet },
  describe: async (_ctx, action, input) => (action === SET ? describeEvcs(input) : null),
  prefetch: (services, row, now) => latestRead(services, keyOf(row), row, () => loadEvcs(services, row, now)),
  page: async ({ services, row, now }) => {
    const read = await latestRead(services, keyOf(row), row, () => loadEvcs(services, row, now), {
      ttlMs: PAGE_TTL_MS,
    });
    if (!read.ok) return { ...evcsUnavailableView(problemText(read.error)), refreshing: read.refreshing };
    return { ...evcsView(read.value, { row }), refreshing: read.refreshing };
  },
  seen: async (services, row, now) => {
    const { reading: r } = await cachedRead(services, keyOf(row), row, () => loadEvcs(services, row, now));
    return {
      glance: {
        facts: [
          { label: 'Status', value: clip(r.statusText, 40) },
          { label: 'Power', value: watts(r.power) },
          { label: 'Session', value: kwh(r.sessionEnergy) },
        ],
        line: clip(r.statusText, 120),
      },
      points: { ev_w: r.power, session_kwh: r.sessionEnergy },
      notices: evcsNotices(r),
    };
  },
  unanswered: async () => 'Check that the charging station is on and its Modbus TCP server is turned on.',
};
