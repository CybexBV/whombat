import { describe, expect, it } from 'vitest';
import { chosenAi, providerOptions, providersOf } from './providers';

/** T3 Code's `orchestrator_capabilities`, as T3 Code 0.1.7 answers it (trimmed). */
const CAPABILITIES = {
  providers: [
    {
      providerInstanceId: 'codex',
      displayName: 'Codex',
      models: [
        {
          id: 'gpt-6.1-sol',
          options: [
            { id: 'reasoningEffort', values: ['low', 'high', 'xhigh', 'max'] },
            { id: 'serviceTier', values: ['default', 'priority'], default: 'priority' },
          ],
        },
        { id: 'gpt-6-astra', options: [{ id: 'reasoningEffort', values: ['low', 'high', 'xhigh'] }] },
      ],
      constraints: [],
    },
    {
      providerInstanceId: 'claudeAgent',
      displayName: 'Claude',
      models: [
        {
          id: 'claude-opus-5-5',
          label: 'Claude Opus 5.5',
          options: [
            { id: 'effort', values: ['low', 'xhigh'] },
            { id: 'fastMode', values: [false, true] },
          ],
        },
      ],
      constraints: [],
    },
    {
      providerInstanceId: 'cursor',
      displayName: 'Cursor',
      models: [],
      constraints: ['Provider instance is disabled.'],
    },
    {
      providerInstanceId: 'grok',
      displayName: 'Grok',
      models: [{ id: 'grok-build' }],
      constraints: ['Provider instance is disabled.'],
    },
    {
      providerInstanceId: 'muse',
      displayName: 'Muse Code',
      models: [
        {
          id: 'muse-wonder-1.0',
          label: 'Muse Wonder 1.0',
          options: [{ id: 'reasoningEffort', values: ['high', 'max'] }],
        },
        {
          id: 'muse-wonder-full-1.0',
          label: 'Muse Wonder Full 1.0',
          options: [{ id: 'reasoningEffort', values: ['high', 'xhigh', 'max'] }],
        },
      ],
      constraints: [],
    },
  ],
};

describe('what T3 Code can run', () => {
  const providers = providersOf(CAPABILITIES);

  it('lists only what T3 Code can run now for Settings: models with their efforts and defaults', () => {
    const options = providerOptions(providers);
    expect(options.map((p) => p.id)).toEqual(['codex', 'claudeAgent', 'muse']);
    expect(options[0]?.models[0]).toMatchObject({
      id: 'gpt-6.1-sol',
      label: 'GPT 6.1 Sol',
      efforts: ['low', 'high', 'xhigh', 'max'],
    });
  });

  it('reads a thought level as the model’s effort', () => {
    const antigravity = {
      providerInstanceId: 'antigravity',
      displayName: 'Antigravity',
      models: [
        {
          id: 'gemini-4-neon',
          label: 'Gemini 4 Neon',
          options: [{ id: 'thought_level', values: ['low', 'high', 'xhigh'], default: 'high' }],
        },
      ],
      constraints: [],
    };
    expect(providerOptions(providersOf({ providers: [antigravity] }))[0]?.models[0]).toMatchObject({
      efforts: ['low', 'high', 'xhigh'],
      defaultEffort: 'high',
    });
  });

  it('says which models have a fast tier, and whether it is on unless chosen', () => {
    const options = providerOptions(providers);
    expect(options[0]?.models.map((m) => m.fast)).toEqual([true, null]);
    expect(options[1]?.models[0]?.fast).toBe(false);
  });

  it('takes a task’s AI the person chose, with only the options they chose', () => {
    expect(
      chosenAi(providers, { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high', fast: false }),
    ).toEqual({
      provider: 'codex',
      model: 'gpt-6.1-sol',
      modelLabel: 'GPT 6.1 Sol',
      options: [
        { id: 'reasoningEffort', value: 'high' },
        { id: 'serviceTier', value: 'default' },
      ],
    });
    expect(
      chosenAi(providers, { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: null, fast: true })
        ?.options,
    ).toEqual([{ id: 'fastMode', value: true }]);
    expect(
      chosenAi(providers, { provider: 'codex', model: 'gpt-6-astra', effort: null, fast: null })?.options,
    ).toEqual([]);
    // A model T3 Code can't run, or an effort it doesn't take: refused.
    expect(chosenAi(providers, { provider: 'codex', model: 'gpt-5', effort: null, fast: null })).toBeNull();
    expect(
      chosenAi(providers, { provider: 'codex', model: 'gpt-6.1-sol', effort: 'ultra', fast: null }),
    ).toBeNull();
  });
});
