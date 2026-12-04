/** What a refused or failed switch of a device in House says on the run page (docs/decisions/house-moving.md). */
import type { HouseStep } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import type { LeasedRun } from './engine/step-ops';
import { houseStepProblemOf, recoverHouseStep } from './house-step';
import type { AutomationStepRow } from './store';

vi.mock('../i18n/locale', async (original) => ({
  ...(await original<typeof import('../i18n/locale')>()),
  burrowLocale: async () => 'en',
}));

describe('houseStepProblemOf', () => {
  it('names a device gone, a source not answering, the owner rule and anything else', () => {
    expect(houseStepProblemOf('not_found')).toBe('gone');
    expect(houseStepProblemOf('owner_only')).toBe('owner_only');
    for (const code of ['not_answering', 'not_reached', 'unavailable', 'source_changed'])
      expect(houseStepProblemOf(code)).toBe('not_answering');
    expect(houseStepProblemOf('not_confirmed')).toBe('not_confirmed');
    expect(houseStepProblemOf('refused')).toBe('failed');
    expect(houseStepProblemOf(null)).toBe('failed');
  });
});

describe('a house step found running after a restart', () => {
  const step = (onError: 'stop' | 'continue'): HouseStep => ({
    id: 'off',
    kind: 'house',
    retries: 0,
    deviceName: 'Living room lamp',
    step: {
      kind: 'capability',
      deviceId: 'hdv_lamp01',
      capabilityId: 'hcp_lamp01',
      command: { kind: 'turn_off' },
      onError,
    },
  });

  it('is marked not confirmed and never sent again, however long ago it went out', async () => {
    for (const [onError, state] of [
      ['continue', 'skipped'],
      ['stop', 'failed'],
    ] as const) {
      const commits: Record<string, unknown>[] = [];
      const send = vi.fn();
      const lease = {
        services: { pipeline: { commit: send } },
        run: { burrowId: 'bur_maple', publishedById: 'prn_mara' },
        commit: async (op: Record<string, unknown>) => {
          commits.push(op);
        },
      } as unknown as LeasedRun;
      await recoverHouseStep(lease, { idx: 3 } as AutomationStepRow, step(onError));
      expect(send).not.toHaveBeenCalled();
      expect(commits).toEqual([expect.objectContaining({ op: 'settle', idx: 3, state, from: ['running'] })]);
      expect(String(commits[0]?.error)).toContain('Living room lamp');
    }
  });
});
