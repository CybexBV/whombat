import { describe, expect, it } from 'vitest';
import {
  type HomeClearImport,
  homeClearImportMayRun,
  homeClearImportSpoken,
  homeClearImportView,
} from './clearImport';
import { homeMoveInWords } from './moveIn';

const W = homeMoveInWords('en').clear;
const preview: HomeClearImport = {
  state: 'preview',
  confirm: 'a'.repeat(64),
  devices: 12,
  rooms: 1,
  floors: 0,
  dashboards: 2,
  rules: 4,
  scenes: 0,
};

describe('clearing the Home Assistant import', () => {
  it('is the owner’s, from Home API 2.23', () => {
    expect(homeClearImportSpoken({ major: 2, minor: 22 })).toBe(false);
    expect(homeClearImportSpoken({ major: 2, minor: 23 })).toBe(true);
    expect(homeClearImportMayRun('owner')).toBe(true);
    expect(homeClearImportMayRun('admin')).toBe(false);
  });
  it('lists only what would go, and asks again when the numbers changed', () => {
    const v = homeClearImportView(preview, false);
    expect(v).toMatchObject({ kind: 'preview', canClear: true, note: null });
    expect(v.lines.map((l) => l.key)).toEqual(['devices', 'rooms', 'dashboards', 'rules']);
    expect(v.lines[1]?.text).toBe(W.rooms(1));
    expect(homeClearImportView(preview, true).note).toBe(W.stale);
  });
  it.each([
    ['hand_back', W.handBack],
    ['in_use', W.inUse],
    ['busy', W.busy],
  ] as const)('can’t clear while %s', (state, note) => {
    expect(homeClearImportView({ ...preview, state, confirm: null }, false)).toMatchObject({
      kind: 'blocked',
      note,
      canClear: false,
    });
  });
  it('says there is nothing to clear', () => {
    const v = homeClearImportView({ ...preview, state: 'empty', confirm: null, devices: 0 }, false);
    expect(v).toMatchObject({ kind: 'empty', note: W.empty, canClear: false, lines: [] });
  });
});
