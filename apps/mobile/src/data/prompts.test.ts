/**
 * The person's prompts on the phone (prompts-phone.md): what `/` offers, the picker's states, the Settings line, the
 * editor's draft and what Save sends, the AI line, when bringing Whombat's prompts back shows.
 */
import { defaultSlashCommands, promptWords } from '@whombat/client';
import {
  PROMPT_ASK_MAX,
  PROMPT_DESCRIPTION_MAX,
  PROMPT_TEXT_MAX,
  PROMPT_TITLE_MAX,
  type Prompt,
  STARTER_PROMPTS,
  starterPromptId,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { COUNCIL_PROVIDER_OPTIONS } from '../fixtures/councilSetups';
import {
  canRestorePrompts,
  codePromptDetail,
  codePromptList,
  promptAiFromMenu,
  promptAiLine,
  promptCanSave,
  promptChoice,
  promptDraftBody,
  promptDraftFor,
  promptListLine,
  promptPickerView,
  slashCommandRows,
  slashQuery,
  slashRows,
  spokenParts,
} from './prompts';

const now = new Date(2026, 10, 12, 15, 0);
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

function prompt(over: Partial<Prompt> = {}): Prompt {
  return {
    id: 'prm_one',
    title: 'Find what’s broken',
    description: null,
    text: 'Read this entire project.\nThen fix it.',
    group: 'yours',
    ask: null,
    skills: [],
    badges: [],
    onRepository: true,
    ownIt: false,
    merge: false,
    ai: null,
    starter: false,
    edited: false,
    runs: [],
    updatedAt: null,
    ...over,
  };
}

const starters = (): Prompt[] =>
  STARTER_PROMPTS.map((s) =>
    prompt({
      id: starterPromptId(s.key),
      title: s.title,
      description: s.description,
      text: s.text,
      group: s.group,
      ask: s.ask,
      skills: [...s.skills],
      badges: [...s.badges],
      starter: true,
    }),
  );

describe('/ in the composer', () => {
  it('reads a / and one word, nothing else', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/te')).toBe('te');
    expect(slashQuery('/skill do it')).toBeNull();
    expect(slashQuery('hi /te')).toBeNull();
    expect(slashQuery('/te\n')).toBeNull();
  });

  it('offers the prompts that match, with their first line', () => {
    const rows = slashRows(starters(), '/pru');
    expect(rows?.map((r) => r.title)).toEqual(['Prune the tests']);
    expect(rows?.[0]?.preview).not.toContain('\n');
    expect(slashRows(starters(), '/zzz')).toBeNull();
    expect(slashRows(starters(), 'hello')).toBeNull();
    expect(slashRows([], '/')).toBeNull();
  });

  it('offers default slash commands matching a `/` word, hiding /code without T3 Code', () => {
    const withT3 = defaultSlashCommands({ promptsAvailable: true, t3Connected: true });
    expect(slashCommandRows(withT3, '/co')?.map((c) => c.id)).toEqual(['code', 'council']);
    expect(slashCommandRows(withT3, '/zzz')).toBeNull();
    expect(slashCommandRows(withT3, 'hello')).toBeNull();
    const withoutT3 = defaultSlashCommands({ promptsAvailable: true, t3Connected: false });
    expect(slashCommandRows(withoutT3, '/')?.map((c) => c.id)).toEqual([
      'prompt',
      'automate',
      'remind',
      'remember',
    ]);
  });

  it('puts words in the draft or asks which repository', () => {
    expect(promptChoice({ onRepository: false })).toBe('draft');
    expect(promptChoice({ onRepository: true })).toBe('repository');
  });
});

