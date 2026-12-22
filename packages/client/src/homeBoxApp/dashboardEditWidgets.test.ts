import type { DeviceRow } from '@whombat/home-api';
import { type DashboardSection, DashboardsSaveInput, DashboardView } from '@whombat/home-api/v2';
import { DASHBOARD_WHOLE_VIEW } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  DASH_KINDS,
  DASH_SHOW_WHEN,
  type DashDraft,
  type DashPickValue,
  dashDraftNew,
  dashDraftOf,
  dashDraftSave,
  dashDraftValid,
  dashEdit,
  dashGaugeRange,
  dashIsLayoutKind,
  dashIsWidgetKind,
  dashItemFixed,
  dashItems,
  dashKindsFor,
  dashPickFits,
  dashPickGroups,
  dashPickValues,
  dashSectionOf,
} from './dashboardEdit';
import { dashboardLibrary, dashPreviewData, previewSection } from './dashboardPreview';
import { DASH_WIDGET_KINDS, dashSections, homeDashboardWords } from './dashboards';

const V238 = { major: 2, minor: 38 };
const V237 = { major: 2, minor: 37 };
const saved = DashboardView.parse(DASHBOARD_WHOLE_VIEW);

const pick = (over: Partial<DashPickValue>): DashPickValue => ({
  value: 'bath-sensor.temperature',
  name: 'Bathroom · Temperature',
  device: 'bath-sensor',
  deviceName: 'Bathroom sensor',
  deviceKind: 'sensor',
  room: 'bath',
  roomName: 'Bathroom',
  reading: { kind: 'number', value: 21.5, unit: '°C' },
  writable: false,
  range: null,
  ...over,
});
const temp = pick({});
const humidity = pick({
  value: 'bath-sensor.humidity',
  name: 'Bathroom · Humidity',
  reading: { kind: 'number', value: 64, unit: '%' },
});
const fan = pick({
  value: 'bath-fan.speed',
  name: 'Bathroom fan',
  device: 'bath-fan',
  deviceName: 'Bathroom fan',
  deviceKind: 'ventilation',
  reading: { kind: 'number', value: 40, unit: '%' },
  writable: true,
  range: { kind: 'number', unit: '%', min: 0, max: 100 },
});
const window = pick({
  value: 'kitchen-window.open',
  name: 'Kitchen window',
  device: 'kitchen-window',
  deviceName: 'Kitchen window',
  deviceKind: 'contact',
  room: 'kitchen',
  roomName: 'Kitchen',
  reading: { kind: 'open', open: true },
});
const gate = pick({
  value: 'gate.open',
  name: 'Gate',
  device: 'gate',
  deviceName: 'Gate',
  deviceKind: 'power',
  reading: { kind: 'open', open: false },
  writable: true,
  range: { kind: 'open' },
});
const power = pick({ value: 'meter.power', reading: { kind: 'number', value: 640, unit: 'W' } });
const kitchenTemp = pick({ value: 'kitchen.temperature', device: 'kitchen', room: 'kitchen' });

const added = (draft: DashDraft, section: DashboardSection) => {
  const next = dashEdit(draft, { type: 'sectionAdd', section });
  return { next, at: (next.pages[next.page]?.sections.length ?? 0) - 1 };
};
const sectionAt = (draft: DashDraft, at: number) => draft.pages[draft.page]?.sections[at];

