/**
 * The model a provider says answered, read by this runner's list so a turn that named no model reports the list's own
 * id (and so its label) for what the account's default resolved to.
 */
import { claudeModelsFrom } from '@whombat/agent-runtime';
import type { DispatchContext } from '@whombat/core';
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
