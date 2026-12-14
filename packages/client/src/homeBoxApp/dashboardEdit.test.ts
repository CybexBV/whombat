import type { DeviceRow } from '@whombat/home-api';
import {
  DASHBOARD_PAGES_MAX,
  DASHBOARD_WHOLE_PAGES_MAX,
  DashboardsSaveInput,
  DashboardView,
} from '@whombat/home-api/v2';
import { DASHBOARD_CALL_EXAMPLES, DASHBOARD_WHOLE_VIEW } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  type DashDraft,
  type DashPickValue,
  dashDraftNew,
  dashDraftOf,
  dashDraftSave,
  dashDraftValid,
  dashEdit,
  dashItems,
  dashKindMax,
  dashNames,
  dashPageKey,
  dashPickFound,
  dashPickGroups,
  dashPickValues,
  dashSectionOf,
} from './dashboardEdit';
import { FAKE_TWO_CHANNEL_DASHBOARD as twoChannels } from './fake';

const view = DashboardView.parse(DASHBOARD_WHOLE_VIEW);
const keys = (d: DashDraft) => d.pages.map((p) => p.key);

const pick = (over: Partial<DashPickValue>): DashPickValue => ({
  value: 'kitchen-thermostat.temperature',
  name: 'Temperature',
  device: 'kitchen-thermostat',
  deviceName: 'Kitchen thermostat',
  deviceKind: 'climate',
  room: 'kitchen',
  roomName: 'Kitchen',
  reading: { kind: 'number', value: 21.8, unit: '°C' },
  writable: false,
  range: { kind: 'number', unit: '°C' },
  ...over,
});

