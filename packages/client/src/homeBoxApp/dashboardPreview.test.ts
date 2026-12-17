import type { DeviceRow } from '@whombat/home-api';
import { DashboardView } from '@whombat/home-api/v2';
import { DASHBOARD_WHOLE_VIEW } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { DASH_KINDS, dashDraftOf, dashDraftSave, dashPickValues } from './dashboardEdit';
import { dashboardLibrary, dashHistory, dashPreviewData, previewSection } from './dashboardPreview';
import { homeDashboardWords } from './dashboards';

const saved = DashboardView.parse(DASHBOARD_WHOLE_VIEW);
const row: DeviceRow = {
  id: 'hall-dimmer',
  name: 'Hall dimmer',
  room: 'hall',
  roomName: 'Hall',
  kind: 'light',
  maker: 'knx',
  where: '1/1/1',
  compare: 'matches',
  main: {
    id: 'hall-dimmer.on',
    name: 'Left',
    since: null,
    compare: 'matches',
    reading: { kind: 'on', on: false },
    writable: true,
    range: { kind: 'on' },
  },
  more: [
    {
      id: 'hall-dimmer.level',
      name: 'Left level',
      since: null,
      compare: 'matches',
      reading: { kind: 'number', value: 60, unit: '%' },
      writable: true,
      range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
    },
    {
      id: 'hall-dimmer.on-2',
      name: 'Right',
      since: null,
      compare: 'matches',
      reading: { kind: 'on', on: true },
      writable: true,
      range: { kind: 'on' },
    },
  ],
};

describe('dashboard widget previews', () => {
  it('previews new channels from this home without putting example readings or picks in the save', () => {
    const draft = dashDraftOf(saved);
    const page = draft.pages[0];
    if (!page) throw new Error('missing first page');
    const before = dashDraftSave(draft);
    const view = dashPreviewData(saved, [row], undefined, undefined);
    const input = { page, view, homeLights: null, o: { locale: 'en' } };
    const values = dashPickValues([row]);
    const w = homeDashboardWords('en');
    const entries = dashboardLibrary(input, values, w, '');
    expect(entries.map((x) => x.kind)).toEqual(DASH_KINDS);
    expect(entries.find((x) => x.kind === 'lights')?.section).toMatchObject({
      kind: 'lights',
      lights: [
        { name: 'Left', on: false },
        { name: 'Right', on: true },
      ],
    });
    expect(
      dashboardLibrary(input, values, w, 'right').find((x) => x.kind === 'lights')?.section,
    ).toMatchObject({ lights: [{ name: 'Right' }] });
    expect(dashboardLibrary(input, values, w, 'unknown room')).toEqual([]);
    expect(
      previewSection(input, { kind: 'lights', lights: ['hall-dimmer.level'], all: false }),
    ).toMatchObject({ lights: [{ on: false, key: 'hall-dimmer.on' }] });
    expect(dashDraftSave(draft)).toEqual(before);
    expect(saved.lights.some((l) => l.value === 'hall-dimmer.on')).toBe(false);
  });
  it('fills in dimmers on a room summary and respects a switch state resolved by the box', () => {
    const summary = { value: 'hall-dimmer.on', name: 'Hall dimmer', room: 'hall', on: true };
    const source = { ...saved, lights: [summary] };
    const view = dashPreviewData(source, [row], undefined, undefined);
    expect(view.lights).toHaveLength(2);
    expect(view.lights[0]).toMatchObject({ ...summary, level: { value: 'hall-dimmer.level', percent: 60 } });
    expect(source.lights).toEqual([summary]);
    expect(dashPreviewData(view, [row], undefined, undefined).lights).toEqual(view.lights);
  });
  it('ignores a drop outside the item list and an unchanged page title', () => {
    const draft = dashDraftOf(saved);
    const state = { draft, past: [] };
    expect(dashHistory(state, { type: 'move', list: 0, from: 0, to: 99 })).toBe(state);
    expect(dashHistory(state, { type: 'pageTitle', index: 0, title: draft.pages[0]?.title ?? '' })).toBe(
      state,
    );
  });
  it('undoes a long drag in one go and keeps names learned from other pages', () => {
    const draft = dashDraftOf(saved);
    const moved = dashHistory({ draft, past: [] }, { type: 'move', list: 'sections', from: 0, to: 2 });
    expect(moved.draft.pages[0]?.sections[2]).toBe(draft.pages[0]?.sections[0]);
    const opened = dashHistory(moved, { type: 'page', index: 1 });
    const named = dashHistory(opened, { type: 'names', names: { 'new-name': 'New' } });
    expect(named.past).toHaveLength(1);
    const undo = dashHistory(named, { type: 'undo' });
    expect(undo.draft.pages).toEqual(draft.pages);
    expect(undo.draft.names['new-name']).toBe('New');
    expect(undo.draft.page).toBe(0);
    expect(undo.past).toEqual([]);
  });
  it('keeps unsaved widget options separate from the original page', () => {
    const draft = dashDraftOf(saved, 1);
    const index = draft.pages[1]?.sections.findIndex((s) => s.kind === 'lights') ?? -1;
    const updated = dashHistory({ draft, past: [] }, { type: 'sectionOptions', index, option: false });
    expect(updated.draft.pages[1]?.sections[index]).toMatchObject({ kind: 'lights', all: false });
    expect(dashHistory(updated, { type: 'undo' }).draft).toEqual(draft);
  });
});
