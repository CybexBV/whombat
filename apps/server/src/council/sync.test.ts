import { describe, expect, it } from 'vitest';
import { providersOf, satSeatsOf } from './members';
import { councilFromCapabilities, syncedCouncilOf, syncSeat } from './sync';

const PROVIDERS = providersOf({
  providers: [
    {
      providerInstanceId: 'codex',
      displayName: 'Codex',
      models: [
        {
          id: 'gpt-6.2-sol',
          label: 'GPT 6.2 Sol',
          options: [{ id: 'reasoningEffort', values: ['low', 'medium', 'high', 'xhigh'] }],
        },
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
          options: [{ id: 'effort', values: ['low', 'medium', 'high', 'xhigh'] }],
        },
        {
          id: 'claude-haiku-5-5',
          label: 'Claude Haiku 5.5',
          options: [{ id: 'effort', values: ['low', 'medium', 'high'] }],
        },
      ],
      constraints: [],
    },
    {
      providerInstanceId: 'antigravity',
      displayName: 'Antigravity',
      models: [
        {
          id: 'gemini-4-neon',
          label: 'Gemini 4 Neon',
          options: [{ id: 'thought_level', values: ['low', 'medium', 'high', 'xhigh'] }],
        },
        {
          id: 'claude-haiku-5-5',
          label: 'Claude Haiku 5.5',
          options: [{ id: 'thought_level', values: ['low', 'medium', 'high'] }],
        },
      ],
      constraints: [],
    },
  ],
});

describe('T3 Code council sync parsing', () => {
  const now = 1_700_000_000_000;

  it('parses the council skill JSON (including fenced output) and resolves names and efforts', () => {
    const answer = [
      '```json',
      JSON.stringify({
        seats: [
          { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'xhigh' },
          { provider: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' },
        ],
        rounds: 4,
        target: null,
      }),
      '```',
    ].join('\n');
    const synced = syncedCouncilOf(answer, PROVIDERS, now);
    expect(synced).toEqual({
      seats: [
        {
          provider: 'claudeAgent',
          model: 'claude-opus-5-5',
          effort: 'xhigh',
          providerName: 'Claude',
          modelLabel: 'Claude Opus 5.5',
        },
        {
          provider: 'antigravity',
          model: 'gemini-4-neon',
          effort: 'xhigh',
          providerName: 'Antigravity',
          modelLabel: 'Gemini 4 Neon',
        },
      ],
      rounds: 4,
      target: null,
      syncedAt: now,
    });
    // Maps back to T3 Code option ids (`effort` for Claude, `thought_level` for Antigravity).
    expect(satSeatsOf(synced?.seats ?? [], PROVIDERS)).toEqual([
      { provider: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'xhigh' }] },
      { provider: 'antigravity', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'xhigh' }] },
    ]);
  });

  it('accepts `members` with `providerInstanceId` and `options` objects, and keeps unavailable seats truthfully', () => {
    const body = {
      council: {
        members: [
          { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'xhigh' } },
          { providerInstanceId: 'muse', model: 'muse-wonder-full-1.0', options: { reasoningEffort: 'high' } },
        ],
        rounds: 3,
        target: 8.5,
      },
    };
    const synced = councilFromCapabilities(body, PROVIDERS, now);
    expect(synced).toEqual({
      seats: [
        {
          provider: 'claudeAgent',
          model: 'claude-opus-5-5',
          effort: 'xhigh',
          providerName: 'Claude',
          modelLabel: 'Claude Opus 5.5',
        },
        { provider: 'muse', model: 'muse-wonder-full-1.0', effort: 'high' },
      ],
      rounds: 3,
      target: 8.5,
      syncedAt: now,
    });
  });

  it('records an explicit empty seat list when no council skill is installed, and rejects invalid answers', () => {
    expect(syncedCouncilOf('{"seats":[],"rounds":null,"target":null}', PROVIDERS, now)).toEqual({
      seats: [],
      rounds: null,
      target: null,
      syncedAt: now,
    });
    // Only one company is not a valid council.
    expect(
      syncedCouncilOf(
        JSON.stringify({
          seats: [
            { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'xhigh' },
            { provider: 'claudeAgent', model: 'claude-haiku-5-5', effort: 'high' },
          ],
        }),
        PROVIDERS,
        now,
      ),
    ).toBeNull();
    expect(syncedCouncilOf('not json', PROVIDERS, now)).toBeNull();
    expect(councilFromCapabilities({ providers: [] }, PROVIDERS, now)).toBeNull();
  });

  it('picks a fast, low-effort model on Claude directly for reading the council skill', () => {
    expect(syncSeat(PROVIDERS)).toEqual({
      instanceId: 'claudeAgent',
      model: 'claude-haiku-5-5',
      options: [{ id: 'effort', value: 'low' }],
    });
  });
});
