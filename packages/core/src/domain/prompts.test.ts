import { describe, expect, it } from 'vitest';
import {
  PROMPT_COUNCIL_LINES,
  PROMPT_DESCRIPTION_MAX,
  PROMPT_FOCUS_LINE,
  PROMPT_GO_ON_MARK,
  PROMPT_MERGE_MARK,
  PROMPT_OWN_IT_LINE,
  PROMPT_SAME_AI_MARK,
  PROMPT_SUBAGENT_LINES,
  PROMPT_SWARM_LINES,
  PROMPT_TEXT_MAX,
  PROMPT_TITLE_MAX,
  PROMPTS_MAX,
  PromptId,
  promptBadgesIn,
  promptBadgesShown,
  promptLastRun,
  promptLine,
  promptMayMerge,
  promptSkillsIn,
  promptTask,
  promptTitleFrom,
  STARTER_PROMPTS,
  starterPromptId,
  starterPromptOf,
  starterPrompts,
} from './prompts.js';

describe('the shipped prompts', () => {
  it('fit the limits, have ids of their own and are found by id', () => {
    const ids = STARTER_PROMPTS.map((s) => starterPromptId(s.key));
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of STARTER_PROMPTS) {
      expect(PromptId.safeParse(starterPromptId(s.key)).success).toBe(true);
      expect(starterPromptOf(starterPromptId(s.key))).toBe(s);
    }
    // Dutch words run longer than the English ones.
    for (const s of [...STARTER_PROMPTS, ...starterPrompts('nl')]) {
      expect(s.title.length, s.key).toBeLessThanOrEqual(PROMPT_TITLE_MAX);
      expect(s.description.length, s.key).toBeLessThanOrEqual(PROMPT_DESCRIPTION_MAX);
      expect(s.text.length, s.key).toBeLessThanOrEqual(PROMPT_TEXT_MAX);
    }
    // Shipping more must not take the person's own room.
    expect(PROMPTS_MAX - STARTER_PROMPTS.length).toBeGreaterThanOrEqual(30);
    expect(starterPromptOf('starter-nothing')).toBeNull();
    expect(starterPromptOf('prm_abcdefghijkl')).toBeNull();
  });

  it('each say what they do, sit in a group and name the skills their words ask for', () => {
    for (const s of STARTER_PROMPTS) {
      expect(s.description.length, s.key).toBeGreaterThan(0);
    }
    const of = (key: string) => starterPromptOf(starterPromptId(key));
    expect(of('swarm')).toMatchObject({ group: 'big', skills: ['delusional-mode', 'swarm', 'council'] });
    expect(of('swarm')?.ask?.question).toBeTruthy();
    expect(of('audit')).toMatchObject({ group: 'correct', skills: ['swarm', 'council'], ask: null });
    expect(of('refactor')?.skills).toEqual([]);
    expect(promptMayMerge({ group: 'big' })).toBe(false);
    expect(promptMayMerge({ group: 'speed' })).toBe(true);
    expect(promptSkillsIn('Gebruik de swarm-skill en je council-skill.')).toEqual(['swarm', 'council']);
    expect(promptSkillsIn('A swarm of bees and the council of elders.')).toEqual([]);
  });

  it('give their open points to a council, not to the person', () => {
    const text = (key: string) => starterPromptOf(starterPromptId(key))?.text ?? '';
    for (const key of ['audit', 'simplify', 'bugs', 'docs'])
      expect(text(key)).toContain(PROMPT_COUNCIL_LINES);
    expect(PROMPT_COUNCIL_LINES).toContain('council');
    // One that waits for the person's word keeps waiting for it.
    expect(text('agent-instructions')).not.toContain(PROMPT_COUNCIL_LINES);
  });

  it('carry the badges their words keep to', () => {
    // A swarm's words ask for the swarm skill; a few strong helpers' words never do; a council's name the council.
    for (const s of STARTER_PROMPTS) {
      const words = s.text;
      expect(promptBadgesShown(s.badges), s.key).toEqual(s.badges);
      expect(words.includes('swarm skill'), s.key).toBe(s.badges.includes('swarm'));
      if (s.badges.includes('subagents'))
        expect(words.includes(PROMPT_SUBAGENT_LINES) || /\bsubagents\b/.test(words), s.key).toBe(true);
      if (s.badges.includes('council')) expect(words, s.key).toContain('council skill');
    }
    expect(PROMPT_SWARM_LINES).toContain('swarm skill');
    // Timings helpers would skew: only the thread measures.
    expect(starterPromptOf(starterPromptId('faster'))?.text).toContain(PROMPT_SUBAGENT_LINES);
  });

  it('show only the badges an app knows, in one order, and read the person’s own from the skills their words ask for', () => {
    expect(promptBadgesShown(['council', 'later-badge', 'swarm', 'subagents'])).toEqual([
      'swarm',
      'subagents',
    ]);
    expect(promptBadgesIn('Use the council skill, then the swarm skill.')).toEqual(['swarm', 'council']);
    expect(promptBadgesIn('Ask a few subagents.')).toEqual([]);
  });
});

