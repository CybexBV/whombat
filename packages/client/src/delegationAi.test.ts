import type { CouncilProviderOption, DelegationAi } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  delegationAiChoice,
  delegationAiDraft,
  delegationAiLine,
  delegationAiMenu,
  delegationAiOf,
  effortWord,
  sameDelegationAi,
  withAiModel,
} from './delegationAi';

const OPTIONS: CouncilProviderOption[] = [
  {
    id: 'codex',
    name: 'Codex',
    models: [
      {
        id: 'gpt-6.1-sol',
        label: 'GPT 6.1 Sol',
        efforts: ['low', 'high', 'xhigh'],
        defaultEffort: 'low',
        fast: true,
      },
    ],
  },
  {
    id: 'claudeAgent',
    name: 'Claude',
    models: [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['high', 'xhigh'], defaultEffort: 'high' },
      {
        id: 'claude-haiku-5-5',
        label: 'Claude Haiku 5.5',
        efforts: ['low'],
        defaultEffort: null,
        fast: null,
      },
    ],
  },
];

const OPUS: DelegationAi = {
  provider: 'claudeAgent',
  model: 'claude-opus-5-5',
  label: 'Claude Opus 5.5',
  effort: 'xhigh',
  fast: null,
};
const SOL: DelegationAi = {
  provider: 'codex',
  model: 'gpt-6.1-sol',
  label: 'GPT 6.1 Sol',
  effort: 'high',
  fast: true,
};

describe('the AI chosen for T3 Code', () => {
  it('reads as the model, its effort, and Fast when on', () => {
    expect(delegationAiLine(OPUS)).toBe('Claude Opus 5.5 · Extra high');
    expect(delegationAiLine(SOL)).toBe('GPT 6.1 Sol · High · Fast');
    expect(delegationAiLine({ ...SOL, effort: null, fast: false })).toBe('GPT 6.1 Sol');
    expect(delegationAiLine(null)).toBeNull();
  });

  it('offers the models T3 Code runs, their efforts and the fast tier where there is one', () => {
    const menu = delegationAiMenu(OPTIONS, delegationAiDraft(SOL), SOL);
    expect(menu.models.map((m) => m.key)).toEqual([
      'codex/gpt-6.1-sol',
      'claudeAgent/claude-opus-5-5',
      'claudeAgent/claude-haiku-5-5',
    ]);
    expect(menu.selected).toBe('codex/gpt-6.1-sol');
    expect(menu.efforts.filter((e) => e.on).map((e) => e.value)).toEqual(['high']);
    expect(menu.fast).toBe(true);
    // Opus has no fast tier; nothing chosen shows the model's own effort.
    const opus = delegationAiMenu(
      OPTIONS,
      withAiModel(OPTIONS, delegationAiDraft(null), 'claudeAgent/claude-opus-5-5'),
      null,
    );
    expect(opus.fast).toBeNull();
    expect(opus.efforts.find((e) => e.on)?.value).toBe('high');
    // The default: no efforts, no fast tier.
    expect(delegationAiMenu(OPTIONS, delegationAiDraft(null), null)).toMatchObject({
      selected: '',
      efforts: [],
      fast: null,
    });
  });

  it('keeps an effort the next model takes, and sends the default as null', () => {
    const draft = withAiModel(OPTIONS, delegationAiDraft(OPUS), 'codex/gpt-6.1-sol');
    expect(draft).toEqual({ provider: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh', fast: null });
    expect(withAiModel(OPTIONS, draft, 'claudeAgent/claude-haiku-5-5').effort).toBeNull();
    expect(delegationAiChoice(draft)).toEqual({
      provider: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'xhigh',
      fast: null,
    });
    expect(delegationAiChoice(withAiModel(OPTIONS, draft, ''))).toBeNull();
    // A fast tier left to the model goes as the model's own, so the card says Fast when it runs fast.
    expect(delegationAiChoice(draft, OPTIONS)?.fast).toBe(true);
    expect(delegationAiOf(OPTIONS, draft)?.fast).toBe(true);
  });

  it('shows a choice as T3 Code names it, right away', () => {
    const draft = withAiModel(OPTIONS, delegationAiDraft(null), 'claudeAgent/claude-opus-5-5');
    expect(delegationAiOf(OPTIONS, { ...draft, fast: true })).toEqual({ ...OPUS, effort: null });
    expect(delegationAiOf(OPTIONS, delegationAiDraft(null))).toBeNull();
    expect(sameDelegationAi(OPUS, { ...OPUS })).toBe(true);
    expect(sameDelegationAi(OPUS, SOL)).toBe(false);
    expect(sameDelegationAi(null, undefined)).toBe(true);
  });

  it('still shows a chosen model T3 Code no longer runs, so it can be changed', () => {
    const gone = { ...SOL, model: 'gpt-5', label: 'GPT 5' };
    expect(delegationAiMenu(OPTIONS, delegationAiDraft(gone), gone).models[0]).toMatchObject({
      label: 'GPT 5',
    });
  });
});

describe('an effort', () => {
  it('reads in words, also the ones only T3 Code’s models take', () => {
    expect(effortWord('xhigh')).toBe('Extra high');
    expect(effortWord('ultrathink')).toBe('Ultrathink');
    expect(effortWord('turbo')).toBe('Turbo');
    expect(effortWord(null)).toBeNull();
  });
});
