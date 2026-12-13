import { type ProviderModel, THREAD_TITLE_READ_MAX } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { retitleOutcome, titleContext, titleRuntime } from './rules';

const model = (id: string, efforts: ProviderModel['efforts'] = []): ProviderModel => ({
  id,
  label: id,
  description: null,
  efforts,
  isDefault: false,
});

describe('the model a title is written on', () => {
  it('is the provider’s smallest, with its least effort', () => {
    expect(titleRuntime('claude', null)).toEqual({ provider: 'claude', model: 'haiku' });
    expect(titleRuntime('claude', [model('opus', ['low', 'high']), model('haiku', ['low', 'high'])])).toEqual(
      {
        provider: 'claude',
        model: 'haiku',
        effort: 'low',
      },
    );
    expect(
      titleRuntime('codex', [model('gpt-6.1-sol', ['low', 'high']), model('gpt-6-luna', ['low', 'medium'])]),
    ).toEqual({ provider: 'codex', model: 'gpt-6-luna', effort: 'low' });
  });

  it('falls back to the background model, then the default, and leaves a local model as it is', () => {
    expect(titleRuntime('codex', [model('gpt-6.1-sol')], 'gpt-6.1-mini')).toEqual({
      provider: 'codex',
      model: 'gpt-6.1-mini',
    });
    expect(titleRuntime('codex', null)).toEqual({ provider: 'codex' });
    expect(titleRuntime('local', [model('qwen')])).toEqual({ provider: 'local' });
  });
});

describe('what the title turn reads', () => {
  it('keeps the first message, then the person’s newest words, then the assistant’s, in order', () => {
    const long = 'x'.repeat(3000);
    const ctx = titleContext('refresh', 'Old', [
      { who: 'person', text: '  first\n question ', files: 0 },
      { who: 'assistant', text: long, files: 0 },
      { who: 'person', text: '', files: 2 },
      { who: 'assistant', text: '', files: 0 },
      { who: 'person', text: 'y'.repeat(2000), files: 0 },
      { who: 'person', text: 'z'.repeat(2000), files: 0 },
      { who: 'person', text: 'w'.repeat(2000), files: 0 },
    ]);
    expect(ctx.lines[0]).toEqual({ who: 'person', text: 'first question' });
    expect(ctx.lines.some((l) => l.text === '(sent a file)')).toBe(true);
    expect(ctx.lines.reduce((n, l) => n + l.text.length, 0)).toBeLessThanOrEqual(THREAD_TITLE_READ_MAX);
    // The person's newest messages come before the assistant's long one.
    expect(ctx.lines.at(-1)?.text.startsWith('w')).toBe(true);
    expect(ctx.lines.some((l) => l.who === 'assistant')).toBe(false);
    expect(ctx).toMatchObject({ turn: 'refresh', previous: 'Old', cut: true });
  });

  it('reads nothing of an empty thread', () => {
    expect(titleContext('first', null, [{ who: 'person', text: ' ', files: 0 }])).toEqual({
      turn: 'first',
      previous: null,
      lines: [],
      cut: false,
    });
  });
});

describe('how a refresh came out', () => {
  it('says new, same, failed, or later while the turn runs', () => {
    expect(retitleOutcome('A', { title: 'B', state: 'done' })).toBe('new');
    expect(retitleOutcome('A', { title: 'A', state: 'done' })).toBe('same');
    expect(retitleOutcome('A', { title: 'A', state: 'failed' })).toBe('failed');
    expect(retitleOutcome('A', { title: 'A', state: 'writing' })).toBe('later');
    expect(retitleOutcome(null, null)).toBe('later');
  });
});