describe('the 2.38 widgets in the editor', () => {
  it('offers every new kind, with Show when, only to a Home box at 2.38', () => {
    const before = dashDraftNew('Mine', 'Home', false, V237);
    const now = dashDraftNew('Mine', 'Home', false, V238);
    expect(before.widgets).toBe(false);
    expect(now.widgets).toBe(true);
    expect(dashKindsFor(before).some(dashIsWidgetKind)).toBe(false);
    expect(dashKindsFor(now)).toEqual(DASH_KINDS.filter((k) => !dashIsLayoutKind(k) && k !== 'access'));
    expect(DASH_KINDS.filter(dashIsWidgetKind)).toEqual([...DASH_WIDGET_KINDS]);
    // Nothing of 2.38 gets into a draft for an older Home box.
    expect(dashEdit(before, { type: 'sectionAdd', section: { kind: 'favourites' } })).toBe(before);
    expect(dashEdit(before, { type: 'sectionShowWhen', index: 0, when: 'lights_on' })).toBe(before);
    const old = dashEdit(before, { type: 'sectionAdd', section: { kind: 'people', showWhen: 'playing' } });
    expect(old.pages[0]?.sections.at(-1)).toEqual({ kind: 'people' });
    // A draft that has them anyway isn't saved to it.
    const forced = { ...now, widgets: false };
    const { next } = added(now, { kind: 'favourites' });
    expect(dashDraftValid(next)).toBe(true);
    expect(dashDraftValid({ ...next, widgets: false })).toBe(false);
    expect(dashDraftValid(forced)).toBe(true);
  });

  it('adds every widget that names nothing straight away, and the save is valid', () => {
    let draft = dashDraftNew('Mine', 'Home', true, V238);
    for (const kind of DASH_WIDGET_KINDS) {
      const made = dashSectionOf(kind, {});
      if (!made) continue;
      draft = dashEdit(draft, { type: 'sectionAdd', ...made });
    }
    const kinds = draft.pages[0]?.sections.map((s) => s.kind);
    expect(kinds).toEqual([
      'greeting',
      'favourites',
      'health',
      'media',
      'activity',
      'camera',
      'holds',
      'weather',
      'alarm',
      'garden',
      'usage',
    ]);
    expect(dashDraftValid(draft)).toBe(true);
    expect(DashboardsSaveInput.safeParse(dashDraftSave(draft)).success).toBe(true);
  });

  it('picks open-or-closed contacts for Open now, never a gate’s command', () => {
    expect(dashPickFits('open_now', window)).toBe(true);
    expect(dashPickFits('open_now', gate)).toBe(false);
    expect(dashPickFits('open_now', { ...window, reading: null })).toBe(true);
    expect(dashPickFits('open_now', temp)).toBe(false);
    const made = dashSectionOf('open_now', { values: [window] });
    expect(made?.section).toEqual({ kind: 'open_now', contacts: ['kitchen-window.open'] });
    expect(made?.names['kitchen-window.open']).toBe('Kitchen window');
  });

  it('compares two to four readings in one unit, and keeps two', () => {
    expect(dashSectionOf('compare', { values: [temp] })).toBeNull();
    expect(dashSectionOf('compare', { values: [temp, power] })).toBeNull();
    const made = dashSectionOf('compare', { values: [temp, power, kitchenTemp] });
    expect(made?.section).toEqual({ kind: 'compare', values: [temp.value, kitchenTemp.value] });
    if (!made) throw new Error('no comparison');
    const { next, at } = added(dashDraftNew('Mine', 'Home', false, V238), made.section);
    const s = sectionAt(next, at);
    if (!s) throw new Error('not added');
    expect(dashItemFixed(s, 0)).toBe(true);
    expect(dashEdit(next, { type: 'itemRemove', section: at, item: 0 })).toBe(next);
    expect(dashDraftValid(next)).toBe(true);
    expect(dashDraftValid(next, { [temp.value]: '°C', [kitchenTemp.value]: 'W' })).toBe(false);
  });

  it('fills air from its picks or the same device, one of each, temperature and humidity kept', () => {
    expect(dashSectionOf('air', { values: [temp] })).toBeNull();
    const made = dashSectionOf('air', { values: [temp], deviceValues: [temp, humidity, fan] });
    expect(made?.section).toEqual({ kind: 'air', temperature: temp.value, humidity: humidity.value });
    const withFan = dashSectionOf('air', { values: [fan, humidity, temp] });
    expect(withFan?.section).toEqual({
      kind: 'air',
      temperature: temp.value,
      humidity: humidity.value,
      fan: fan.value,
    });
    if (!withFan) throw new Error('no air');
    const { next, at } = added(dashDraftNew('Mine', 'Home', false, V238), withFan.section);
    expect(dashEdit(next, { type: 'itemRemove', section: at, item: 0 })).toBe(next);
    const noFan = dashEdit(next, { type: 'itemRemove', section: at, item: 2 });
    expect(sectionAt(noFan, at)).toEqual({ kind: 'air', temperature: temp.value, humidity: humidity.value });
  });

  it('starts a gauge on a range that fits its reading, and keeps a range only low to high', () => {
    expect(dashGaugeRange(humidity)).toEqual({ min: 0, max: 100 });
    expect(dashGaugeRange(temp)).toEqual({ min: 0, max: 40 });
    expect(dashGaugeRange(power)).toEqual({ min: 0, max: 2000 });
    expect(dashGaugeRange(fan)).toEqual({ min: 0, max: 100 });
    const made = dashSectionOf('gauge', { values: [power] });
    if (!made) throw new Error('no gauge');
    const { next, at } = added(dashDraftNew('Mine', 'Home', false, V238), made.section);
    expect(dashEdit(next, { type: 'sectionRange', index: at, min: 5, max: 5 })).toBe(next);
    expect(dashEdit(next, { type: 'sectionRange', index: at, min: Number.NaN, max: 5 })).toBe(next);
    const ranged = dashEdit(next, { type: 'sectionRange', index: at, min: 100, max: 3000 });
    expect(sectionAt(ranged, at)).toMatchObject({ kind: 'gauge', min: 100, max: 3000 });
    // Picking the same reading again keeps the person's range; another starts its own.
    const again = dashEdit(ranged, { type: 'itemsAdd', section: at, from: made.section });
    expect(sectionAt(again, at)).toMatchObject({ min: 100, max: 3000 });
    const other = dashSectionOf('gauge', { values: [humidity] });
    if (!other) throw new Error('no gauge');
    expect(sectionAt(dashEdit(ranged, { type: 'itemsAdd', section: at, from: other.section }), at)).toEqual({
      kind: 'gauge',
      value: humidity.value,
      min: 0,
      max: 100,
    });
  });

  it('picks one light for its colour, by channel', () => {
    const row: DeviceRow = {
      id: 'lamp',
      name: 'Floor lamp',
      room: 'living',
      roomName: 'Living room',
      kind: 'light',
      maker: 'knx',
      where: '1/1/1',
      compare: 'matches',
      main: {
        id: 'lamp.on',
        name: 'Switch',
        since: null,
        compare: 'matches',
        reading: { kind: 'on', on: true },
        writable: true,
        range: { kind: 'on' },
      },
      more: [
        {
          id: 'lamp.level',
          name: 'Level',
          since: null,
          compare: 'matches',
          reading: { kind: 'number', value: 18, unit: '%' },
          writable: true,
          range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
        },
      ],
    };
    const values = dashPickValues([row]);
    expect(dashPickGroups('colour_light', values, '', 'No room')[0]?.values.map((v) => v.value)).toEqual([
      'lamp.on',
    ]);
    expect(dashSectionOf('colour_light', { values })?.section).toEqual({
      kind: 'colour_light',
      light: 'lamp.on',
    });
  });

  it('sets and clears Show when on old and new widgets, and keeps it when the picks change', () => {
    let draft = dashDraftOf(saved, 0, V238);
    expect(DASH_SHOW_WHEN).toEqual(['lights_on', 'playing', 'contact', 'health']);
    draft = dashEdit(draft, { type: 'sectionShowWhen', index: 0, when: 'health' });
    expect(draft.pages[0]?.sections[0]?.showWhen).toBe('health');
    expect(dashDraftValid(draft)).toBe(true);
    const cleared = dashEdit(draft, { type: 'sectionShowWhen', index: 0, when: null });
    expect(cleared.pages[0]?.sections[0]).not.toHaveProperty('showWhen');
    expect(dashEdit(cleared, { type: 'sectionShowWhen', index: 0, when: null })).toBe(cleared);
    const made = dashSectionOf('compare', { values: [temp, kitchenTemp] });
    if (!made) throw new Error('no comparison');
    let { next, at } = added(draft, made.section);
    next = dashEdit(next, { type: 'sectionShowWhen', index: at, when: 'contact' });
    next = dashEdit(next, { type: 'sectionTitle', index: at, title: 'Bedrooms' });
    const fewer = dashSectionOf('compare', { values: [kitchenTemp, temp] });
    if (!fewer) throw new Error('no comparison');
    next = dashEdit(next, { type: 'itemsAdd', section: at, from: fewer.section });
    expect(sectionAt(next, at)).toEqual({
      kind: 'compare',
      values: [kitchenTemp.value, temp.value],
      title: 'Bedrooms',
      showWhen: 'contact',
    });
  });

  it('lists the items of each new widget for its chips', () => {
    const draft = { ...dashDraftNew('Mine', 'Home', false, V238), names: { [temp.value]: 'Bath' } };
    expect(dashItems(draft, { kind: 'gauge', value: temp.value, min: 0, max: 40 }, '')).toEqual([
      { key: temp.value, name: 'Bath' },
    ]);
    expect(dashItems(draft, { kind: 'weather' }, '')).toEqual([]);
  });
});

