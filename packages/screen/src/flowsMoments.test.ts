import { describe, expect, it } from 'vitest';
import { FIXTURE_FLOWS_VIEW } from './fixtures';
import { advanceMoments, changeBeadTone, diffWayMoments, easeProgress, momentDuration } from './flowsMoments';
import type { DeskFlowsView } from './types';

function cloneView(view: DeskFlowsView = FIXTURE_FLOWS_VIEW): DeskFlowsView {
  return structuredClone(view);
}

describe('the Software page’s one-off transition moments', () => {
  it('fires nothing on first mount or when a feed has no changes', () => {
    expect(diffWayMoments(null, FIXTURE_FLOWS_VIEW)).toEqual([]);
    const noChanges = cloneView();
    if (noChanges.ship) noChanges.ship.changes = undefined;
    expect(diffWayMoments(noChanges, FIXTURE_FLOWS_VIEW)).toEqual([]);
    expect(diffWayMoments(FIXTURE_FLOWS_VIEW, noChanges)).toEqual([]);
  });

  it('fires a part pulse when a check part passes, and stays quiet while fixing', () => {
    const prev = cloneView();
    const next = cloneView();
    const c = next.ship?.changes?.find((x) => x.id === 'c_house60000');
    if (!c) throw new Error('expected c_house60000');
    c.done = 3;
    expect(diffWayMoments(prev, next)).toEqual([{ kind: 'part', id: 'c_house60000', part: 2, of: 3 }]);

    const fixing = cloneView();
    const cf = fixing.ship?.changes?.find((x) => x.id === 'c_notes00000');
    if (!cf) throw new Error('expected c_notes00000');
    cf.done = 3;
    expect(diffWayMoments(prev, fixing)).toEqual([]);
  });

  it('fires pass, turn and conduit bead drop with the thread’s maker colour', () => {
    const prev = cloneView();
    const next = cloneView();
    const fin = next.ship?.changes?.find((x) => x.id === 'c_finance0000');
    const notes = next.ship?.changes?.find((x) => x.id === 'c_notes00000');
    const house6 = next.ship?.changes?.find((x) => x.id === 'c_house60000');
    if (!fin || !notes || !house6) throw new Error('expected changes');

    fin.stop = 'release';
    fin.state = 'running';
    notes.state = 'running';
    house6.stop = 'join';
    house6.state = 'running';

    const moments = diffWayMoments(prev, next);
    expect(moments).toContainEqual({ kind: 'pass', id: 'c_finance0000', stop: 1 });
    expect(moments).toContainEqual({ kind: 'drop', id: 'c_finance0000', who: 'claude' });
    expect(moments).toContainEqual({ kind: 'turn', id: 'c_notes00000' });
    expect(moments).toContainEqual({ kind: 'part', id: 'c_house60000', part: 2, of: 3 });
    expect(moments).toContainEqual({ kind: 'pass', id: 'c_house60000', stop: 0 });
  });

  it('skips the release bead drop for changes that do not ship in a Whombat release', () => {
    const prev = cloneView();
    const next = cloneView();
    const fin = next.ship?.changes?.find((x) => x.id === 'c_finance0000');
    if (!fin) throw new Error('expected c_finance0000');
    fin.stop = 'release';
    fin.ships = false;
    const moments = diffWayMoments(prev, next);
    expect(moments).toContainEqual({ kind: 'pass', id: 'c_finance0000', stop: 1 });
    expect(moments.some((m) => m.kind === 'drop')).toBe(false);
  });

  it('fires a Beta landing arc with carried beads, phone app glows and safety-net count pops', () => {
    const prev = cloneView();
    // Attach a known thread to c_house50000 so its maker bead rides into Beta.
    const h5 = prev.ship?.changes?.find((x) => x.id === 'c_house50000');
    if (h5) h5.thread = 'th_finance';

    const next = cloneView(prev);
    if (!next.ship) throw new Error('expected ship');
    next.ship.release.beta = { version: 'whombat-20261027.4', at: next.at };
    next.ship.release.candidate = { label: 'whombat-20261027.4', state: 'passed', progress: 100 };
    const android = next.ship.apps.find((a) => a.platform === 'android');
    if (android) android.job.state = 'passed';
    if (next.ship.today) {
      next.ship.today.checked += 1;
      next.ship.today.caught += 1;
      next.ship.today.joined += 1;
      next.ship.today.released += 1;
    }

    const moments = diffWayMoments(prev, next);
    expect(moments).toContainEqual({ kind: 'beta', beads: ['claude'] });
    expect(moments).toContainEqual({ kind: 'app', platform: 'android' });
    expect(moments).toContainEqual({ kind: 'count', which: 0 });
    expect(moments).toContainEqual({ kind: 'count', which: 1 });
    expect(moments).toContainEqual({ kind: 'count', which: 2 });
    expect(moments).toContainEqual({ kind: 'count', which: 3 });
  });

  it('falls back to brand tone when a change has no linked maker thread', () => {
    expect(changeBeadTone({ thread: undefined }, FIXTURE_FLOWS_VIEW.threads)).toBe('brand');
    expect(changeBeadTone({ thread: 'th_notes' }, FIXTURE_FLOWS_VIEW.threads)).toBe('openai');
  });

  it('ages live moments cleanly and eases progress upward while resetting immediately on a new run', () => {
    const part = { kind: 'part' as const, id: 'c1', part: 0, of: 3 };
    const beta = { kind: 'beta' as const, beads: ['claude' as const] };
    const live = [
      { moment: part, age: 0, duration: momentDuration(part) },
      { moment: beta, age: 0, duration: momentDuration(beta) },
    ];
    expect(advanceMoments(live, momentDuration(part) + 0.05)).toBe(true);
    expect(live).toHaveLength(1);
    expect(live[0]?.moment.kind).toBe('beta');
    expect(advanceMoments(live, momentDuration(beta))).toBe(false);
    expect(live).toEqual([]);

    expect(easeProgress(undefined, 45, 0.016)).toBe(45);
    const mid = easeProgress(20, 80, 0.25);
    expect(mid).toBeGreaterThan(20);
    expect(mid).toBeLessThan(80);
    // A lower target (next build starting over) jumps immediately instead of running backwards.
    expect(easeProgress(95, 10, 0.016)).toBe(10);
  });
});
