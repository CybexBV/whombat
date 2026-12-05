import { defaultSoftwareSetup, type SoftwareKindSetup } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { ownModelsKey, stageModelsOf, stageSetup, withModels } from './models';
import { newMilestone } from './record';

const sol = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' };
const opus = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high' };
const kind = (k: Partial<SoftwareKindSetup>): SoftwareKindSetup => ({
  builder: null,
  reviewers: [],
  mustAgree: false,
  fallback: null,
  ...k,
});

describe('a project’s models', () => {
  const setup = { ...defaultSoftwareSetup(), kinds: { backend: kind({ builder: sol }), design: kind({}) } };

  it('take Settings for each stage, the project’s own where it has one, and leave out what is all Default', () => {
    expect(stageModelsOf(setup, {})).toEqual({ backend: kind({ builder: sol }) });
    expect(stageModelsOf(setup, { software: { frontend: kind({ builder: opus }) } })).toEqual({
      backend: kind({ builder: sol }),
      frontend: kind({ builder: opus }),
    });
    expect(stageModelsOf(null, {})).toEqual({});
  });

  it('are copied only onto milestones not started yet', () => {
    const queued = newMilestone({ stepId: 's1', stages: ['backend'], doneCheck: 'ok' });
    const running = newMilestone({ stepId: 's2', stages: ['backend'], doneCheck: 'ok', state: 'running' });
    const [a, b] = withModels([queued, running], { backend: kind({ builder: sol }) });
    expect(stageSetup(a as typeof queued, 'backend').builder).toEqual(sol);
    expect(b?.software).toBeUndefined();
    expect(stageSetup(running, 'backend')).toEqual(kind({}));
  });

  it('keep an older roadmap’s fingerprint when the project has none of its own', () => {
    expect(ownModelsKey({})).toBeNull();
    expect(ownModelsKey({ software: {} })).toBeNull();
    expect(ownModelsKey({ software: { backend: kind({ builder: sol }) } })).not.toBeNull();
  });
});