describe('/code’s list and a prompt’s view', () => {
  const list = () => [
    ...starters(),
    prompt({
      id: 'prm_mine',
      title: 'Tidy the sync',
      runs: [{ projectId: 'a', title: 'Whombat', at: daysAgo(1) }],
    }),
  ];

  it('offers All and each section there is, and a chip shows only its section', () => {
    const all = codePromptList(list(), '', 'all');
    expect(all.chips.map((c) => c.id)).toEqual([
      'all',
      'recent',
      'clean',
      'correct',
      'speed',
      'docs',
      'big',
      'yours',
    ]);
    expect(all.groups.map((g) => g.id)).toEqual([
      'recent',
      'clean',
      'correct',
      'speed',
      'docs',
      'big',
      'yours',
    ]);
    const big = codePromptList(list(), '', 'big');
    expect(big.chips.find((c) => c.on)?.id).toBe('big');
    expect(big.groups.map((g) => g.id)).toEqual(['big']);
    expect(big.groups[0]?.lines.every((l) => l.big)).toBe(true);
    // A chip whose section is gone counts as All; the chips stay while something is typed.
    expect(codePromptList(starters(), '', 'yours').chips[0]?.on).toBe(true);
    expect(codePromptList(list(), 'zzz', 'all')).toMatchObject({ groups: [] });
    expect(codePromptList(list(), 'zzz', 'all').chips).toHaveLength(8);
  });

  it('marks the ones that ask, keeps keys unique and shows the description', () => {
    const { groups } = codePromptList(list(), '', 'all');
    const lines = groups.flatMap((g) => g.lines);
    expect(new Set(lines.map((l) => l.key)).size).toBe(lines.length);
    const asking = lines.filter((l) => l.asks);
    expect(asking.length).toBeGreaterThan(0);
    expect(asking.every((l) => l.label.includes(l.asks ?? '-'))).toBe(true);
    const mine = lines.find((l) => l.key === 'yours-prm_mine');
    expect(mine?.summary).toBe('Read this entire project.');
    expect(groups[0]?.lines.map((l) => l.id)).toEqual(['prm_mine']);
  });

  it('joins a label’s parts with one full stop each', () => {
    expect(spokenParts(['Swarm', 'Finds alternatives.', null, 'Never merges by itself'])).toBe(
      'Swarm. Finds alternatives. Never merges by itself',
    );
    expect(spokenParts(['Which part?', ' ', 'Big'])).toBe('Which part? Big');
  });

  it('a prompt’s view: its group, the skills, where it ran, and no description', () => {
    const d = codePromptDetail(
      prompt({
        skills: ['swarm'],
        group: 'big',
        runs: [{ projectId: 'b', title: 'Fusebox', at: daysAgo(3) }],
      }),
      now,
    );
    expect(d).toMatchObject({
      group: promptWords().code.groups.big,
      big: true,
      description: null,
      firstLine: 'Read this entire project.',
      skills: ['swarm'],
      ran: ['Fusebox · Ran 3 days ago'],
    });
  });
});

describe('which repository', () => {
  const projects = [
    { id: 'a', title: 'Whombat', folder: null },
    { id: 'b', title: 'Fusebox', folder: '~/Code/fusebox' },
  ];
  const ran = prompt({ runs: [{ projectId: 'a', title: 'Whombat', at: daysAgo(3) }] });

  it('asks T3 Code first, then lists the ones it ran on first', () => {
    expect(promptPickerView(ran, undefined, false, '', now).kind).toBe('loading');
    const view = promptPickerView(ran, { projects, t3: 'ready' }, false, '', now);
    expect(view.kind === 'rows' && view.rows.map((r) => [r.id, r.ran])).toEqual([
      ['a', 'Ran 3 days ago'],
      ['b', null],
    ]);
  });

  it('says when there are none, none by that name, or why T3 Code has none', () => {
    expect(promptPickerView(ran, { projects: [], t3: 'ready' }, false, '', now)).toEqual({
      kind: 'empty',
      text: promptWords().pickEmpty,
    });
    expect(promptPickerView(ran, { projects, t3: 'ready' }, false, 'zz', now)).toMatchObject({
      text: promptWords().pickNone,
    });
    expect(promptPickerView(ran, { projects: null, t3: 'not_connected' }, false, '', now)).toEqual({
      kind: 't3',
      text: promptWords().t3.not_connected,
    });
    expect(promptPickerView(ran, undefined, true, '', now)).toMatchObject({ kind: 't3' });
  });
});

describe('Settings → You → Prompts', () => {
  it('shows the first line and the latest run', () => {
    const line = promptListLine(
      prompt({
        runs: [
          { projectId: 'b', title: 'Fusebox', at: daysAgo(3) },
          { projectId: 'a', title: 'Whombat', at: daysAgo(9) },
        ],
      }),
      now,
    );
    expect(line.preview).toBe('Read this entire project.');
    expect(line.ran).toBe('Ran 3 days ago · Fusebox');
    expect(promptListLine(prompt(), now).ran).toBeNull();
    expect(promptListLine(prompt({ description: 'Finds bugs.' }), now).preview).toBe('Finds bugs.');
  });

  it('offers Whombat’s prompts back when T3 Code is connected and one is gone or changed', () => {
    expect(canRestorePrompts(starters())).toBe(false);
    expect(canRestorePrompts(starters().slice(1))).toBe(true);
    expect(canRestorePrompts(starters().slice(1), false)).toBe(false);
    expect(canRestorePrompts(starters().map((p, i) => (i === 2 ? { ...p, edited: true } : p)))).toBe(true);
  });
});

