/**
 * A project's main parts for `/code` (docs/decisions/prompts.md): what Whombat takes from T3 Code's answer, which model a
 * look runs on, and what the apps are told about a project's row. Pure: no database, no T3 Code.
 */
import { PROMPT_PART_NAME_MAX, PROMPT_PARTS_MAX } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { PromptPartsRow } from '../db/schema/index';
import type { T3Provider } from '../t3code/providers';
import { LOOK_MAX_MS, partsOf, partsView, quickSeat } from './parts';

describe('the parts in a look’s answer', () => {
  it('reads the JSON around the words, and cleans names, lines and folders', () => {
    const answer = `Here they are:\n${JSON.stringify({
      parts: [
        {
          name: ' Server ',
          about: 'The API.',
          paths: ['./apps/server/', 'apps\\server\\src', '/etc', '../up', 'a/*'],
        },
        { name: 'server', about: 'Same name again.', paths: ['x'] },
        { name: 'N'.repeat(80), about: 7, paths: 'apps/web' },
        { about: 'No name.' },
      ],
    })}\nDone.`;
    expect(partsOf(answer)).toEqual([
      { name: 'Server', about: 'The API.', paths: ['apps/server', 'apps/server/src'] },
      { name: expect.stringMatching(/…$/), about: '', paths: [] },
    ]);
    expect(partsOf(answer)?.[1]?.name.length).toBe(PROMPT_PART_NAME_MAX);
  });

  it('keeps at most the limit, and finds none in words, broken JSON or an empty list', () => {
    const many = {
      parts: Array.from({ length: 20 }, (_, i) => ({ name: `Part ${i}`, about: '', paths: [] })),
    };
    expect(partsOf(JSON.stringify(many))).toHaveLength(PROMPT_PARTS_MAX);
    expect(partsOf('I couldn’t tell.')).toBeNull();
    expect(partsOf('{"parts": [')).toBeNull();
    expect(partsOf('{"parts": []}')).toBeNull();
    expect(partsOf(null)).toBeNull();
  });
});

describe('the model a look runs on', () => {
  const model = (id: string, efforts: string[] = []) => ({
    id,
    label: null,
    options: efforts.length ? [{ id: 'effort', values: efforts, default: null }] : [],
  });
  const provider = (instanceId: string, models: T3Provider['models']): T3Provider => ({
    instanceId,
    name: instanceId,
    models,
  });

  it('is Claude’s own fast model at its lowest effort, before another provider listing it', () => {
    const seat = quickSeat([
      provider('antigravity', [model('claude-sonnet-5-5', ['low', 'high'])]),
      provider('claudeAgent', [
        model('claude-opus-5-5', ['low']),
        model('claude-sonnet-5-5', ['low', 'high']),
      ]),
    ]);
    expect(seat).toEqual({
      instanceId: 'claudeAgent',
      model: 'claude-sonnet-5-5',
      options: [{ id: 'effort', value: 'low' }],
    });
  });

  it('else any model that thinks little, else T3 Code’s default', () => {
    expect(
      quickSeat([provider('codex', [model('gpt-6.1-sol', ['high']), model('gpt-6-luna', ['low', 'high'])])]),
    ).toMatchObject({ instanceId: 'codex', model: 'gpt-6-luna' });
    // “gemini” has “mini” in it, but isn't a small model.
    expect(quickSeat([provider('antigravity', [model('gemini-4-neon', ['high'])])])).toBeNull();
  });
});

describe('what the apps are told', () => {
  const now = new Date('2026-12-08T12:00:00.000Z');
  const row = (fields: Partial<PromptPartsRow>): PromptPartsRow => ({
    burrowId: 'b',
    projectId: 'p',
    parts: null,
    lookedAt: null,
    lookingSince: null,
    failedAt: null,
    updatedAt: now,
    ...fields,
  });
  const ago = (ms: number) => new Date(now.getTime() - ms);

  it('says a look runs only while it may, and that one which never came back found nothing', () => {
    expect(partsView(null, now)).toEqual({
      parts: null,
      lookedAt: null,
      looking: false,
      failed: false,
      t3: 'ready',
    });
    expect(partsView(row({ lookingSince: ago(60_000) }), now)).toMatchObject({
      looking: true,
      failed: false,
    });
    expect(partsView(row({ lookingSince: ago(LOOK_MAX_MS + 1) }), now)).toMatchObject({
      looking: false,
      failed: true,
    });
  });

  it('keeps the list it found while a new look runs or after one failed', () => {
    const parts = [{ name: 'Server', about: '', paths: ['apps/server'] }];
    const found = row({ parts, lookedAt: ago(3_600_000), failedAt: ago(60_000) });
    expect(partsView(found, now)).toMatchObject({
      parts,
      lookedAt: ago(3_600_000).toISOString(),
      failed: true,
    });
    expect(
      partsView({ ...found, failedAt: null, lookingSince: ago(1000) }, now, 'unreachable'),
    ).toMatchObject({
      parts,
      looking: true,
      t3: 'unreachable',
    });
  });
});