describe('what a thread is given', () => {
  it('is the prompt as written, with the ownership line and the last run only when they apply', () => {
    expect(promptTask({ text: '  Do it.  ', ownIt: false })).toBe('Do it.');
    const full = promptTask({ text: 'Do it.', ownIt: true }, '2026-11-10T09:00:00.000Z');
    expect(full.startsWith('Do it.\n\n')).toBe(true);
    expect(full).toContain(PROMPT_OWN_IT_LINE);
    expect(full).toContain('2026-11-10');
    expect(full).not.toContain(PROMPT_MERGE_MARK);
  });

  it('asks the thread for a pull request Whombat merges when the switch is on', () => {
    const task = promptTask({ text: 'Do it.', ownIt: false, merge: true });
    expect(task.startsWith('Do it.\n\n')).toBe(true);
    expect(task).toContain(PROMPT_MERGE_MARK);
    expect(task).toContain('pull request');
  });

  it('tells the thread to go on with its recommendations when the person chose it, after the merge lines', () => {
    const task = promptTask({ text: 'Do it.', ownIt: false, merge: true, goOn: true });
    expect(task).toContain(PROMPT_GO_ON_MARK);
    expect(task.indexOf(PROMPT_MERGE_MARK)).toBeLessThan(task.indexOf(PROMPT_GO_ON_MARK));
    expect(promptTask({ text: 'Do it.', ownIt: false })).not.toContain(PROMPT_GO_ON_MARK);
  });

  it('keeps the thread’s helpers on its own AI only when the person chose it', () => {
    expect(promptTask({ text: 'Do it.', ownIt: false, sameAi: true })).toContain(PROMPT_SAME_AI_MARK);
    expect(promptTask({ text: 'Do it.', ownIt: false })).not.toContain(PROMPT_SAME_AI_MARK);
  });

  it('puts the person’s answer under the prompt’s question, right after the words', () => {
    const task = promptTask({
      text: 'Challenge my idea, described below.',
      ownIt: true,
      answer: { question: 'What’s your idea?', answer: ' Drop the worker. ' },
    });
    expect(
      task.startsWith('Challenge my idea, described below.\n\nWhat’s your idea?\nDrop the worker.\n\n'),
    ).toBe(true);
    expect(task).toContain(PROMPT_OWN_IT_LINE);
  });

  it('points the thread at the parts the person chose, after the answer and before the switches', () => {
    const task = promptTask({
      text: 'Hunt for bugs.',
      ownIt: true,
      answer: { question: 'Where?', answer: 'Sign-in.' },
      focus: [
        { name: 'Server', about: 'The API.', paths: ['apps/server'] },
        { name: 'Contracts', about: '', paths: ['packages/core', 'packages/protocol'] },
      ],
    });
    const at = (part: string) => task.indexOf(part);
    expect(at('Sign-in.')).toBeLessThan(at('apps/server'));
    expect(at('packages/core, packages/protocol')).toBeLessThan(at(PROMPT_FOCUS_LINE));
    expect(at(PROMPT_FOCUS_LINE)).toBeLessThan(at(PROMPT_OWN_IT_LINE));
    expect(promptTask({ text: 'Hunt for bugs.', ownIt: false, focus: [] })).toBe('Hunt for bugs.');
  });

  it('names the chosen parts in Chat’s line after the project, counting past three', () => {
    expect(promptLine('Hunt for bugs', 'Whombat')).toBe('Hunt for bugs · Whombat');
    expect(promptLine('Hunt for bugs', 'Whombat', ['Server', 'Contracts'])).toBe(
      'Hunt for bugs · Whombat · Server, Contracts',
    );
    expect(promptLine('Hunt for bugs', 'Whombat', ['A', 'B', 'C', 'D', 'E'])).toBe(
      'Hunt for bugs · Whombat · A, B, C +2',
    );
  });

  it('finds when it last ran on a project', () => {
    const prompt = { runs: [{ projectId: 'p1', title: 'Whombat', at: '2026-11-10T09:00:00.000Z' }] };
    expect(promptLastRun(prompt, 'p1')).toBe('2026-11-10T09:00:00.000Z');
    expect(promptLastRun(prompt, 'p2')).toBeNull();
  });
});

describe('the words around a prompt', () => {
  it('titles kept words by their first line', () => {
    expect(promptTitleFrom('Check the links.\nThen report.')).toBe('Check the links');
    const long = promptTitleFrom(`${'word '.repeat(40)}end`);
    expect(long.length).toBeLessThanOrEqual(PROMPT_TITLE_MAX);
    expect(long.endsWith('…')).toBe(true);
  });
});
