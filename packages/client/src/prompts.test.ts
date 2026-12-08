import { describe, expect, it } from 'vitest';
import {
  chatPrompts,
  codePrompts,
  defaultSlashCommands,
  promptAiProviders,
  promptFocus,
  promptPartsShown,
  promptPreview,
  promptProjectRows,
  promptRanWord,
  promptSlug,
  promptsFor,
  settingsPrompts,
  slashCommandsFor,
  togglePromptPart,
  withAiProvider,
} from './prompts';

const prompts = [{ title: 'Find what’s broken' }, { title: 'Prune the tests' }, { title: 'Hunt for bugs' }];

describe('prompts after /', () => {
  it('offers every prompt for nothing typed, and by a word of the title otherwise', () => {
    expect(promptsFor(prompts)).toHaveLength(3);
    expect(promptsFor(prompts, 'te').map((p) => p.title)).toEqual(['Prune the tests']);
    expect(promptsFor(prompts, 'find-wh').map((p) => p.title)).toEqual(['Find what’s broken']);
    expect(promptsFor(prompts, 'zzz')).toEqual([]);
  });

  it('reads a title as a slug without its apostrophe, and cuts a preview to the first line', () => {
    expect(promptSlug('Find what’s broken')).toBe('find-whats-broken');
    expect(promptPreview('One line.\n\nMore.')).toBe('One line.');
    expect(promptPreview('x'.repeat(200), 20)).toHaveLength(20);
  });
});

describe('the projects a prompt can run on', () => {
  const projects = [
    { id: 'p1', title: 'Whombat', folder: '/home/j/Code/Whombat' },
    { id: 'p2', title: 'fusebox', folder: null },
    { id: 'p3', title: 'Kiwi', folder: null },
  ];
  const prompt = {
    runs: [
      { projectId: 'p3', title: 'Kiwi', at: '2026-11-12T09:00:00.000Z' },
      { projectId: 'p1', title: 'Whombat', at: '2026-11-10T09:00:00.000Z' },
    ],
  };

  it('puts those it ran on first, the latest at the top, then the rest by title', () => {
    expect(promptProjectRows(prompt, projects).map((p) => p.id)).toEqual(['p3', 'p1', 'p2']);
    expect(promptProjectRows(null, projects).map((p) => p.id)).toEqual(['p2', 'p3', 'p1']);
    // Searching matches titles and folders.
    expect(promptProjectRows(prompt, projects, 'FUSE').map((p) => p.id)).toEqual(['p2']);
    expect(promptProjectRows(prompt, projects, 'code/whom').map((p) => p.id)).toEqual(['p1']);
  });

  it('says how long ago it ran', () => {
    const now = new Date(2026, 10, 12, 15, 0);
    expect(promptRanWord(new Date(2026, 10, 12, 8, 0).toISOString(), now)).toBe('Ran today');
    expect(promptRanWord(new Date(2026, 10, 11, 23, 0).toISOString(), now)).toBe('Ran yesterday');
    expect(promptRanWord(new Date(2026, 10, 9, 8, 0).toISOString(), now)).toBe('Ran 3 days ago');
    expect(promptRanWord(new Date(2026, 9, 3, 8, 0).toISOString(), now)).toBe('Ran on 3 Oct');
  });
});

describe('default slash commands', () => {
  it('offers /code and /council only when T3 Code is connected, and everyday commands for everyone', () => {
    const withT3 = defaultSlashCommands({ promptsAvailable: true, t3Connected: true });
    expect(withT3.map((c) => c.id)).toEqual(['code', 'council', 'prompt', 'automate', 'remind', 'remember']);

    const withoutT3 = defaultSlashCommands({ promptsAvailable: true, t3Connected: false });
    expect(withoutT3.map((c) => c.id)).toEqual(['prompt', 'automate', 'remind', 'remember']);

    const olderBox = defaultSlashCommands({ promptsAvailable: false, t3Connected: false });
    expect(olderBox.map((c) => c.id)).toEqual(['automate', 'remind', 'remember']);
  });

  it('filters commands by prefix and localizes descriptions and prefixes in Dutch', () => {
    const nl = defaultSlashCommands({ promptsAvailable: true, t3Connected: true, locale: 'nl-NL' });
    expect(slashCommandsFor(nl, 'co').map((c) => c.id)).toEqual(['code', 'council']);
    expect(slashCommandsFor(nl, 'rem').map((c) => c.id)).toEqual(['remind', 'remember']);
    expect(nl.find((c) => c.id === 'automate')?.insert).toContain('automatisering');
    expect(nl.find((c) => c.id === 'council')?.insert).toContain('raad');
  });

  it('separates repository prompts from everyday prompts and hides repo prompts in Settings without T3 Code', () => {
    const items = [
      { id: '1', onRepository: true },
      { id: '2', onRepository: false },
    ];
    expect(codePrompts(items).map((p) => p.id)).toEqual(['1']);
    expect(chatPrompts(items).map((p) => p.id)).toEqual(['2']);
    expect(settingsPrompts(items, false).map((p) => p.id)).toEqual(['2']);
    expect(settingsPrompts(items, true).map((p) => p.id)).toEqual(['1', '2']);
    expect(settingsPrompts(items, null).map((p) => p.id)).toEqual(['1', '2']);
  });
});

