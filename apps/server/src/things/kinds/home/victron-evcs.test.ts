import { ThingPageNotice, ThingPagePanel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { CatalogConnectionRow } from '../../../connections/types';
import { localizePhrase } from '../../../i18n/phrases';
import { GENERATOR_REMOTE_OFF_TEXT } from '../../../victron/controls';
import type { EvcsReading } from '../../../victron/evcs';
import type { EvcsWeb } from '../../../victron/evcs-web';
import { slotProblems } from '../slots';
import {
  describeEvcs,
  EVCS_CHECKS,
  evcsControls,
  evcsNotices,
  evcsResult,
  evcsTracked,
  evcsView,
  evcsWebNotices,
  planEvcs,
} from './victron-evcs';

const NOW = new Date('2026-12-02T12:00:00Z');
const ROW = {
  access: 'manage',
  label: 'Charger',
  catalogId: 'victron_evcs',
  fields: {},
} as unknown as CatalogConnectionRow;
const LOOK = { ...ROW, access: 'read' } as CatalogConnectionRow;

const reading = (over: Partial<EvcsReading> = {}): EvcsReading => ({
  model: 'EVCS 32A NS V2',
  productId: 0xc027,
  serial: 'HQ0000EXAMPLE',
  firmware: '1.30',
  name: 'Driveway',
  mode: 'auto',
  charging: true,
  status: 2,
  statusText: 'Charging',
  power: 7400,
  phases: [2460, 2470, 2470],
  setCurrent: 16,
  maxCurrent: 32,
  minCurrent: 6,
  current: 10.7,
  sessionTime: 5400,
  sessionEnergy: 11.24,
  sessionCost: 0,
  totalEnergy: 1834.5,
  position: 'output',
  autostart: true,
  display: null,
  ...over,
});

describe('the charging station’s page', () => {
  it('is in slots with its controls and what it does now', () => {
    const view = evcsView({ reading: reading(), readAt: NOW }, { row: ROW });
    expect(slotProblems(view)).toEqual([]);
    for (const p of view.panels) ThingPagePanel.parse(p);
    const inv = view.panels.find((p) => p.id === 'charging-now');
    expect(inv?.kind === 'list' && inv.items.map((i) => i.figure?.value)).toEqual([
      '7.4 kW',
      '11.2 kWh',
      '1,835 kWh',
    ]);
    expect(view.verdict).toContain('7.4 kW');
    // Auto follows the station's own rules: nothing promises charging on solar alone.
    expect(view.suggestions?.some((q) => /solar|sun/i.test(q))).toBe(false);
  });

  it('offers charging, the other modes, the current within the station’s limits and autostart', () => {
    const controls = evcsControls(reading(), { row: ROW });
    expect(controls.map((c) => c.id)).toEqual(['charging', 'mode', 'current', 'autostart']);
    expect(controls[0]?.toggle).toMatchObject({ value: false, label: 'Stop', allowed: true });
    expect(controls[1]?.buttons?.map((b) => b.value)).toEqual(['manual', 'scheduled']);
    // Auto sets its own current: the tile says it is Manual mode's.
    expect(controls[2]?.stepper).toBeUndefined();
    expect(controls[2]?.state).toMatch(/Only in Manual mode/);
    expect(localizePhrase(controls[2]?.state ?? '', 'nl')).toMatch(/handmatige modus/);
    const manual = evcsControls(reading({ mode: 'manual' }), { row: ROW });
    expect(manual[2]?.stepper).toMatchObject({ value: 16, min: 6, max: 32, step: 1 });
    expect(() => planEvcs(reading(), 'current', 20)).toThrow(/Manual/);
    expect(evcsControls(reading(), { row: LOOK }).every((c) => c.toggle?.allowed !== true)).toBe(true);
  });

  it('raises a fault at the station, watched from the start', () => {
    expect(evcsNotices(reading())).toEqual([]);
    const fault = evcsNotices(reading({ status: 11, statusText: 'Earth leakage', charging: false }));
    expect(fault.map((n) => [n.check, n.tone])).toEqual([['victron_evcs.fault', 'bad']]);
    for (const n of fault) ThingPageNotice.parse(n);
    expect(EVCS_CHECKS.map((c) => [c.check, c.startsOn])).toEqual([
      ['victron_evcs.fault', true],
      ['victron_evcs.firmware', false],
      ['victron_evcs.wifi', false],
      ['victron_evcs.restart', false],
    ]);
    // A Dutch reader gets it in Dutch, the fault's own name too.
    expect(localizePhrase(fault[0]?.title ?? '', 'nl')).toBe('Het laadstation meldt: Aardlek');
    const hot = evcsNotices(reading({ status: 14, statusText: 'Too hot', charging: false }))[0];
    expect(localizePhrase(hot?.detail ?? '', 'nl')).toMatch(/^Het is gestopt met laden/);
    // An earth fault can make it unsafe to touch: never told to try the cable and the car, only to call an installer.
    for (const n of [
      fault[0],
      evcsNotices(reading({ status: 8, statusText: 'Ground fault', charging: false }))[0],
    ]) {
      expect(n?.detail).toMatch(/Don’t use it/);
      expect(n?.detail).not.toMatch(/Check the cable/);
      expect(localizePhrase(n?.detail ?? '', 'nl')).toMatch(/installateur/);
    }
    // Nothing on it is offered or changed meanwhile.
    const earth = reading({ status: 11, statusText: 'Earth leakage', charging: false });
    expect(evcsControls(earth, { row: ROW }).every((c) => c.toggle?.allowed !== true)).toBe(true);
    expect(evcsView({ reading: earth, readAt: NOW }, { row: ROW }).verdict).toMatch(
      /earth fault\. Don’t use it/,
    );
    // Remote start may be off for service: never told to turn it on, only to check why.
    expect(GENERATOR_REMOTE_OFF_TEXT).toMatch(/check why/);
    expect(GENERATOR_REMOTE_OFF_TEXT).not.toMatch(/turn remote start on/);
    expect(localizePhrase(GENERATOR_REMOTE_OFF_TEXT, 'nl')).toMatch(/kijk eerst waarom/);
    // Welded contacts may not open: it isn't said to have stopped, and only an installer looks.
    const welded = evcsNotices(reading({ status: 9, statusText: 'Welded contacts', charging: false }))[0];
    expect(welded?.detail).toMatch(/installer/);
    expect(welded?.detail).not.toMatch(/stopped charging|Check the cable/);
    expect(localizePhrase(welded?.detail ?? '', 'nl')).toMatch(/installateur/);
  });

  it('says a fault at the top of the page even when nobody watches it', () => {
    const page = (status: number, statusText: string) =>
      evcsView(
        { reading: reading({ status, statusText, charging: false }), readAt: new Date(0) },
        { row: ROW },
      );
    const welded = page(9, 'Welded contacts').verdict ?? '';
    expect(welded).toMatch(/Don’t use it/);
    expect(welded).not.toMatch(/fine/);
    // Its state is the badge, so the page doesn't say “Running fine” over a fault with its check off.
    expect(page(9, 'Welded contacts').status).toEqual({ status: 'ok', badge: 'Welded contacts' });
    // Nothing is offered to change while the contacts may be stuck, and each tile says why.
    const tiles = evcsControls(reading({ status: 9, statusText: 'Welded contacts' }), { row: ROW });
    expect(tiles.every((t) => !t.toggle && !t.buttons && !t.stepper)).toBe(true);
    expect(tiles[0]?.state).toMatch(/call your installer/);
    expect(localizePhrase(tiles[0]?.state ?? '', 'nl')).toMatch(/bel je installateur/);
    expect(localizePhrase(welded, 'nl')).toMatch(/Gebruik hem niet/);
    expect(page(14, 'Overheating').verdict).toMatch(/reports a fault: overheating/);
    expect(page(1, 'Connected').verdict).toMatch(/fine/);
  });

  it('binds each press to the station the page shows, and offers none without its serial', () => {
    const targets = evcsControls(reading(), { row: ROW }).flatMap((c) => [
      c.toggle?.target,
      ...(c.buttons ?? []).map((b) => b.target),
      c.stepper?.button.target,
    ]);
    const serial = reading().serial;
    expect(serial).not.toBe('');
    expect(targets.filter(Boolean).every((t) => t?.endsWith(`~${serial}`))).toBe(true);
    const unknown = evcsControls(reading({ serial: '' }), { row: ROW });
    expect(unknown.every((t) => !t.toggle && !t.buttons && !t.stepper)).toBe(true);
    expect(localizePhrase(unknown[0]?.state ?? '', 'nl')).toMatch(/Kijk zo nog eens/);
  });

  it('offers no current to a station that doesn’t say its lowest one now', () => {
    const current = evcsControls(reading({ mode: 'manual', minUnknown: true }), { row: ROW }).find(
      (c) => c.id === 'current',
    );
    expect(current?.stepper).toBeUndefined();
    expect(current?.state).toMatch(/Lowest current not known/);
    expect(localizePhrase(current?.state ?? '', 'nl')).toMatch(/Laagste stroom onbekend/);
  });

  it('checks a press against the station in plain words', () => {
    expect(planEvcs(reading({ mode: 'manual' }), 'current', 20)).toEqual({ setting: 'current', value: 20 });
    expect(planEvcs(reading(), 'charging', false)).toEqual({ setting: 'charging', value: false });
    expect(() => planEvcs(reading({ mode: 'manual' }), 'current', 40)).toThrow('from 6 to 32 A');
    expect(() => planEvcs(reading(), 'mode', 'turbo')).toThrow('manual, auto or scheduled');
    expect(() => planEvcs(reading(), 'serial', 'x')).toThrow('Say which setting');
  });

  it('records a change with its Undo, and an unconfirmed one as uncertain', () => {
    expect(
      evcsResult({
        setting: 'current',
        serial: 'HQ2101ABCDE',
        before: 16,
        value: 20,
        after: 20,
        taken: true,
        undoable: true,
      }),
    ).toMatchObject({
      title: 'Set the manual charging current to 20 A',
      undo: { target: 'current~HQ2101ABCDE', value: 16, expect: 20 },
    });
    // A current the station no longer takes isn't put back.
    expect(
      'undo' in
        evcsResult({
          setting: 'current',
          serial: 'HQ2101ABCDE',
          before: 16,
          value: 8,
          after: 8,
          taken: true,
          undoable: false,
        }),
    ).toBe(false);
    expect(planEvcs(reading({ mode: 'manual' }), 'current~HQ2101ABCDE', 16)).toEqual({
      setting: 'current',
      value: 16,
    });
    expect(
      evcsResult({
        setting: 'charging',
        serial: '',
        before: true,
        value: false,
        after: true,
        taken: false,
        undoable: true,
      }),
    ).toMatchObject({
      uncertain: true,
    });
    expect(describeEvcs({ target: 'charging', value: false })?.title).toBe('Turn car charging off');
    // Switched off, it lowers its current and opens its contactor a moment later: never said as stopped at once.
    const off = evcsResult({
      setting: 'charging',
      serial: 'HQ0000EXAMPLE',
      before: true,
      value: false,
      after: false,
      taken: true,
      undoable: true,
    });
    expect(off.message).toMatch(/few more seconds/);
  });

  it('shows charging switched off but still drawing power as stopping', () => {
    const tile = (over: Partial<EvcsReading>) => evcsControls(reading(over), { row: ROW })[0]?.state;
    expect(tile({})).toBe('On');
    expect(tile({ charging: false, power: 2300 })).toBe('Stopping');
    expect(tile({ charging: false, power: 0 })).toBe('Off');
  });
});

describe('what the station’s own page adds', () => {
  const ZONE = 'Europe/Amsterdam';
  const READ_AT = new Date('2026-12-08T19:25:00Z');
  const web = (over: Partial<EvcsWeb> = {}): EvcsWeb => ({
    firmware: '2.05',
    available: '2.10',
    updating: false,
    wifiDbm: -73,
    // Up since 19:18 UTC, 20:18 in Amsterdam.
    uptimeS: 7 * 60,
    ...over,
  });
  const ctx = { readAt: READ_AT, now: READ_AT, timeZone: ZONE, pageUrl: 'http://192.168.1.60/' };

  it('says firmware is ready, with the version as what an Ignore waits past and a way to the station’s page', () => {
    const lines = evcsWebNotices(reading({ firmware: '2.05' }), web(), ctx);
    for (const n of lines) ThingPageNotice.parse(n);
    const fw = lines.find((n) => n.check === 'victron_evcs.firmware');
    expect(fw).toMatchObject({ nature: 'fyi', episode: '2.10', ignore: { lifts: 'newer' } });
    expect(fw?.title).toContain('2.10');
    expect(fw?.detail).toContain('2.05');
    expect(fw?.link).toEqual({ kind: 'url', label: 'Open its page', url: 'http://192.168.1.60/' });
    expect(localizePhrase(fw?.title ?? '', 'nl')).toContain('2.10');
    expect(localizePhrase(fw?.title ?? '', 'nl')).not.toBe(fw?.title);
    // Nothing to install, or an update under way: no line.
    expect(evcsWebNotices(reading(), web({ available: null }), ctx).map((n) => n.check)).not.toContain(
      'victron_evcs.firmware',
    );
    expect(evcsWebNotices(reading(), web({ updating: true }), ctx)).toEqual([]);
    expect(evcsWebNotices(reading(), null, ctx)).toEqual([]);
  });

  it('says a weak signal after two reads, and a restart in the last day with its time', () => {
    expect(evcsWebNotices(reading(), web(), ctx).map((n) => n.check)).not.toContain('victron_evcs.wifi');
    const weak = evcsWebNotices(reading(), web({ wifiDbm: -82 }), ctx).find(
      (n) => n.check === 'victron_evcs.wifi',
    );
    expect(weak).toMatchObject({ confirm: 2, ignore: { lifts: 'fixed' } });
    expect(weak?.detail).toContain('-82 dBm');
    expect(localizePhrase(weak?.title ?? '', 'nl')).not.toBe(weak?.title);
    const restart = evcsWebNotices(reading(), web(), ctx).find((n) => n.check === 'victron_evcs.restart');
    expect(restart?.detail).toContain('20:18');
    expect(restart?.ignore?.lifts).toBe('newer');
    // The same start read a few seconds apart is the same restart.
    const later = evcsWebNotices(reading(), web({ uptimeS: 7 * 60 + 303 }), {
      ...ctx,
      readAt: new Date(READ_AT.getTime() + 300_000),
    }).find((n) => n.check === 'victron_evcs.restart');
    expect(later?.episode).toBe(restart?.episode);
    expect(evcsWebNotices(reading(), web({ uptimeS: 2 * 86_400 }), ctx).map((n) => n.check)).not.toContain(
      'victron_evcs.restart',
    );
  });

  it('shows the station, its signal and power over time and the sessions per month on the page', () => {
    const view = evcsView(
      { reading: reading({ firmware: '2.05' }), web: web(), readAt: READ_AT },
      { row: ROW },
      {
        now: READ_AT,
        timeZone: ZONE,
        sessions: [
          {
            startedAt: new Date('2026-12-08T16:00:00Z'),
            seenAt: READ_AT,
            endedAt: null,
            energyKwh: 11.24,
            chargingS: 5400,
          },
          {
            startedAt: new Date('2026-11-20T07:00:00Z'),
            seenAt: new Date('2026-11-20T09:00:00Z'),
            endedAt: new Date('2026-11-20T09:05:00Z'),
            energyKwh: 20,
            chargingS: 7500,
          },
        ],
      },
    );
    expect(slotProblems(view)).toEqual([]);
    for (const p of view.panels) ThingPagePanel.parse(p);
    const station = view.panels.find((p) => p.id === 'station');
    expect(station?.kind === 'facts' && station.items.map((i) => [i.label, i.value])).toEqual([
      ['Model', 'EVCS 32A NS V2'],
      ['Firmware', '2.05 · 2.10 is ready'],
      ['Wi-Fi', 'Fair · -73 dBm'],
      ['Running since', 'Today 20:18'],
      ['Serial', 'HQ0000EXAMPLE'],
    ]);
    const months = view.panels.find((p) => p.id === 'months');
    expect(months?.kind === 'chart' && months.series[0]?.values.slice(-2)).toEqual([20, 11.24]);
    expect(months?.kind === 'chart' && months.figure?.value).toBe('11.2 kWh');
    const sessions = view.panels.find((p) => p.id === 'sessions');
    expect(sessions?.kind === 'table' && sessions.rows.map((r) => r.cells.charged?.text)).toEqual([
      '1 h 30 min',
      '2 h 5 min',
    ]);
    expect(view.facts.some((f) => f.some((part) => part.text === 'Firmware 2.10 is ready'))).toBe(true);
    // A Dutch reader gets the station's facts and the sessions in Dutch.
    expect(localizePhrase('Firmware 2.10 is ready', 'nl')).toBe('Firmware 2.10 staat klaar');
    expect(localizePhrase('2.05 · 2.10 is ready', 'nl')).toBe('2.05 · 2.10 staat klaar');
    expect(localizePhrase('Fair · -73 dBm', 'nl')).toBe('Redelijk · -73 dBm');
    expect(localizePhrase('this month · 1 session', 'nl')).toBe('deze maand · 1 sessie');
    // Before the first session nothing is shown for them.
    const none = evcsView(
      { reading: reading(), web: web(), readAt: READ_AT },
      { row: ROW },
      { now: READ_AT, timeZone: ZONE, sessions: [] },
    );
    expect(none.panels.map((p) => p.id)).not.toContain('sessions');
  });

  it('keeps the station’s firmware for What changed by its name', () => {
    expect(evcsTracked(reading({ firmware: '2.10' }))).toEqual({ firmware: { Driveway: '2.10' } });
    expect(evcsTracked(reading({ name: '', firmware: '2.10' }))).toEqual({
      firmware: { 'EVCS 32A NS V2': '2.10' },
    });
  });
});
