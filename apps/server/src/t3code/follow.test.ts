import { JOB_REPORT_MARK, PROMPT_SAME_AI_LINES } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { FINISH_BRIEF_MARK, PLAN_WAIT_MARKER } from './brief';
import { REVIEWED_COMMITS_MARK, withLaunchRules, withReviewedCommitRules } from './follow';
import { SUBAGENT_MARK } from './subagents';

const person = { trigger: 'dm' as const, mode: 'reply' as const, onBehalfOfAccountId: 'acc_mara' };

describe('a new thread’s message (withLaunchRules)', () => {
  it('tells a thread handed over for the person how to write its report, after the agent’s words, once', () => {
    const out = withLaunchRules('Fix the login bug.', person);
    expect(out.startsWith('Fix the login bug.')).toBe(true);
    expect(out).toContain(SUBAGENT_MARK);
    expect(out).toContain(JOB_REPORT_MARK);
    expect(out.indexOf(SUBAGENT_MARK)).toBeLessThan(out.indexOf(JOB_REPORT_MARK));
    // A message that has it already isn't told twice.
    expect(withLaunchRules(out, person)).toBe(out);
  });

  it('names no other models for helpers when the words keep them on the same AI', () => {
    const matched = withLaunchRules('Fix the login bug.', person);
    expect(matched).toContain('Match the model to the part');
    const same = withLaunchRules(`Fix the login bug.\n\n${PROMPT_SAME_AI_LINES}`, person);
    expect(same).toContain(SUBAGENT_MARK);
    expect(same).not.toContain('Match the model to the part');
    expect(same).toContain('your own provider and model');
  });

  it('leaves it out where Whombat posts no result: a step, a report’s turn, an answer', () => {
    for (const dispatch of [
      { ...person, trigger: 'automation' as const },
      { ...person, trigger: 'feedback' as const },
      { ...person, mode: 'answer' as const },
      { ...person, onBehalfOfAccountId: null },
    ]) {
      const out = withLaunchRules('Do it.', dispatch);
      expect(out).toContain(SUBAGENT_MARK);
      expect(out).not.toContain(JOB_REPORT_MARK);
      expect(out).not.toContain(FINISH_BRIEF_MARK);
    }
  });

  it('adds the finish-line brief when a finishLine is chosen, once, and uses the automation rule in steps', () => {
    const beta = withLaunchRules('Fix the login bug.', person, 'beta');
    expect(beta).toContain(FINISH_BRIEF_MARK);
    expect(beta).toContain(PLAN_WAIT_MARKER);
    expect(beta.indexOf(JOB_REPORT_MARK)).toBeLessThan(beta.indexOf(FINISH_BRIEF_MARK));
    expect(withLaunchRules(beta, person, 'beta')).toBe(beta);

    const auto = withLaunchRules('Fix it.', { ...person, trigger: 'automation' as const }, 'landed');
    expect(auto).toContain(FINISH_BRIEF_MARK);
    expect(auto).toContain('land --no-ship');
    expect(auto).toContain('scheduled run');
    expect(auto).not.toContain(PLAN_WAIT_MARKER);
  });
});

describe('a report’s fix message (withReviewedCommitRules)', () => {
  it('tells a thread asked for a review to keep the commits it read, after the agent’s words, once', () => {
    const out = withReviewedCommitRules('Fix it, then have the commits reviewed with delegate_task.');
    expect(out.startsWith('Fix it, then have the commits reviewed')).toBe(true);
    expect(out).toContain(REVIEWED_COMMITS_MARK);
    expect(out).toContain('git push --dry-run');
    expect(withReviewedCommitRules(out)).toBe(out);
  });

  it('leaves a message that asks for no review as it is', () => {
    expect(withReviewedCommitRules('Also rename the button.')).toBe('Also rename the button.');
  });
});
