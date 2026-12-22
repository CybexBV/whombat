import { type DashboardSection, DashboardsSaveInput } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  DASH_KINDS,
  type DashDraft,
  type DashPickValue,
  dashDraftNew,
  dashDraftSave,
  dashDraftValid,
  dashEdit,
  dashGroupOf,
  dashGroups,
  dashIsLayoutKind,
  dashItems,
  dashKindsFor,
  dashPageShowWhen,
  dashPickFits,
  dashPickKind,
  dashSectionOf,
  dashShowWhenFor,
  dashWidthOf,
  dashWidthsFor,
} from './dashboardEdit';
import { DASH_LAYOUT_KINDS } from './dashboards';

const V239 = { major: 2, minor: 39 };
const V238 = { major: 2, minor: 38 };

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
const humidity = pick({ value: 'bath-sensor.humidity', reading: { kind: 'number', value: 72, unit: '%' } });
const window = pick({
  value: 'kitchen-window.open',
  device: 'kitchen-window',
  deviceKind: 'contact',
  reading: { kind: 'open', open: true },
});
const lamp = pick({
  value: 'floor-lamp.on',
  device: 'floor-lamp',
  deviceName: 'Floor lamp',
  deviceKind: 'light',
  reading: { kind: 'on', on: true },
  writable: true,
  range: { kind: 'on' },
});
const oven = pick({
  value: 'oven.power',
  device: 'oven',
  reading: { kind: 'number', value: 1800, unit: 'W' },
});
const fridge = pick({
  value: 'fridge.power',
  device: 'fridge',
  reading: { kind: 'number', value: 90, unit: 'W' },
});

const page = (draft: DashDraft) => draft.pages[draft.page]?.sections ?? [];
const withSections = (sections: DashboardSection[], api = V239): DashDraft => {
  let draft = dashDraftNew('Mine', 'Home', false, api);
  draft = dashEdit(draft, { type: 'sectionRemove', index: 0 });
  for (const section of sections) draft = dashEdit(draft, { type: 'sectionAdd', section });
  return draft;
};

