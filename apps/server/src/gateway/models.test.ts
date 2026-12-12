import { MODEL_ID_MAX, PROVIDER_MODELS_MAX } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { listedChatgptModels } from './models';

describe('the gateway’s ChatGPT model list', () => {
  it('keeps visible Codex slugs in order, and only the effort levels Whombat accepts', () => {
    const models = [
      {
        slug: 'gpt-6.3-astra',
        visibility: 'list',
        supported_reasoning_levels: [
          { effort: 'ultra' },
          { effort: 'persistent' },
          null,
          { effort: 'low' },
          { effort: 'low' },
        ],
      },
      { slug: 'gpt-6.2-sol', visibility: 'hide' },
      { slug: 'gpt-6.2-sol', visibility: 'none' },
      { slug: 'gpt-6.2-astra', hidden: true },
      { slug: 'gpt-6.3-astra' },
      { slug: 'gpt-7-new' },
      { slug: 'bad\nname' },
      { slug: 'z'.repeat(MODEL_ID_MAX + 1) },
      null,
      {},
    ];
    expect(listedChatgptModels({ models })).toEqual([
      { id: 'gpt-6.3-astra', efforts: ['low', 'ultra'] },
      { id: 'gpt-7-new', efforts: null },
    ]);
  });

  it('filters a mixed OpenAI list and bounds the result', () => {
    const data = [
      'claude-opus-6',
      'gpt-image-2',
      'gpt-4o-realtime-preview',
      'gpt-4o-transcribe',
      'gpt-6.2-sol',
      'o3',
    ].map((id) => ({ id }));
    expect(listedChatgptModels({ data }).map((m) => m.id)).toEqual(['gpt-6.2-sol', 'o3']);
    const many = Array.from({ length: PROVIDER_MODELS_MAX + 1 }, (_, i) => ({ id: `gpt-6.${i}` }));
    expect(listedChatgptModels({ data: many })).toHaveLength(PROVIDER_MODELS_MAX);
    for (const body of [null, {}, { models: [null, false, 1] }, { data: {} }])
      expect(listedChatgptModels(body)).toEqual([]);
  });
});
