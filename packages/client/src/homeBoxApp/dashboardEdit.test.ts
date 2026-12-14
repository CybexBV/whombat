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
  dashPageKey,
  dashSectionOf,
} from './dashboardEdit';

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
});