describe('the editor', () => {
  it('opens on a prompt, on a message’s words, or empty', () => {
    expect(promptDraftFor(prompt({ ownIt: true }))).toMatchObject({
      title: 'Find what’s broken',
      ownIt: true,
    });
    const fromMessage = promptDraftFor(null, '  Check the backups.\nAll of them. ');
    expect(fromMessage).toMatchObject({
      title: 'Check the backups',
      text: 'Check the backups.\nAll of them.',
    });
    expect(fromMessage.onRepository).toBe(false);
    expect(promptDraftFor(null).onRepository).toBe(true);
    expect(promptDraftFor(null, null, false).onRepository).toBe(false);
  });

  it('saves only a title and words that fit, once something changed', () => {
    const original = promptDraftFor(prompt());
    expect(promptCanSave(original, original)).toBe(false);
    expect(promptCanSave({ ...original, title: 'Audit' }, original)).toBe(true);
    expect(promptCanSave({ ...original, title: ' ' }, null)).toBe(false);
    expect(promptCanSave({ ...original, title: 'x'.repeat(PROMPT_TITLE_MAX + 1) }, null)).toBe(false);
    expect(promptCanSave({ ...original, text: 'x'.repeat(PROMPT_TEXT_MAX + 1) }, null)).toBe(false);
    expect(promptCanSave(promptDraftFor(null, 'Hello'), null)).toBe(true);
    expect(promptCanSave({ ...original, description: 'Finds bugs.' }, original)).toBe(true);
    expect(promptCanSave({ ...original, ask: 'x'.repeat(PROMPT_ASK_MAX + 1) }, null)).toBe(false);
    expect(promptCanSave({ ...original, description: 'x'.repeat(PROMPT_DESCRIPTION_MAX + 1) }, null)).toBe(
      false,
    );
  });

  it('opens on the description and the question, empty when there are none', () => {
    const asks = prompt({ description: 'Finds bugs.', ask: { question: 'Which part?', hint: 'The sync' } });
    expect(promptDraftFor(asks)).toMatchObject({ description: 'Finds bugs.', ask: 'Which part?' });
    expect(promptDraftFor(prompt())).toMatchObject({ description: '', ask: '' });
  });

  it('sends the ownership switch, the merge and the AI only for a repository', () => {
    const ai = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high', fast: null };
    const draft = {
      title: ' T ',
      description: ' ',
      text: ' Words ',
      ask: ' Which branch? ',
      onRepository: false,
      ownIt: true,
      merge: true,
      ai,
    };
    expect(promptDraftBody(draft)).toEqual({
      title: 'T',
      text: 'Words',
      onRepository: false,
      ownIt: false,
      merge: false,
      ai: null,
    });
    expect(promptDraftBody({ ...draft, onRepository: true })).toMatchObject({
      ownIt: true,
      merge: true,
      ai,
      ask: 'Which branch?',
    });
    expect(promptDraftBody({ ...draft, description: ' Tidies up. ' }).description).toBe('Tidies up.');
    // Empty and never set: left out, so a Whombat from before descriptions takes it; cleared: sent as none.
    const saved = { ...draft, description: 'Was', ask: 'Was?', onRepository: true };
    expect(promptDraftBody({ ...draft, onRepository: true, ask: '' }, saved)).toMatchObject({
      description: null,
      ask: null,
    });
  });

  it('names the AI as T3 Code does, or its default', () => {
    expect(promptAiLine(null, COUNCIL_PROVIDER_OPTIONS)).toBe(promptWords().aiDefault);
    const line = promptAiLine(
      { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'xhigh', fast: null },
      COUNCIL_PROVIDER_OPTIONS,
    );
    expect(line).toContain('Claude Opus 5.5');
    expect(promptAiLine({ provider: 'x', model: 'gone-1', effort: null, fast: null }, null)).toBe('gone-1');
    expect(
      promptAiFromMenu(
        { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high', fast: null },
        COUNCIL_PROVIDER_OPTIONS,
      ),
    ).toMatchObject({ provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' });
    expect(promptAiFromMenu({ provider: null, model: null, effort: null, fast: null }, [])).toBeNull();
  });
});
