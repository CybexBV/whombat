import { describe, expect, it } from 'vitest';
import { childrenOf, roundOfTitle, scoreOf, verdictOf } from './council-threads';

const LEAD = 'thread:project:p1:lead';
const listed = (over: Record<string, unknown>) => ({
  threadId: 'c1',
  title: 'Council · GPT 6.1 Sol · look 1',
  status: 'running',
  providerInstanceId: 'codex',
  model: 'gpt-6.1-sol',
  itemCount: 3,
  createdAt: '2026-11-13T10:00:00.000Z',
  updatedAt: '2026-11-13T10:01:00.000Z',
  parentThreadId: LEAD,
  relationshipToParent: 'subagent',
  ...over,
});

describe('a member’s answer lines', () => {
  it('reads the last score and verdict', () => {
    const answer =
      'The layout works.\n\nEnd with `Score: n/10`.\n\nScore: 7.5/10\nVerdict: changes needed\nMust fix:\n- x';
    expect(scoreOf(answer)).toBe(7.5);
    expect(verdictOf(answer)).toBe('changes');
  });

  it('takes Markdown around the lines', () => {
    expect(scoreOf('**Score:** 8 / 10')).toBe(8);
    expect(scoreOf('- Score: 9 out of 10')).toBe(9);
    expect(verdictOf('**Verdict: agree**')).toBe('agree');
    expect(verdictOf('Verdict: disagree')).toBe('changes');
  });

  it('is no score rather than a guess', () => {
    expect(scoreOf('I would give it about 8.')).toBeNull();
    expect(scoreOf('Score: 12/10')).toBeNull();
    expect(verdictOf('Looks good to me.')).toBeNull();
  });

  it('rounds to halves', () => {
    expect(scoreOf('Score: 8,7/10')).toBe(8.5);
  });
});

describe('the lead thread’s children', () => {
  it('are its subagent threads only, oldest first', () => {
    const body = {
      threads: [
        listed({ threadId: 'late', createdAt: '2026-11-13T10:05:00.000Z' }),
        listed({ threadId: 'other', parentThreadId: 'thread:project:p1:someone-else' }),
        listed({ threadId: 'own', relationshipToParent: null }),
        listed({ threadId: 'early' }),
      ],
    };
    expect(childrenOf(body, LEAD).map((c) => c.threadId)).toEqual(['early', 'late']);
    expect(childrenOf({}, LEAD)).toEqual([]);
  });

  it('leave out a subagent of the lead’s own AI program, which rests forever', () => {
    const body = { threads: [listed({ threadId: 'native', creationSource: 'provider', status: 'idle' })] };
    expect(childrenOf(body, LEAD)).toEqual([]);
    expect(childrenOf({ threads: [listed({ threadId: 'task', creationSource: 'mcp' })] }, LEAD)).toHaveLength(
      1,
    );
  });

  it('leave out a helper the lead started for its own work', () => {
    const body = {
      threads: [
        listed({ threadId: 'helper', title: 'Make the buttons taller' }),
        listed({ threadId: 'named', title: 'Council · GPT 6.1 Sol · check 1' }),
        listed({ threadId: 'loose', title: 'Design review (Muse)' }),
      ],
    };
    expect(
      childrenOf(body, LEAD)
        .map((c) => c.threadId)
        .sort(),
    ).toEqual(['loose', 'named']);
  });
});

describe('a reviewer’s title', () => {
  it('names its round', () => {
    expect(roundOfTitle('Council · Claude Fable 5.2 · plan 2')).toEqual({
      stage: 'agree',
      round: 2,
      label: 'Claude Fable 5.2',
    });
    expect(roundOfTitle('Dusty - Council · GPT 6.1 Sol · look 1')).toMatchObject({
      stage: 'research',
      round: 1,
    });
    expect(roundOfTitle('Council · Muse · check 3')).toMatchObject({
      stage: 'check',
      round: 3,
      label: 'Muse',
    });
  });

  it('names nothing when the lead made it up', () => {
    expect(roundOfTitle('Council R1 review (Muse)')).toBeNull();
    expect(roundOfTitle('Design review')).toBeNull();
  });
});
