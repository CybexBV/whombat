import { describe, expect, it } from 'vitest';
import {
  PROMPT_COUNCIL_LINES,
  PROMPT_DESCRIPTION_MAX,
  PROMPT_MERGE_MARK,
  PROMPT_OWN_IT_LINE,
  PROMPT_SWARM_LINES,
  PROMPT_TEXT_MAX,
  PROMPT_TITLE_MAX,
  PromptId,
  promptLastRun,
  promptMayMerge,
  promptSkillsIn,
  promptTask,
  promptTitleFrom,
  STARTER_PROMPTS,
  starterPromptId,
  starterPromptOf,
} from './prompts.js';

describe('the shipped prompts', () => {
  it('fit the limits, have ids of their own and are found by id', () => {
    const ids = STARTER_PROMPTS.map((s) => starterPromptId(s.key));
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of STARTER_PROMPTS) {
      expect(PromptId.safeParse(starterPromptId(s.key)).success).toBe(true);
      expect(s.title.length).toBeLessThanOrEqual(PROMPT_TITLE_MAX);
      expect(s.text.length).toBeLessThanOrEqual(PROMPT_TEXT_MAX);
      expect(starterPromptOf(starterPromptId(s.key))).toBe(s);
    }
    expect(starterPromptOf('starter-nothing')).toBeNull();
    expect(starterPromptOf('prm_abcdefghijkl')).toBeNull();
  });

  it('each say what they do, sit in a group and name the skills their words ask for', () => {
    for (const s of STARTER_PROMPTS) {
      expect(s.description.length, s.key).toBeGreaterThan(0);
      expect(s.description.length, s.key).toBeLessThanOrEqual(PROMPT_DESCRIPTION_MAX);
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

  it('split the reading of a whole repository over helpers, and let a council check the security fixes', () => {
    const of = (key: string) => starterPromptOf(starterPromptId(key));
    for (const key of ['audit', 'bugs', 'security', 'docs']) {
      expect(of(key)?.text, key).toContain(PROMPT_SWARM_LINES);
      expect(of(key)?.skills, key).toEqual(['swarm', 'council']);
    }
    expect(PROMPT_SWARM_LINES).toContain('swarm skill');
    // One mind, step by step, or timings parallel helpers would skew: these stay single.
    for (const key of ['refactor', 'faster', 'faster-build', 'prune-tests', 'dependencies'])
      expect(of(key)?.text, key).not.toContain(PROMPT_SWARM_LINES);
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
