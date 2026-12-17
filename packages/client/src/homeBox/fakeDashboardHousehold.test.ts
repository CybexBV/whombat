/**
 * The made-up Home box's household boards keep to the contract: a part answers only while its widget is on the
 * dashboard, someone who may not see the dashboard gets nothing, a member removes only what they added, and timers run
 * on the fake's clock.
 */
import { type Dashboard, DashboardPlanner } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { createFakeDashboardHousehold } from './fakeDashboardHousehold';

const MARA = 'hp_maraokaforaaaaaa';
const TEO = 'hp_teolindqvistaaaa';
const ID = 'hb_homeaaaaaaaaaaaa';

function setup(kinds: readonly ('calendar' | 'list' | 'timers')[], shared = true) {
  let ms = Date.parse('2026-12-17T17:00:00Z');
  const dashboard = {
    id: ID,
    name: 'Home',
    shared,
    maker: MARA,
    pages: [{ key: 'home', title: 'Home', sections: kinds.map((kind) => ({ kind })) }],
  } as unknown as Dashboard;
  const fake = createFakeDashboardHousehold({
    now: () => new Date(ms),
    people: () => [
      { id: MARA, name: 'Mara Okafor' },
      { id: TEO, name: 'Teo Lindqvist' },
    ],
    dashboard: async (id, who) => (id === ID && (shared || who.person === MARA) ? dashboard : null),
  });
  const ask = async (input: Record<string, unknown>, person = MARA, role: 'owner' | 'member' = 'owner') => {
    const out = await fake.answer({ dashboard: ID, ...input }, { person, role });
    if (out.ok) DashboardPlanner.parse(out.output);
    return out;
  };
  return { ask, wait: (s: number) => (ms += s * 1000) };
}

describe('the made-up household board', () => {
  it('answers only the parts the dashboard has a widget for', async () => {
    const { ask } = setup(['timers']);
    const out = await ask({ op: 'read' });
    expect(out.ok && out.output.calendar).toBeNull();
    expect(out.ok && out.output.timers?.length).toBeGreaterThan(0);
    const added = await ask({ op: 'item.add', list: 'tasks', text: 'Dishes' });
    expect(!added.ok && added.error.code).toBe('not_found');
  });

  it('keeps a personal dashboard’s board to its maker', async () => {
    const { ask } = setup(['list'], false);
    expect((await ask({ op: 'read' })).ok).toBe(true);
    const teo = await ask({ op: 'read' }, TEO, 'member');
    expect(!teo.ok && teo.error.code).toBe('not_found');
  });

  it('lets a member tick anything but remove only what they added', async () => {
    const { ask } = setup(['list']);
    const read = await ask({ op: 'read' }, TEO, 'member');
    const someone = read.ok ? read.output.lists?.groceries.find((i) => !i.mine) : undefined;
    expect(someone).toBeDefined();
    const ticked = await ask({ op: 'item.done', item: someone?.id, done: true }, TEO, 'member');
    expect(ticked.ok).toBe(true);
    const removed = await ask({ op: 'item.remove', item: someone?.id }, TEO, 'member');
    expect(!removed.ok && removed.error.code).toBe('not_allowed');
    const own = await ask({ op: 'item.add', list: 'groceries', text: 'Eggs' }, TEO, 'member');
    const eggs = own.ok ? own.output.lists?.groceries[0] : undefined;
    expect(eggs?.mine).toBe(true);
    expect((await ask({ op: 'item.remove', item: eggs?.id }, TEO, 'member')).ok).toBe(true);
  });

  it('runs timers on its clock: pause keeps what is left, extend adds a minute, an end finishes', async () => {
    const { ask, wait } = setup(['timers']);
    const added = await ask({ op: 'timer.add', name: 'Tea', seconds: 120 });
    const tea = added.ok ? added.output.timers?.[0] : undefined;
    expect(tea?.state).toBe('running');
    wait(30);
    const paused = await ask({ op: 'timer.pause', timer: tea?.id });
    expect(paused.ok && paused.output.timers?.[0]).toMatchObject({ state: 'paused', left: 90, endsAt: null });
    const longer = await ask({ op: 'timer.extend', timer: tea?.id });
    expect(longer.ok && longer.output.timers?.[0]).toMatchObject({ total: 180, left: 150 });
    await ask({ op: 'timer.resume', timer: tea?.id });
    wait(150);
    const done = await ask({ op: 'read' });
    expect(done.ok && done.output.timers?.[0]).toMatchObject({ state: 'finished', left: 0 });
  });
});