describe('editing a dashboard', () => {
  it('saves the whole dashboard with the revision it was opened at', () => {
    const draft = dashDraftOf(view);
    const save = DashboardsSaveInput.parse(dashDraftSave(draft));
    expect(save.revision).toBe(view.dashboard.revision);
    expect(save.dashboard.id).toBe(view.dashboard.id);
    expect(dashDraftSave(dashDraftNew('Mine', 'Home', false)).revision).toBeUndefined();
    expect(dashDraftValid(dashDraftNew('Mine', 'Home', false))).toBe(true);
  });

  it('moves and removes pages, and a removed page’s links go with it', () => {
    let draft = dashDraftOf(view);
    draft = dashEdit(draft, { type: 'pageMove', index: 1, by: 1 });
    expect(keys(draft).slice(0, 3)).toEqual(['home', 'living-room', 'kitchen']);
    draft = dashEdit(draft, { type: 'pageRemove', index: keys(draft).indexOf('lights') });
    expect(keys(draft)).not.toContain('lights');
    // The lights-on chip and nothing else lost its page.
    const chips = draft.pages[0]?.sections.find((s) => s.kind === 'chips');
    expect(chips?.kind === 'chips' && chips.chips[0]).toEqual({ kind: 'lights_on' });
    expect(dashDraftValid(draft)).toBe(true);
    // The last page stays.
    const one = dashDraftNew('Mine', 'Home', false);
    expect(dashEdit(one, { type: 'pageRemove', index: 0 })).toBe(one);
  });

  it('keeps at most five pages in the bar', () => {
    let draft = dashDraftOf(view);
    for (const title of ['A', 'B', 'C']) draft = dashEdit(draft, { type: 'pageAdd', title });
    const bar = () => draft.pages.filter((p) => p.bar).length;
    for (let i = 0; i < draft.pages.length; i++)
      if (!draft.pages[i]?.bar) draft = dashEdit(draft, { type: 'pageBar', index: i });
    expect(bar()).toBe(5);
  });

  it('removes an item, and the section with its last item', () => {
    let draft = dashDraftOf(view, 1);
    const lights = () => draft.pages[1]?.sections.findIndex((s) => s.kind === 'lights') ?? -1;
    draft = dashEdit(draft, { type: 'itemRemove', section: lights(), item: 0 });
    const section = draft.pages[1]?.sections[lights()];
    if (!section) throw new Error('no lights section');
    expect(dashItems(draft, section, 'Lights on').map((i) => i.key)).toEqual([
      'kitchen-dining-table.on',
      'kitchen-cupboards.level',
    ]);
    draft = dashEdit(draft, { type: 'itemRemove', section: lights(), item: 0 });
    draft = dashEdit(draft, { type: 'itemRemove', section: lights(), item: 0 });
    expect(lights()).toBe(-1);
  });

  it('adds the picked items a section doesn’t have yet', () => {
    let draft = dashDraftOf(view, 1);
    const at = draft.pages[1]?.sections.findIndex((s) => s.kind === 'lights') ?? -1;
    const before = draft.pages[1]?.sections[at];
    if (before?.kind !== 'lights') throw new Error('no lights section');
    const made = dashSectionOf('lights', {
      values: [
        pick({ value: before.lights[0] ?? '', deviceKind: 'light' }),
        pick({ value: 'kitchen-pantry.on', device: 'kitchen-pantry', name: 'Pantry', deviceKind: 'light' }),
      ],
    });
    if (!made) throw new Error('no section made');
    draft = dashEdit(draft, { type: 'itemsAdd', section: at, from: made.section, names: made.names });
    const after = draft.pages[1]?.sections[at];
    expect(after?.kind === 'lights' && after.lights).toEqual([...before.lights, 'kitchen-pantry.on']);
    expect(draft.names['kitchen-pantry.on']).toBe('Pantry');
  });

  it('makes a section from what the person picked', () => {
    const t = pick({});
    const setTo = pick({
      value: 'kitchen-thermostat.set-to',
      name: 'Set to',
      writable: true,
      range: { kind: 'number', unit: '°C' },
    });
    const mode = pick({
      value: 'kitchen-thermostat.mode',
      name: 'Mode',
      writable: true,
      reading: { kind: 'state', state: 'comfort' },
      range: { kind: 'state', states: ['comfort', 'night'] },
    });
    const climate = dashSectionOf('climate', { values: [t], deviceValues: [t, setTo, mode] });
    expect(climate?.section).toEqual({
      kind: 'climate',
      temperature: 'kitchen-thermostat.temperature',
      setpoint: 'kitchen-thermostat.set-to',
      mode: 'kitchen-thermostat.mode',
    });
    // A light picked by its switch and its level is one light.
    const on = pick({ value: 'a.on', device: 'a', deviceKind: 'light', range: { kind: 'on' } });
    const level = pick({
      value: 'a.level',
      device: 'a',
      deviceKind: 'light',
      range: { kind: 'number', unit: '%' },
    });
    expect(dashSectionOf('lights', { values: [on, level] })?.section).toMatchObject({ lights: ['a.on'] });
    expect(dashSectionOf('scenes', { scenes: [] })).toBeNull();
    expect(dashSectionOf('energy', {})?.section).toEqual({ kind: 'energy' });
  });

  it('offers and saves each channel of a device as its own light or blind, by its own name', () => {
    const percent = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;
    const moves = { kind: 'state', states: ['up', 'down', 'stop'] } as const;
    const val = (id: string, name: string, reading: unknown, range: unknown, writable = true) => ({
      id,
      name,
      reading,
      since: null,
      compare: 'same',
      writable,
      range,
    });
    const row = (id: string, name: string, kind: string, values: unknown[]) =>
      ({
        id,
        name,
        room: 'hall',
        roomName: 'Hall',
        kind,
        maker: 'knx',
        where: '1/1/1',
        main: values[0],
        more: values.slice(1),
        compare: 'same',
      }) as unknown as DeviceRow;
    const values = dashPickValues([
      row('hall-dimmer', 'Hall dimmer', 'light', [
        val('hall-dimmer.on', 'Left', { kind: 'on', on: true }, { kind: 'on' }),
        val('hall-dimmer.level', 'Left brightness', { kind: 'number', value: 60, unit: '%' }, percent),
        val('hall-dimmer.on-2', 'Right', { kind: 'on', on: false }, { kind: 'on' }),
        val('hall-dimmer.level-2', 'Right brightness', { kind: 'number', value: 0, unit: '%' }, percent),
      ]),
      row('desk-lamp', 'Desk lamp', 'light', [
        val('desk-lamp.on', 'On', { kind: 'on', on: false }, { kind: 'on' }),
        val(
          'desk-lamp.color-temp-pct',
          'Colour temperature',
          { kind: 'number', value: 50, unit: '%' },
          percent,
        ),
        val('desk-lamp.battery', 'Battery', { kind: 'number', value: 80, unit: '%' }, percent, false),
      ]),
      row('hall-blinds', 'Hall blinds', 'blind', [
        val('hall-blinds.position', 'Left', { kind: 'number', value: 20, unit: '%' }, percent),
        val('hall-blinds.move', 'Left moves', null, moves),
        val('hall-blinds.position-2', 'Right', { kind: 'number', value: 100, unit: '%' }, percent),
        val('hall-blinds.move-2', 'Right moves', null, moves),
      ]),
      row('porch-screen', 'Porch screen', 'blind', [val('porch-screen.move', 'Moves', null, moves)]),
    ]);
    const offered = (kind: 'lights' | 'blinds') =>
      dashPickGroups(kind, values, '', 'No room').flatMap((g) => g.values.map((v) => [v.value, v.name]));
    // Each channel once, by its own name; a colour temperature or a battery in percent is no light.
    expect(offered('lights')).toEqual([
      ['hall-dimmer.on', 'Hall dimmer · Left'],
      ['hall-dimmer.on-2', 'Hall dimmer · Right'],
      ['desk-lamp.on', 'Desk lamp'],
    ]);
    // A blind that only moves is offered too.
    expect(offered('blinds').map(([v]) => v)).toEqual([
      'hall-blinds.position',
      'hall-blinds.position-2',
      'porch-screen.move',
    ]);
    // Picked by both halves of both channels, the device is two lights.
    const lights = dashSectionOf('lights', { values: values.filter((v) => v.device === 'hall-dimmer') });
    expect(lights?.section).toMatchObject({ lights: ['hall-dimmer.on', 'hall-dimmer.on-2'] });
    // The chips of an answer's lights name each channel as the dashboard does.
    const names = dashNames(twoChannels);
    expect([names['hall-dimmer.level'], names['hall-dimmer.level-2']]).toEqual(['Hall left', 'Hall right']);
  });

  it('finds a row by any of its words, in any case', () => {
    expect(dashPickFound('', 'Lights on')).toBe(true);
    expect(dashPickFound('  ', 'Lights on')).toBe(true);
    expect(dashPickFound('LIGHTS', 'Lights on')).toBe(true);
    expect(dashPickFound('kitchen', 'All off', 'Kitchen', 'Ground floor')).toBe(true);
    expect(dashPickFound('ground', 'All off', 'Kitchen', 'Ground floor')).toBe(true);
    expect(dashPickFound('all off', 'All off', 'Whole home', null)).toBe(true);
    expect(dashPickFound('kitchen', 'Lights on')).toBe(false);
    expect(dashPickFound('attic', 'All off', 'Kitchen', undefined)).toBe(false);
  });

  it('keys a new page from its title, once', () => {
    expect(dashPageKey('Living room', [])).toBe('living-room');
    expect(dashPageKey('Living room', ['living-room'])).toBe('living-room-2');
    expect(dashPageKey('Één', [])).toMatch(/^[a-z0-9-]{1,32}$/);
  });

  it('takes in the names of pages read later, and keeps those it has', () => {
    const draft = dashDraftOf(DashboardView.parse(DASHBOARD_CALL_EXAMPLES.dashboard.output));
    const added = dashEdit(draft, {
      type: 'names',
      names: { 'victron-gx.sun': 'Sun now', 'kitchen-ceiling.on': 'Renamed' },
    });
    expect(added.names['victron-gx.sun']).toBe('Sun now');
    expect(added.names['kitchen-ceiling.on']).toBe(draft.names['kitchen-ceiling.on']);
    expect(dashEdit(added, { type: 'names', names: { 'victron-gx.sun': 'Again' } })).toBe(added);
  });

  it('keeps a dashboard within 2.14’s pages for a Home box that answers it whole', () => {
    const fill = (whole: boolean) => {
      let draft: DashDraft = { ...dashDraftNew('Many', 'Home', false), whole };
      for (let i = 0; i < 50; i++) draft = dashEdit(draft, { type: 'pageAdd', title: `Page ${i}` });
      return draft;
    };
    expect(fill(true).pages).toHaveLength(DASHBOARD_WHOLE_PAGES_MAX);
    expect(fill(false).pages).toHaveLength(DASHBOARD_PAGES_MAX);
    expect(dashDraftOf(view).whole).toBe(true);
  });

  it('adds All off for the whole home, a floor or a room from 2.16, and names each by its place', () => {
    const draft = dashDraftNew('Evening', 'Home', false, { major: 2, minor: 16 });
    const made = dashSectionOf('chips', {
      lightsOn: true,
      offs: [
        { where: null, name: 'Whole home' },
        { where: { floor: 'ground-floor' }, name: 'Ground floor' },
        { where: { room: 'kitchen' }, name: 'Kitchen' },
      ],
    });
    if (!made) throw new Error('no chips');
    expect(made.section.kind === 'chips' && made.section.chips).toEqual([
      { kind: 'lights_on' },
      { kind: 'lights_off' },
      { kind: 'lights_off', where: { floor: 'ground-floor' } },
      { kind: 'lights_off', where: { room: 'kitchen' } },
    ]);
    const added = dashEdit(draft, { type: 'sectionAdd', section: made.section, names: made.names });
    const chips = added.pages[0]?.sections.at(-1);
    if (!chips) throw new Error('not added');
    const items = dashItems(added, chips, 'Lights on', { item: 'All off · {place}', home: 'Whole home' });
    expect(items.map((i) => i.name)).toEqual([
      'Lights on',
      'All off · Whole home',
      'All off · Ground floor',
      'All off · Kitchen',
    ]);
    expect(new Set(items.map((i) => i.key)).size).toBe(4);
    expect(dashDraftValid(added)).toBe(true);
    // Removing one takes only that chip.
    const last = (added.pages[0]?.sections.length ?? 0) - 1;
    const fewer = dashEdit(added, { type: 'itemRemove', section: last, item: 2 });
    const left = fewer.pages[0]?.sections.at(-1);
    expect(left?.kind === 'chips' && left.chips.map((c) => c.kind)).toEqual([
      'lights_on',
      'lights_off',
      'lights_off',
    ]);

    // A Home box below 2.16 keeps no All off chip: the editor leaves it out, and a chips section of only that is none.
    const before = dashDraftNew('Evening', 'Home', false, { major: 2, minor: 15 });
    expect(before.allOff).toBe(false);
    const kept = dashEdit(before, { type: 'sectionAdd', section: made.section });
    const keptChips = kept.pages[0]?.sections.at(-1);
    expect(keptChips?.kind === 'chips' && keptChips.chips).toEqual([{ kind: 'lights_on' }]);
    const onlyOff = dashSectionOf('chips', { offs: [{ where: null, name: 'Whole home' }] });
    if (!onlyOff) throw new Error('no chips');
    expect(dashEdit(before, { type: 'sectionAdd', section: onlyOff.section })).toBe(before);
    expect(dashDraftValid({ ...before, pages: added.pages })).toBe(false);
  });

  it('takes 96 lights in a section from 2.16, and 48 below it', () => {
    const lights = Array.from({ length: 120 }, (_, i) =>
      pick({
        value: `spot-${i}.on`,
        name: 'On',
        device: `spot-${i}`,
        deviceName: `Spot ${i}`,
        deviceKind: 'light',
        writable: true,
        reading: { kind: 'on', on: false },
        range: { kind: 'on' },
      }),
    );
    const made = dashSectionOf('lights', { values: lights });
    if (!made) throw new Error('no lights');
    const count = (minor: number) => {
      const draft = dashDraftNew('Every light', 'Home', false, { major: 2, minor });
      const next = dashEdit(draft, { type: 'sectionAdd', section: made.section, names: made.names });
      const s = next.pages[0]?.sections.at(-1);
      return { n: s?.kind === 'lights' ? s.lights.length : 0, valid: dashDraftValid(next) };
    };
    expect(count(16)).toEqual({ n: 96, valid: true });
    expect(count(15)).toEqual({ n: 48, valid: true });
    expect(dashKindMax('lights', dashDraftNew('x', 'Home', false, { major: 2, minor: 16 }))).toBe(96);
    expect(dashKindMax('chips', dashDraftNew('x', 'Home', false, { major: 2, minor: 16 }))).toBe(6);
  });
});
