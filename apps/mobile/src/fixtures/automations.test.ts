import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { createAutomationFixtures } from './automations';

describe('the demo world’s automations (AP-6312)', () => {
  it('lists valid automations, one with a run waiting for a yes', async () => {
    const world = createAutomationFixtures();
    const res = world.handle('automations.list', { burrow: 'burrow-hq' });
    const body = api.automations.list.response.parse(await res?.json());
    expect(body.automations.map((a) => a.glance?.source)).toEqual([
      'tracker',
      'github',
      'schedule',
      'house',
      'house',
    ]);
    // Each has a definition, so its page says what happens step by step.
    expect(body.automations.every((a) => a.definition !== null)).toBe(true);
    expect(body.automations.some((a) => a.lastRun?.waitingOn === 'approval')).toBe(true);
  });

  it('answers one automation and its runs, as the page reads them', async () => {
    const world = createAutomationFixtures();
    const one = api.automations.get.response.parse(
      await world.handle('automations.get', { burrow: 'burrow-hq', id: 'aut_tracker' })?.json(),
    );
    expect(one.automation.name).toContain('Acme Desk');
    const runs = api.automations.runs.response.parse(
      await world
        .handle(
          'automations.runs',
          { burrow: 'burrow-hq' },
          undefined,
          'http://x/automation-runs?automation=aut_tracker',
        )
        ?.json(),
    );
    expect(runs.runs.length).toBeGreaterThan(0);
    expect(runs.runs.every((r) => r.automationId === 'aut_tracker')).toBe(true);
  });

  it('switches one off in memory', async () => {
    const world = createAutomationFixtures();
    const off = world.handle(
      'automations.setEnabled',
      { burrow: 'burrow-hq', id: 'aut_morning' },
      {
        body: JSON.stringify({ enabled: false }),
      },
    );
    expect(api.automations.setEnabled.response.parse(await off?.json()).automation.status).toBe('disabled');
    const list = api.automations.list.response.parse(
      await world.handle('automations.list', { burrow: 'burrow-hq' })?.json(),
    );
    expect(list.automations.find((a) => a.id === 'aut_morning')?.status).toBe('disabled');
  });

  it('has a house automation running in the house and one moving there from Whombat', async () => {
    const world = createAutomationFixtures();
    const body = api.automations.list.response.parse(
      await world.handle('automations.list', { burrow: 'burrow-hq' })?.json(),
    );
    expect(body.automations.flatMap((a) => (a.house ? [a.house.state] : []))).toEqual([
      'running_in_house',
      'moving_to_house',
    ]);
    const runs = api.automations.runs.response.parse(
      await world
        .handle(
          'automations.runs',
          { burrow: 'burrow-hq' },
          undefined,
          'http://x/automation-runs?automation=aut_garden',
        )
        ?.json(),
    );
    expect(runs.runs.every((r) => r.trigger.kind === 'house' && r.steps[0]?.kind === 'house')).toBe(true);
  });

  it('switches What Whombat watches for house automations in memory', async () => {
    const world = createAutomationFixtures();
    const read = async () =>
      api.house['automations.watch'].response.parse(
        await world.handle('house.automations.watch', { burrow: 'burrow-hq' })?.json(),
      );
    expect((await read()).checks).toHaveLength(3);
    world.handle(
      'house.automations.setWatch',
      { burrow: 'burrow-hq' },
      { body: JSON.stringify({ checkId: 'house.automation_refused', on: true }) },
    );
    expect((await read()).checks.find((c) => c.id === 'house.automation_refused')?.on).toBe(true);
  });

  it('words a house automation’s trigger and its checks in the box’s language, as the server does', async () => {
    const world = createAutomationFixtures({ locale: () => 'nl' });
    const runs = api.automations.runs.response.parse(
      await world
        .handle(
          'automations.runs',
          { burrow: 'burrow-hq' },
          undefined,
          'http://x/automation-runs?automation=aut_hall-lights',
        )
        ?.json(),
    );
    expect(runs.runs.length).toBeGreaterThan(0);
    expect(runs.runs.every((r) => r.trigger.summary.includes('zonsondergang'))).toBe(true);
    const watch = api.house['automations.watch'].response.parse(
      await world.handle('house.automations.watch', { burrow: 'burrow-hq' })?.json(),
    );
    expect(watch.checks.filter((c) => c.title.includes('huisautomatisering'))).toHaveLength(2);
  });
});
