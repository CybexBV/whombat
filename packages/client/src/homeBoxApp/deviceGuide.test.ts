import { expect, it, vi } from 'vitest';
import type { HomeAppApi } from './api';
import { guideWords } from './deviceGuide';
import { makeDeviceVisit } from './deviceGuideReact';

const fresh = { id: 'fresh', kind: 'light', name: 'Den lamp', room: null, maker: 'matter', where: 'Desk' };
const old = { ...fresh, id: 'old', name: 'Old lamp', room: 'den', roomName: 'Den' };
const value = {
  id: 'fresh.on',
  name: 'On',
  reading: { kind: 'on', on: false },
  range: { kind: 'on' },
  writable: true,
  compare: 'not_compared',
};
const guide = {
  device: fresh.id,
  protocol: 'matter',
  room: 'den',
  matches: [],
  controls: [{ value: value.id, action: 'power' }],
  light: value.id,
  swap: null,
};
const w = guideWords('en');
function setup() {
  let live = true;
  let paused = false;
  let occupied = false;
  let changed = false;
  let ambiguous = false;
  let replaced = false;
  let draft: Record<string, unknown> = {};
  const call = vi.fn(async (name: string, x: Record<string, unknown>) => {
    switch (name) {
      case 'device':
        return {
          assistantRule: true,
          device: { ...(x.device === 'old' ? old : fresh), main: value, more: [], compare: 'not_compared' },
          source: { via: 'matter', nodeId: '0000000000000001' },
          values: [value],
        };
      case 'overview':
        return { floors: [] };
      case 'pause':
        return { paused };
      case 'pause.set':
        paused = x.paused === true;
        return { paused };
      case 'devices':
        return { rows: ambiguous ? [old, { ...old, id: 'second' }] : [old], next: null };
      case 'devices.guide':
        return {
          ...guide,
          swap: x.original
            ? {
                original: x.original,
                state: occupied ? 'in_use' : paused ? 'ready' : 'pause',
                review: 'a'.repeat(64),
                routines: 2,
                dashboards: 1,
              }
            : null,
        };
      case 'devices.replace':
        replaced = true;
        return { paused, original: x.original };
      case 'rules.draft':
        draft = {
          ...x,
          draft: 'hd_aaaaaaaaaaaaaaaa',
          by: { who: 'person' },
          rule: null,
          willBe: 'off',
          sets: [value.id],
        };
        return draft;
      case 'rules.operations':
        return {
          status: 'review',
          review: {
            of: x.of,
            from: 0,
            digest: changed ? 'new' : 'original',
            accepts: true,
            complete: true,
            counts: { effects: 1, writes: 1, issues: 0 },
            together: [],
            grant: { operations: [{ operation: 'switch' }] },
            effects: [
              {
                kind: 'write',
                path: 'actions[0]',
                when: [],
                device: 'fresh',
                value: value.id,
                operation: 'switch',
                terms: { privilege: 'everyday' },
              },
            ],
          },
        };
      case 'rules.save':
      case 'rule':
        return {
          ...draft,
          on: false,
          rule: 'hr_aaaaaaaaaaaaaaaa',
          changed: { by: 'Jo', at: '2026-12-27T18:00:00Z' },
        };
      case 'rules.workshop':
        return {
          status: 'dry_run',
          dryRun: {
            sent: 0,
            of: x.of,
            would: 'off',
            part: 'do',
            triggers: [{ permitted: true }],
            changes: [
              { device: 'fresh', value: value.id, wanted: { kind: 'on', on: true }, expect: 'change' },
            ],
          },
        };
      case 'rules.switch':
        return { on: true, rule: x.rule, accepted: { named: true, review: x.reviewed } };
      default:
        throw Error(name);
    }
  });
  const load = makeDeviceVisit(
    { api: { call } as unknown as HomeAppApi, current: () => live },
    'fresh',
    'en',
  );
  return {
    load,
    call,
    drop: () => {
      live = false;
    },
    change: () => {
      changed = true;
    },
    occupy: () => {
      occupied = true;
    },
    duplicate: () => {
      ambiguous = true;
    },
    state: () => ({ paused, replaced }),
  };
}
type Step = Awaited<ReturnType<ReturnType<typeof setup>['load']>>;
const choose = (page: Step, label: string) => {
  const c = page.choices.find((c) => c.label.startsWith(label));
  if (!c) throw Error(label);
  return c.run();
};
it('dry runs off and enables only with a fresh review after a separate tap', async () => {
  const h = setup();
  const draft = await choose(await h.load(), w.on);
  expect(h.call.mock.calls.map(([n]) => n)).not.toContain('rules.save');
  const checked = await choose(draft, w.save);
  expect(checked.lines).toContain(w.tested);
  expect(h.call.mock.calls.map(([n]) => n)).not.toContain('rules.switch');
  const done = await choose(checked, w.enable);
  expect(done.lines).toContain(w.enabled);
  expect(h.call).toHaveBeenLastCalledWith('rules.switch', {
    rule: 'hr_aaaaaaaaaaaaaaaa',
    on: true,
    reviewed: 'original',
  });
  expect(h.call.mock.calls.filter(([n]) => n === 'rules.workshop')).toHaveLength(2);
});
it.each(['changed', 'closed'])('does not enable after the review is %s', async (problem) => {
  const h = setup();
  const checked = await choose(await choose(await h.load(), w.on), w.save);
  if (problem === 'changed') h.change();
  else h.drop();
  await expect(choose(checked, w.enable)).rejects.toThrow();
  expect(h.call.mock.calls.map(([n]) => n)).not.toContain('rules.switch');
});
it('reviews before moving and leaves control paused until the owner resumes', async () => {
  const h = setup();
  const pick = await choose(await h.load(), w.replace);
  const pause = await choose(pick, old.name);
  expect(h.state()).toEqual({ paused: false, replaced: false });
  const review = await choose(pause, w.pauseNow);
  expect(h.state()).toEqual({ paused: true, replaced: false });
  const done = await choose(review, w.confirm);
  expect(h.call).toHaveBeenLastCalledWith('devices.replace', {
    device: 'fresh',
    original: 'old',
    review: 'a'.repeat(64),
  });
  expect(h.state()).toEqual({ paused: true, replaced: true });
  await choose(done, w.resume);
  expect(h.state().paused).toBe(false);
});
it('refuses indistinguishable labels and rechecks after pausing', async () => {
  const h = setup();
  const pick = await choose(await h.load(), w.replace);
  h.duplicate();
  expect((await choose(await h.load(), w.replace)).lines).toContain(w.rename);
  const pause = await choose(pick, old.name);
  h.occupy();
  const blocked = await choose(pause, w.pauseNow);
  expect(blocked.lines).toContain(w.in_use);
  expect(h.state().replaced).toBe(false);
});
it('cancels the replacement after review without silently resuming the house', async () => {
  const h = setup();
  const pick = await choose(await h.load(), w.replace);
  const review = await choose(await choose(pick, old.name), w.pauseNow);
  const main = await choose(review, w.cancel);
  expect(h.state()).toEqual({ paused: true, replaced: false });
  expect(main.lines).toContain(w.paused);
  expect(main.choices.map((c) => c.label)).toContain(w.resume);
});
