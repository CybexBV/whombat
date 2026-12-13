/**
 * The model a provider says answered, read by this runner's list so a turn that named no model reports the list's own
 * id (and so its label) for what the account's default resolved to.
 */
import { claudeModelsFrom, type TurnInput } from '@whombat/agent-runtime';
import type { DispatchContext, ProviderModel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { TurnDeps } from './deps';
import { TurnModel } from './model';

function turnModel(models: ReturnType<typeof claudeModelsFrom>): TurnModel {
  const ctx = { agent: { runtime: { fast: null } } } as unknown as DispatchContext;
  const registry = { models: () => models } as unknown as TurnDeps['registry'];
  return new TurnModel({ ctx, deps: { registry } }, 'claude', false, undefined);
}

describe('TurnModel.answeredId', () => {
  // Claude Code's own list: aliases with the API ids they stand for.
  const models = claudeModelsFrom([
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default' },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus' },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5[1m]', displayName: 'Sonnet' },
  ]);

  it('names the list entry the answering model stands for', () => {
    const model = turnModel(models);
    expect(model.answeredId('opus')).toBe('opus');
    expect(model.answeredId('claude-opus-5-5')).toBe('opus');
    // The answer names the model without the 1M window it was picked with.
    expect(model.answeredId('claude-sonnet-5-5')).toBe('sonnet');
  });

  it('keeps the provider’s own name when the list doesn’t have it', () => {
    expect(turnModel(models).answeredId('claude-haiku-5-5')).toBe('claude-haiku-5-5');
    expect(turnModel(null).answeredId(' claude-opus-5-5 ')).toBe('claude-opus-5-5');
  });
});

describe('TurnModel.apply compaction metadata', () => {
  const codexModels: ProviderModel[] = [
    {
      id: 'gpt-6-sol',
      label: 'GPT-6 Sol',
      description: null,
      efforts: ['low', 'medium', 'high'],
      isDefault: true,
      contextWindow: 200_000,
    },
    {
      id: 'gpt-6-luna',
      label: 'GPT-6 Luna',
      description: null,
      efforts: ['low', 'medium'],
      isDefault: false,
      contextWindow: 128_000,
    },
  ];

  it('uses server modelContextWindow and summaryModel, and drops server window on model fallback', () => {
    const ctx = {
      dispatch: { trigger: 'dm', mode: 'reply' },
      agent: { runtime: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'xhigh', fast: null } },
      modelContextWindow: 272_000,
      summaryModel: 'gpt-6-luna',
    } as unknown as DispatchContext;
    const registry = { models: () => codexModels } as unknown as TurnDeps['registry'];
    const tm = new TurnModel({ ctx, deps: { registry } }, 'codex', true, 'gpt-6.3-astra');

    const input = { model: 'gpt-6.3-astra' } as TurnInput;
    tm.apply(input);
    expect(input.contextWindow).toBe(272_000);
    expect(input.summaryModel).toBe('gpt-6-luna');

    // On fallback to the tool's default, the refused model's server window is cleared.
    input.model = 'gpt-6-sol';
    tm.apply(input, { fallback: true });
    expect(input.contextWindow).toBe(200_000);
    expect(input.summaryModel).toBe('gpt-6-luna');
  });

  it('derives summaryModel from runner models when the server omitted it', () => {
    const ctx = {
      dispatch: { trigger: 'dm', mode: 'reply' },
      agent: { runtime: { provider: 'codex', model: 'gpt-6-sol', effort: 'medium', fast: null } },
    } as unknown as DispatchContext;
    const registry = { models: () => codexModels } as unknown as TurnDeps['registry'];
    const tm = new TurnModel({ ctx, deps: { registry } }, 'codex', false, 'gpt-6-sol');

    const input = { model: 'gpt-6-sol' } as TurnInput;
    tm.apply(input);
    expect(input.contextWindow).toBe(200_000);
    expect(input.summaryModel).toBe('gpt-6-luna');
  });
});
