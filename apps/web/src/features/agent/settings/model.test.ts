import { describe, expect, it } from 'vitest';
import { validateAgentKey, validateAgentPart } from '../parts';
import { modelSavedText, sameDraft } from './model';

describe('Model & provider’s save toast (AP-1129)', () => {
  const claude = { provider: 'claude' } as const;
  it('names what changed: the provider, its model and effort, or both', () => {
    expect(modelSavedText('Banjo', claude, { ...claude, model: 'sonnet', effort: null })).toBe(
      'Updated Banjo’s model and effort.',
    );
    expect(modelSavedText('Banjo', claude, { provider: 'codex', model: null, effort: null })).toBe(
      'Updated Banjo’s AI provider.',
    );
    expect(modelSavedText('Banjo', claude, { provider: 'codex', model: null, effort: 'high' })).toBe(
      'Updated Banjo’s AI provider, model and effort.',
    );
    expect(modelSavedText('Banjo', claude, { provider: 'local', model: 'qwen3:32b', effort: null })).toBe(
      'Updated Banjo’s AI provider and model.',
    );
    const local = { provider: 'local' } as const;
    expect(modelSavedText('Banjo', local, { ...local, model: 'qwen3:32b', effort: null })).toBe(
      'Updated Banjo’s model.',
    );
  });
});

describe('drafts (AP-385)', () => {
  it('compares drafts by value', () => {
    expect(sameDraft({ keys: { a: true, b: false } }, { keys: { b: false, a: true } })).toBe(true);
    expect(sameDraft({ name: 'Banjo', job: undefined }, { name: 'Banjo' })).toBe(true);
    expect(sameDraft({ keys: { a: true } }, { keys: { a: false } })).toBe(false);
  });
});

describe('older agent settings addresses', () => {
  it('reads the parts they named, and a key row’s id', () => {
    expect(validateAgentPart('keys')).toBe('keys');
    expect(validateAgentPart('profile')).toBeUndefined();
    expect(validateAgentPart('danger')).toBeUndefined();
    expect(validateAgentKey('deploy')).toBe('deploy');
    expect(validateAgentKey('Not a key')).toBeUndefined();
  });
});
