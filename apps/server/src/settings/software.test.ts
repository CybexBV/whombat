import { SoftwareSetupSaved } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { setupHash } from '../software/setup';
import { softwareChange } from './software';

const model = (name: string) => ({ provider: 'codex', model: name, effort: 'high' });
const before = SoftwareSetupSaved.parse({
  updatedAt: null,
  kinds: {
    frontend: {
      builder: model('old'),
      reviewers: [model('review')],
      mustAgree: true,
      fallback: model('reserve'),
    },
    backend: { builder: model('other') },
  },
  council: { seats: [model('one'), model('two')], rounds: 2 },
  rules: { fullAccess: false, finishLines: [{ repo: 'garden/tools', finishLine: 'pr' }] },
});
function proposal(setup: unknown) {
  const change = softwareChange(before, { body: { setup } });
  if ('refused' in change) throw new Error(change.refused);
  return change;
}

describe('assistant software changes', () => {
  it('switches just one builder without resetting any other roles or standing rules', () => {
    const { input, lines } = proposal({ kinds: { frontend: { builder: model('new') } } });
    const { updatedAt, ...setup } = before;
    expect(input.body.setup).toEqual({
      ...setup,
      kinds: { ...before.kinds, frontend: { ...before.kinds.frontend, builder: model('new') } },
    });
    expect(input.body.expectedSetupHash).toBe(setupHash(before));
    expect(input.body.expectedSetupHash).not.toBe(setupHash({ ...input.body.setup, updatedAt }));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Frontend.*Builder.*old.*→.*new/);
  });
  it('shows explicit resets, removed list entries and rule changes', () => {
    const { lines } = proposal({
      kinds: { frontend: { builder: null, reviewers: [] } },
      rules: { fullAccess: true, finishLines: [] },
    });
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/old.*→ Default/);
    expect(lines[1]).toMatch(/review.*→ none/);
    expect(lines[2]).toContain('No → Yes');
    expect(lines[3]).toMatch(/garden\/tools.*→ none/);
  });
  it('refuses a second change that would be invisible in the preview', () => {
    const current = SoftwareSetupSaved.parse({
      updatedAt: null,
      kinds: { frontend: { builder: { ...model('old'), effort: null } } },
    });
    const setup = {
      kinds: { frontend: { builder: { ...model('old'), effort: 'Default' }, mustAgree: true } },
    };
    expect(softwareChange(current, { body: { setup } })).toHaveProperty('refused');
  });
  it('refuses no change and a card that would conceal some changes', () => {
    expect(softwareChange(before, { body: { setup: {} } })).toHaveProperty('refused');
    const finishLines = Array.from({ length: 11 }, (_, i) => ({
      repo: `garden/repo-${i}`,
      finishLine: 'pr',
    }));
    expect(softwareChange(before, { body: { setup: { rules: { finishLines } } } })).toHaveProperty('refused');
  });
});
