import { defaultSlashCommands } from '@whombat/client';
import { type Prompt, STARTER_PROMPTS } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { COUNCIL_PROVIDER_OPTIONS } from '../../app/councilSetupFixtures';
import type { SkillCommand } from '../messaging/model';
import {
  promptAiLine,
  promptDraftOf,
  promptRunLine,
  promptSaveBody,
  promptsMissing,
  restoreOffered,
  slashOptions,
} from './promptsModel';

const prompt = (title: string, extra: Partial<Prompt> = {}): Prompt => ({
  id: `prm_${title.toLowerCase().replace(/[^a-z]/g, '')}xxxxxx`.slice(0, 16),
  title,
  description: null,
  text: `${title} words`,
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
  ...extra,
});

const skill = (name: string): SkillCommand => ({
  name,
  description: `${name} skill`,
  agentId: 'prn_agent',
  agentName: 'Neo',
  insert: `/${name} `,
});

describe('the `/` list with default commands and skills', () => {
  const commands = defaultSlashCommands({ promptsAvailable: true, t3Connected: true });
  const skills = [skill('pdf'), skill('code-review')];

  it('matches the start of a command’s name and a skill’s name', () => {
    const found = slashOptions(commands, skills, 'co');
    expect(found.map((o) => (o.kind === 'command' ? o.command.name : o.skill.name))).toEqual([
      'code',
      'council',
      'code-review',
    ]);
    expect(slashOptions(commands, skills, 'zzz')).toEqual([]);
  });
});

describe('a prompt in Settings', () => {
  const now = new Date('2026-11-12T12:00:00Z');

  it('names its latest run and where', () => {
    const ran = prompt('Find what’s broken', {
      runs: [
        { projectId: 'p1', title: 'Fusebox', at: '2026-11-09T10:00:00Z' },
        { projectId: 'p2', title: 'Acme Desk', at: '2026-11-01T10:00:00Z' },
      ],
    });
    const line = promptRunLine(ran, now);
    expect(line).toContain('3 days ago');
    expect(line).toContain('Fusebox');
    expect(line).not.toContain('Acme Desk');
    expect(promptRunLine(prompt('Never'), now)).toBeNull();
  });

  it('offers to bring back Whombat’s prompts only when T3 Code is connected and one is missing or changed', () => {
    const all = STARTER_PROMPTS.map((s) => prompt(s.title, { starter: true }));
    expect(restoreOffered(all)).toBe(false);
    expect(restoreOffered([...all, prompt('Mine')])).toBe(false);
    expect(restoreOffered(all.slice(1))).toBe(true);
    expect(restoreOffered(all.slice(1), false)).toBe(false);
    expect(restoreOffered(all.map((p, i) => (i === 2 ? { ...p, edited: true } : p)))).toBe(true);
  });
});

describe('the editor’s draft', () => {
  it('takes a message’s words, its title from the first line, and respects T3 Code availability', () => {
    const draft = promptDraftOf(null, '  Check the backups.\nAll of them.  ');
    expect(draft.title).toBe('Check the backups');
    expect(draft.text).toBe('Check the backups.\nAll of them.');
    expect(draft.onRepository).toBe(false);
    expect(promptDraftOf(null).onRepository).toBe(true);
    expect(promptDraftOf(null, '', false).onRepository).toBe(false);
  });

  it('sends ownership, the merge, the AI and the question only for a repository, and refuses empty fields', () => {
    const ai = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high', fast: null };
    const draft = {
      title: ' T ',
      description: '',
      text: ' words ',
      ask: ' Which branch? ',
      onRepository: false,
      ownIt: true,
      merge: true,
      ai,
    };
    expect(promptSaveBody(draft)).toEqual({
      body: {
        title: 'T',
        text: 'words',
        onRepository: false,
        ownIt: false,
        merge: false,
        ai: null,
      },
    });
    expect(promptSaveBody({ ...draft, onRepository: true, description: ' One line. ' })).toMatchObject({
      body: { description: 'One line.', ask: 'Which branch?', ownIt: true, merge: true, ai },
    });
    // Empty and never set: left out, so a Whombat from before descriptions takes it; cleared: sent as none.
    expect(promptSaveBody({ ...draft, onRepository: true, ask: '  ' })).not.toHaveProperty('body.ask');
    expect(
      promptSaveBody(
        { ...draft, onRepository: true, ask: '  ' },
        { description: 'Was', ask: { question: 'Was?', hint: null } },
      ),
    ).toMatchObject({ body: { description: null, ask: null } });
    expect(promptSaveBody({ ...draft, title: ' ' })).toEqual({ problem: 'title' });
    expect(promptSaveBody({ ...draft, text: '' })).toEqual({ problem: 'text' });
  });

  it('keeps a prompt’s description and question in its draft', () => {
    const asks = prompt('Swarm', { description: 'Many hands.', ask: { question: 'What task?', hint: null } });
    expect(promptDraftOf(asks)).toMatchObject({ description: 'Many hands.', ask: 'What task?' });
    expect(promptDraftOf(prompt('Plain'))).toMatchObject({ description: '', ask: '' });
  });

  it('names the chosen AI as T3 Code does, and nothing for its default', () => {
    const line = promptAiLine(
      { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high', fast: true },
      COUNCIL_PROVIDER_OPTIONS,
    );
    expect(line).toContain('GPT 6.1 Sol');
    expect(line).toContain('Fast');
    expect(promptAiLine({ provider: 'x', model: 'm-1', effort: null, fast: null }, null)).toBe('m-1');
    expect(promptAiLine(null, COUNCIL_PROVIDER_OPTIONS)).toBeNull();
  });
});

describe('a Whombat without prompts', () => {
  it('reads `unknown_op` and a missing route as no prompts, other failures as errors', () => {
    expect(promptsMissing({ code: 'unknown_op', status: 404 })).toBe(true);
    expect(promptsMissing({ status: 501 })).toBe(true);
    expect(promptsMissing({ status: 500, code: 'internal' })).toBe(false);
    expect(promptsMissing(null)).toBe(false);
  });
});