describe('the 2.39 layout in the editor', () => {
  it('offers the new kinds, widths and Show when choices only to a Home box at 2.39', () => {
    const before = dashDraftNew('Mine', 'Home', false, V238);
    const now = dashDraftNew('Mine', 'Home', false, V239);
    expect(dashKindsFor(before).some(dashIsLayoutKind)).toBe(false);
    expect(dashKindsFor(now)).toEqual(DASH_KINDS.filter((k) => k !== 'access'));
    expect(dashKindsFor(dashDraftNew('x', 'Home', false, { major: 2, minor: 55 }))).toEqual(DASH_KINDS);
    expect(DASH_KINDS.filter(dashIsLayoutKind)).toEqual([...DASH_LAYOUT_KINDS]);
    expect(dashShowWhenFor(before)).not.toContain('alerts');
    expect(dashShowWhenFor(now)).toEqual(expect.arrayContaining(['alerts', 'power', 'tile_on']));
    expect(dashEdit(before, { type: 'sectionAdd', section: { kind: 'clock' } })).toBe(before);
    expect(dashEdit(before, { type: 'sectionWidth', index: 0, width: 'full' })).toBe(before);
    expect(dashEdit(before, { type: 'sectionShowWhen', index: 0, when: 'tile_on' })).toBe(before);
    // A width or a 2.39 Show when on an older kind is dropped for an older Home box.
    const old = dashEdit(before, {
      type: 'sectionAdd',
      section: { kind: 'people', width: 'third', showWhen: 'power' },
    });
    expect(page(old).at(-1)).toEqual({ kind: 'people' });
    const draft = withSections([{ kind: 'timers', width: 'wide' }]);
    expect(dashDraftValid(draft)).toBe(true);
    expect(dashDraftValid({ ...draft, layout: false })).toBe(false);
  });

  it('offers rules for this page and clears one only when its last source goes', () => {
    let draft = withSections([
      { kind: 'calendar' },
      { kind: 'tile', value: lamp.value },
      { kind: 'tile', value: lamp.value },
    ]);
    expect(dashPageShowWhen(draft)).toContain('tile_on');
    expect(dashPageShowWhen(draft)).not.toContain('power');
    draft = dashEdit(draft, { type: 'sectionShowWhen', index: 0, when: 'tile_on' });
    draft = dashEdit(draft, { type: 'sectionRemove', index: 2 });
    expect(page(draft)[0]?.showWhen).toBe('tile_on');
    draft = dashEdit(draft, { type: 'sectionRemove', index: 1 });
    expect(page(draft)[0]?.showWhen).toBeUndefined();
    expect(dashPageShowWhen(draft)).not.toContain('tile_on');
  });

  it('adds the widgets that name nothing straight away and saves them', () => {
    let draft = dashDraftNew('Mine', 'Home', true, V239);
    for (const kind of DASH_LAYOUT_KINDS) {
      if (dashPickKind(kind) !== null) continue;
      const made = dashSectionOf(kind, {});
      if (made) draft = dashEdit(draft, { type: 'sectionAdd', ...made });
    }
    expect(page(draft).map((s) => s.kind)).toEqual([
      'greeting',
      'clock',
      'timeline',
      'calendar',
      'list',
      'timers',
    ]);
    expect(DashboardsSaveInput.safeParse(dashDraftSave(draft)).success).toBe(true);
  });

  it('makes a heading from its words and never takes its title away', () => {
    expect(dashPickKind('heading')).toBe('heading');
    expect(dashSectionOf('heading', { text: '  ' })).toBeNull();
    const made = dashSectionOf('heading', { text: ' Around the house ' });
    expect(made?.section).toEqual({ kind: 'heading', title: 'Around the house' });
    const draft = withSections([{ kind: 'heading', title: 'Around the house' }]);
    expect(dashEdit(draft, { type: 'sectionTitle', index: 0, title: '' })).toEqual(draft);
    expect(page(dashEdit(draft, { type: 'sectionTitle', index: 0, title: 'Upstairs' }))[0]).toEqual({
      kind: 'heading',
      title: 'Upstairs',
    });
    expect(dashWidthsFor('heading')).toEqual([]);
    expect(dashEdit(draft, { type: 'sectionWidth', index: 0, width: 'half' })).toBe(draft);
  });

  it('sets widths a kind takes, and knows each kind’s own', () => {
    const draft = withSections([{ kind: 'tile', value: lamp.value }, { kind: 'calendar' }]);
    expect(dashWidthOf(page(draft)[0] as DashboardSection)).toBe('small');
    expect(dashWidthOf(page(draft)[1] as DashboardSection)).toBe('half');
    expect(dashEdit(draft, { type: 'sectionWidth', index: 0, width: 'third' })).toBe(draft);
    expect(dashEdit(draft, { type: 'sectionWidth', index: 1, width: 'small' })).toBe(draft);
    const wide = dashEdit(draft, { type: 'sectionWidth', index: 1, width: 'wide' });
    expect(page(wide)[1]).toEqual({ kind: 'calendar', width: 'wide' });
    expect(page(dashEdit(wide, { type: 'sectionWidth', index: 1, width: null }))[1]).toEqual({
      kind: 'calendar',
    });
  });

  it('groups widgets under headings and moves one to the end of another section', () => {
    const draft = withSections([
      { kind: 'clock' },
      { kind: 'heading', title: 'Quick controls' },
      { kind: 'timers' },
      { kind: 'list' },
      { kind: 'heading', title: 'Today' },
      { kind: 'calendar' },
    ]);
    expect(dashGroups(page(draft))).toEqual([
      { heading: -1, title: null, members: [0] },
      { heading: 1, title: 'Quick controls', members: [2, 3] },
      { heading: 4, title: 'Today', members: [5] },
    ]);
    expect(dashGroupOf(page(draft), 3)).toBe(1);
    const down = dashEdit(draft, { type: 'sectionGroup', index: 0, heading: 4 });
    expect(page(down).map((s) => s.kind)).toEqual([
      'heading',
      'timers',
      'list',
      'heading',
      'calendar',
      'clock',
    ]);
    const up = dashEdit(draft, { type: 'sectionGroup', index: 5, heading: 1 });
    expect(page(up).map((s) => s.kind)).toEqual([
      'clock',
      'heading',
      'timers',
      'list',
      'calendar',
      'heading',
    ]);
    const top = dashEdit(draft, { type: 'sectionGroup', index: 3, heading: -1 });
    expect(page(top).map((s) => s.kind)).toEqual([
      'clock',
      'list',
      'heading',
      'timers',
      'heading',
      'calendar',
    ]);
    // Already there, a heading, or not a heading to go under: nothing changes.
    expect(dashEdit(draft, { type: 'sectionGroup', index: 2, heading: 1 })).toBe(draft);
    expect(dashEdit(draft, { type: 'sectionGroup', index: 1, heading: 4 })).toBe(draft);
    expect(dashEdit(draft, { type: 'sectionGroup', index: 0, heading: 2 })).toBe(draft);
  });

  it('makes a tile of one device and keeps its look when the device changes', () => {
    expect(dashPickFits('tile', lamp)).toBe(true);
    expect(dashPickFits('tile', window)).toBe(true);
    expect(dashPickFits('tile', temp)).toBe(false);
    const made = dashSectionOf('tile', { values: [lamp] });
    expect(made?.section).toEqual({ kind: 'tile', value: lamp.value, icon: 'lamp' });
    if (!made) throw new Error('no tile');
    let draft = withSections([made.section]);
    draft = dashEdit(draft, { type: 'sectionSet', index: 0, set: { tone: 'violet' } });
    draft = dashEdit(draft, { type: 'sectionSet', index: 0, set: { tap: 'details' } });
    draft = dashEdit(draft, { type: 'sectionSet', index: 0, set: { icon: 'sofa' } });
    expect(dashEdit(draft, { type: 'sectionSet', index: 0, set: { watts: 5 } })).toBe(draft);
    const other = dashSectionOf('tile', { values: [window] });
    if (!other) throw new Error('no tile');
    const control = withSections([{ kind: 'tile', value: lamp.value, tap: 'control' }]);
    expect(page(dashEdit(control, { type: 'itemsAdd', section: 0, from: other.section }))[0]).toMatchObject({
      value: window.value,
      tap: 'details',
    });
    const swapped = dashEdit(draft, { type: 'itemsAdd', section: 0, from: other.section });
    expect(page(swapped)[0]).toEqual({
      kind: 'tile',
      value: window.value,
      icon: 'sofa',
      tone: 'violet',
      tap: 'details',
    });
    expect(dashDraftValid(swapped)).toBe(true);
  });

  it('builds smart alerts from contacts and humidity, keeps one source and checks the limits', () => {
    expect(dashPickFits('alerts', window)).toBe(true);
    expect(dashPickFits('alerts', humidity)).toBe(true);
    expect(dashPickFits('alerts', temp)).toBe(false);
    expect(dashSectionOf('alerts', { values: [temp] })).toBeNull();
    const made = dashSectionOf('alerts', { values: [window, humidity] });
    expect(made?.section).toMatchObject({
      kind: 'alerts',
      contacts: [window.value],
      humidity: humidity.value,
    });
    if (!made) throw new Error('no alerts');
    const draft = withSections([made.section]);
    const s = page(draft)[0] as DashboardSection;
    expect(dashItems(draft, s, '').map((it) => it.key)).toEqual([window.value, humidity.value]);
    const limit = dashEdit(draft, { type: 'sectionSet', index: 0, set: { limit: 70 } });
    expect(page(limit)[0]).toMatchObject({ limit: 70 });
    expect(dashEdit(draft, { type: 'sectionSet', index: 0, set: { limit: 120 } })).toBe(draft);
    expect(dashEdit(draft, { type: 'sectionSet', index: 0, set: { minutes: 2.5 } })).toBe(draft);
    const noContact = dashEdit(draft, { type: 'itemRemove', section: 0, item: 0 });
    expect(page(noContact)[0]).not.toHaveProperty('contacts');
    expect(dashDraftValid(noContact)).toBe(true);
    // The last source goes, and the alert with it.
    expect(page(dashEdit(noContact, { type: 'itemRemove', section: 0, item: 0 }))).toEqual([]);
  });

  it('filters and splits power by devices in watts, with a limit and a room', () => {
    expect(dashPickFits('power_filter', oven)).toBe(true);
    expect(dashPickFits('distribution', temp)).toBe(false);
    expect(dashSectionOf('distribution', { values: [oven, temp, fridge] })?.section).toEqual({
      kind: 'distribution',
      values: [oven.value, fridge.value],
    });
    const made = dashSectionOf('power_filter', { values: [oven] });
    expect(made?.section).toMatchObject({ kind: 'power_filter', values: [oven.value], watts: 100 });
    if (!made) throw new Error('no filter');
    let draft = withSections([made.section]);
    draft = dashEdit(draft, { type: 'sectionSet', index: 0, set: { watts: 250 } });
    draft = dashEdit(draft, { type: 'sectionSet', index: 0, set: { room: 'kitchen' } });
    expect(page(draft)[0]).toMatchObject({ watts: 250, room: 'kitchen' });
    draft = dashEdit(draft, { type: 'sectionSet', index: 0, set: { room: null } });
    expect(page(draft)[0]).not.toHaveProperty('room');
    const more = dashSectionOf('power_filter', { values: [fridge] });
    if (!more) throw new Error('no filter');
    const both = dashEdit(draft, { type: 'itemsAdd', section: 0, from: more.section });
    expect(page(both)[0]).toMatchObject({ values: [oven.value, fridge.value], watts: 250 });
    expect(dashDraftValid(both)).toBe(true);
  });

  it('reads statistics of one number', () => {
    expect(dashPickFits('statistics', temp)).toBe(true);
    expect(dashPickFits('statistics', window)).toBe(false);
    expect(dashSectionOf('statistics', { values: [temp] })?.section).toEqual({
      kind: 'statistics',
      value: temp.value,
    });
  });

  it('switches a clock between 24 and 12 hours', () => {
    const draft = withSections([{ kind: 'clock' }]);
    expect(page(dashEdit(draft, { type: 'sectionSet', index: 0, set: { hour12: true } }))[0]).toEqual({
      kind: 'clock',
      hour12: true,
    });
  });
});
