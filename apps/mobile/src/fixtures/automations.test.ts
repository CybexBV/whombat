import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { createAutomationFixtures } from './automations';

describe('the demo world’s automations (AP-6312)', () => {
  it('lists three valid automations, one with a run waiting for a yes', async () => {
    const world = createAutomationFixtures();
    const res = world.handle('automations.list', { burrow: 'burrow-hq' });
    const body = api.automations.list.response.parse(await res?.json());
    expect(body.automations.map((a) => a.glance?.source)).toEqual(['tracker', 'github', 'schedule']);
    // Each has a definition, so its page says what happens step by step.
    expect(body.automations.every((a) => a.definition !== null)).toBe(true);
    expect(body.automations.some((a) => a.lastRun?.waitingOn === 'approval')).toBe(true);
  });
});