describe('the 2.38 widgets in the preview', () => {
  const page = saved.dashboard.pages[0];
  if (!page) throw new Error('missing first page');
  const input = { page, view: saved, homeLights: null, o: { locale: 'en' } };

  it('projects every new kind as its own card, even when what it names is gone', () => {
    const view = previewSection(input, { kind: 'open_now', contacts: ['gone.open'], showWhen: 'contact' });
    expect(view).toEqual({
      key: '0-open_now',
      title: null,
      showWhen: 'contact',
      kind: 'widget',
      widget: { kind: 'open_now', contacts: ['gone.open'], showWhen: 'contact' },
    });
    const sections = dashSections({
      ...input,
      page: { ...page, sections: DASH_WIDGET_KINDS.map((kind) => ({ kind }) as DashboardSection) },
    });
    expect(sections.map((s) => s.kind === 'widget' && s.widget.kind)).toEqual([...DASH_WIDGET_KINDS]);
  });

  it('carries Show when on the older kinds too', () => {
    expect(previewSection(input, { kind: 'people', showWhen: 'lights_on' })).toMatchObject({
      kind: 'people',
      showWhen: 'lights_on',
    });
    expect(previewSection(input, { kind: 'people' })).not.toHaveProperty('showWhen');
  });

  it('lists the new kinds as needing a newer Home box below 2.38, and explains what a pick needs', () => {
    const w = homeDashboardWords('en');
    const older = dashboardLibrary(input, [], w, '', false);
    expect(older.filter((x) => x.newer).map((x) => x.kind)).toEqual([...DASH_WIDGET_KINDS]);
    expect(older.filter((x) => x.newer).every((x) => x.section === undefined)).toBe(true);
    const now = dashboardLibrary(input, [], w, '');
    expect(now.some((x) => x.newer)).toBe(false);
    expect(now.find((x) => x.kind === 'favourites')?.section).toMatchObject({ kind: 'widget' });
    expect(now.find((x) => x.kind === 'open_now')?.section).toBeUndefined();
    for (const kind of ['open_now', 'compare', 'air', 'colour_light', 'gauge'] as const)
      expect(w.edit.needs[kind]).toBeTruthy();
    expect(homeDashboardWords('nl').kinds.open_now.name).toBe('Nu open');
  });

  it('shows a fitting example of each picked widget from this home', () => {
    const w = homeDashboardWords('en');
    const library = dashboardLibrary(input, [temp, humidity, fan, kitchenTemp, window, gate], w, '');
    const of = (kind: string) => {
      const s = library.find((x) => x.kind === kind)?.section;
      return s?.kind === 'widget' ? s.widget : undefined;
    };
    expect(of('open_now')).toEqual({ kind: 'open_now', contacts: [window.value] });
    expect(of('compare')).toEqual({ kind: 'compare', values: [temp.value, kitchenTemp.value] });
    // The bathroom's own fan comes with its humidity.
    expect(of('air')).toEqual({
      kind: 'air',
      temperature: temp.value,
      humidity: humidity.value,
      fan: fan.value,
    });
    expect(of('gauge')).toMatchObject({ kind: 'gauge', min: 0, max: 100 });
  });

  it('says how fresh an unsaved pick is from its device’s health, and nothing without it', () => {
    const base: DeviceRow = {
      id: 'kitchen-window',
      name: 'Kitchen window',
      room: 'kitchen',
      roomName: 'Kitchen',
      kind: 'contact',
      maker: 'knx',
      where: '1/2/3',
      compare: 'matches',
      main: {
        id: 'kitchen-window.open',
        name: 'Open',
        since: null,
        compare: 'matches',
        reading: { kind: 'open', open: true },
      },
      more: [],
    };
    const seen = '2026-12-17T17:58:00Z';
    const healthy = dashPreviewData(
      saved,
      [{ ...base, health: { state: 'ok', since: seen, lastSeen: seen, battery: 80, reason: null } }],
      undefined,
      undefined,
    ).values.find((v) => v.value === 'kitchen-window.open');
    expect(healthy).toMatchObject({ observed: seen, fresh: true });
    const silent = dashPreviewData(
      saved,
      [
        {
          ...base,
          health: { state: 'not_responding', since: seen, lastSeen: null, battery: null, reason: null },
        },
      ],
      undefined,
      undefined,
    ).values.find((v) => v.value === 'kitchen-window.open');
    expect(silent?.fresh).toBe(false);
    expect(silent).not.toHaveProperty('observed');
    const unknown = dashPreviewData(saved, [base], undefined, undefined).values.find(
      (v) => v.value === 'kitchen-window.open',
    );
    expect(unknown).not.toHaveProperty('fresh');
  });
});