describe('the launcher’s provider step', () => {
  const options = [
    {
      id: 'claude',
      name: 'Claude',
      models: [
        { id: 'opus', label: 'Opus', efforts: ['high', 'xhigh'], defaultEffort: 'high' },
        { id: 'fable', label: 'Fable', efforts: ['high'], defaultEffort: 'high' },
      ],
    },
    {
      id: 'codex',
      name: 'Codex',
      models: [{ id: 'sol', label: 'Sol', efforts: ['low'], defaultEffort: 'low' }],
    },
  ];
  const none = { provider: null, model: null, effort: null, fast: null };

  it('lists the providers, and only the chosen one’s models', () => {
    expect(promptAiProviders(options, none)).toEqual({
      providers: [
        { id: 'claude', name: 'Claude', on: false },
        { id: 'codex', name: 'Codex', on: false },
      ],
      models: [],
    });
    const fable = { provider: 'claude', model: 'fable', effort: null, fast: null };
    const view = promptAiProviders(options, fable);
    expect(view.providers.map((p) => p.on)).toEqual([true, false]);
    expect(view.models.map((m) => [m.label, m.on])).toEqual([
      ['Opus', false],
      ['Fable', true],
    ]);
  });

  it('starts another provider on its first model, keeps the same one’s and goes back to the default', () => {
    const opus = withAiProvider(options, none, 'claude');
    expect(opus).toMatchObject({ provider: 'claude', model: 'opus' });
    const xhigh = { ...opus, effort: 'xhigh' };
    expect(withAiProvider(options, xhigh, 'claude')).toBe(xhigh);
    // Sol takes no xhigh: the effort goes back to the model's own.
    expect(withAiProvider(options, xhigh, 'codex')).toMatchObject({
      provider: 'codex',
      model: 'sol',
      effort: null,
    });
    expect(withAiProvider(options, xhigh, null)).toEqual(none);
  });
});

describe('a project’s parts in /code', () => {
  const parts = [
    { name: 'Server', about: 'The API.', paths: ['apps/server'] },
    { name: 'Web app', about: 'The screens.', paths: ['apps/web'] },
    { name: 'Contracts', about: 'Shared shapes.', paths: ['packages/core'] },
  ];
  const heard = { parts: null, lookedAt: null, looking: false, failed: false, t3: 'ready' as const };

  it('shows the list while a look runs again, else the look, a failed look or T3 Code’s absence', () => {
    expect(promptPartsShown(null)).toEqual({ kind: 'waiting' });
    expect(promptPartsShown({ ...heard, looking: true })).toEqual({ kind: 'looking' });
    expect(promptPartsShown({ ...heard, failed: true })).toEqual({ kind: 'failed' });
    expect(promptPartsShown({ ...heard, t3: 'not_connected' })).toEqual({ kind: 't3', t3: 'not_connected' });
    expect(
      promptPartsShown({ ...heard, parts, looking: true, lookedAt: '2026-12-01T09:00:00.000Z' }),
    ).toMatchObject({ kind: 'list', looking: true, lookedAt: '2026-12-01T09:00:00.000Z' });
  });

  it('sends the ticked parts in the list’s order, and nothing for the whole project', () => {
    const ticked = togglePromptPart(togglePromptPart([], 'Contracts'), 'Server');
    expect(promptFocus(parts, ticked).map((p) => p.name)).toEqual(['Server', 'Contracts']);
    expect(promptFocus(parts, togglePromptPart(ticked, 'Server')).map((p) => p.name)).toEqual(['Contracts']);
    expect(promptFocus(parts, [])).toEqual([]);
    // A part the list no longer has is left out.
    expect(promptFocus(parts.slice(0, 1), ticked).map((p) => p.name)).toEqual(['Server']);
    expect(promptFocus(null, ticked)).toEqual([]);
  });
});
