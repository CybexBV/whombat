import type { CouncilProviderOption, SoftwareModel, SoftwareSetup } from '@whombat/core';
import { defaultSoftwareSetup } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  effortChoices,
  isMissing,
  kindIsDefault,
  missingModels,
  modelGroups,
  modelKey,
  modelLine,
  nextModel,
  pickModel,
  setupProblem,
  withFinishLineAdded,
  withKind,
} from './softwareModel';

const OPTIONS: CouncilProviderOption[] = [
  {
    id: 'claudeAgent',
    name: 'Claude',
    models: [
      { id: 'opus', label: 'Opus', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
      { id: 'sonnet', label: 'Sonnet', efforts: [], defaultEffort: null },
    ],
  },
  {
    id: 'codex',
    name: 'Codex',
    models: [{ id: 'gpt', label: 'GPT', efforts: ['low', 'high'], defaultEffort: 'low' }],
  },
];

const OPUS: SoftwareModel = {
  provider: 'claudeAgent',
  model: 'opus',
  effort: 'high',
  providerName: 'Claude',
  modelLabel: 'Opus',
};
const GONE: SoftwareModel = {
  provider: 'muse',
  model: 'm1',
  effort: null,
  providerName: 'Muse Code',
  modelLabel: 'Muse One',
};
const word = (effort: string | null) => (effort ? `Default (${effort})` : 'Default');

describe('Software development: the pickers', () => {
  it('groups T3 Code’s models by provider and keeps a saved one it no longer lists, marked', () => {
    expect(modelGroups(OPTIONS, null).map((g) => [g.provider, g.choices.map((c) => c.label)])).toEqual([
      ['Claude', ['Opus', 'Sonnet']],
      ['Codex', ['GPT']],
    ]);
    const groups = modelGroups(OPTIONS, GONE, [modelKey(OPUS)]);
    expect(groups.at(-1)).toEqual({
      provider: 'Muse Code',
      choices: [{ value: modelKey(GONE), label: 'Muse One', missing: true }],
    });
    expect(groups[0]?.choices[0]).toMatchObject({ label: 'Opus', taken: true });
  });

  it('lists a model’s efforts with Default first, and keeps a saved effort it no longer takes', () => {
    expect(effortChoices(OPTIONS, OPUS, word).map((e) => e.value)).toEqual(['', 'low', 'medium', 'high']);
    expect(effortChoices(OPTIONS, OPUS, word)[0]?.label).toBe('Default (High)');
    expect(effortChoices(OPTIONS, { ...OPUS, model: 'sonnet', effort: null }, word)).toEqual([]);
    const old = effortChoices(OPTIONS, { ...OPUS, effort: 'ultra' }, word);
    expect(old.at(-1)).toMatchObject({ value: 'ultra', missing: true });
  });

  it('picks a model with T3 Code’s names at its own effort, and keeps the saved one as it was', () => {
    expect(pickModel(OPTIONS, 'codex\ngpt')).toEqual({
      provider: 'codex',
      model: 'gpt',
      effort: null,
      providerName: 'Codex',
      modelLabel: 'GPT',
    });
    expect(pickModel(OPTIONS, modelKey(GONE), GONE)).toBe(GONE);
    expect(pickModel(OPTIONS, 'nobody\nnothing')).toBeNull();
  });

  it('reads a model in words, from what was kept while T3 Code can’t be asked', () => {
    expect(modelLine(OPUS, OPTIONS)).toBe('Opus · High');
    expect(modelLine(GONE, null)).toBe('Muse One');
  });

  it('prefers a provider not picked yet for the next reviewer or seat', () => {
    expect(nextModel(OPTIONS, [OPUS])?.provider).toBe('codex');
    expect(nextModel(OPTIONS, [])?.model).toBe('opus');
  });
});

describe('Software development: the setup', () => {
  it('leaves a kind out once it is all Default again', () => {
    const base = defaultSoftwareSetup();
    const set = withKind(base, 'backend', (k) => ({ ...k, builder: OPUS }));
    expect(set.kinds.backend?.builder).toEqual(OPUS);
    expect(kindIsDefault(set.kinds.backend)).toBe(false);
    const back = withKind(set, 'backend', (k) => ({ ...k, builder: null }));
    expect(back.kinds).toEqual({});
  });

  it('turns must-agree off when the last reviewer goes', () => {
    const base = withKind(defaultSoftwareSetup(), 'frontend', (k) => ({
      ...k,
      reviewers: [OPUS],
      mustAgree: true,
    }));
    const none = withKind(base, 'frontend', (k) => ({ ...k, reviewers: [] }));
    expect(none.kinds.frontend).toBeUndefined();
  });

  it('marks the saved models T3 Code can’t run now, wherever they move', () => {
    const setup: SoftwareSetup = withKind(defaultSoftwareSetup(), 'bugfix', (k) => ({
      ...k,
      builder: OPUS,
      reviewers: [OPUS, GONE],
    }));
    const missing = missingModels(setup, [{ where: 'reviewer', kind: 'bugfix', index: 1 }]);
    expect(isMissing(missing, GONE)).toBe(true);
    expect(isMissing(missing, OPUS)).toBe(false);
    expect(isMissing(missing, null)).toBe(false);
  });

  it('adds a finish line for a repository not listed yet, and says when one can’t be kept', () => {
    const one = withFinishLineAdded(defaultSoftwareSetup(), ['example/app', 'example/site']);
    const two = withFinishLineAdded(one, ['example/app', 'example/site']);
    expect(two.rules.finishLines.map((r) => r.repo)).toEqual(['example/app', 'example/site']);
    expect(setupProblem(two)).toBeNull();
    const typed = withFinishLineAdded(two, ['example/app']);
    expect(setupProblem(typed)).toBe('badRepo');
    const twice = {
      ...two,
      rules: {
        ...two.rules,
        finishLines: [...two.rules.finishLines, { repo: 'Example/App', finishLine: 'beta' as const }],
      },
    };
    expect(setupProblem(twice)).toBe('repoTwice');
  });
});
