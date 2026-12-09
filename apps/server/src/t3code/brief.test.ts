import { describe, expect, it } from 'vitest';
import {
  FINISH_BRIEF_MARK,
  finishBriefLines,
  goAheadTargetThread,
  isPlanWait,
  PERSONS_TURN,
  PLAN_WAIT_MARKER,
  stripPlanWait,
  takeFinishLine,
  withFinishBrief,
  withFinishLineUpdate,
} from './brief';

describe('takeFinishLine', () => {
  it('takes valid finishLine out of launch and send arguments so T3 Code never sees it', () => {
    expect(takeFinishLine('t3_thread_launch', { title: 'Fix it', message: 'Go', finishLine: 'pr' })).toEqual({
      ok: true,
      finishLine: 'pr',
      args: { title: 'Fix it', message: 'Go' },
    });
    expect(takeFinishLine('t3_thread_send', { threadId: 't1', finishLine: 'beta' })).toEqual({
      ok: true,
      finishLine: 'beta',
      args: { threadId: 't1' },
    });
  });

  it('leaves absent or undefined finishLine alone, and leaves other tools untouched', () => {
    const plain = { projectId: 'p1', title: 'Look' };
    expect(takeFinishLine('t3_thread_launch', plain)).toEqual({
      ok: true,
      finishLine: undefined,
      args: plain,
    });
    const undef = takeFinishLine('t3_thread_send', { threadId: 't1', finishLine: undefined });
    expect(undef).toEqual({ ok: true, finishLine: undefined, args: { threadId: 't1' } });
    if (undef.ok) expect('finishLine' in undef.args).toBe(false);
    const other = { threadId: 't1', finishLine: 'anything' };
    expect(takeFinishLine('t3_thread_read', other)).toEqual({ ok: true, finishLine: undefined, args: other });
  });

  it('refuses any value outside pr, landed, beta', () => {
    for (const bad of ['production', 'prod', '', null, 42, true, ['beta']]) {
      const res = takeFinishLine('t3_thread_launch', { title: 'x', finishLine: bad });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.message).toContain('finishLine');
    }
    expect(takeFinishLine('t3_thread_send', { threadId: 't1', finishLine: 'main' }).ok).toBe(false);
  });
});

describe('finishBriefLines and withFinishBrief', () => {
  it('names each finish line’s command, and in a person’s turn the plan stop and the council skill', () => {
    const pr = finishBriefLines('pr', { trigger: 'dm' }).join('\n');
    expect(pr).toContain('pull request');
    expect(pr).not.toContain('land --no-ship');
    expect(finishBriefLines('landed', { trigger: 'mention' }).join('\n')).toContain('land --no-ship');
    const beta = finishBriefLines('beta', { trigger: 'dm' }).join('\n');
    expect(beta).toContain('`land`');
    for (const fact of [
      FINISH_BRIEF_MARK,
      'Production',
      '--cloud',
      '--app',
      PLAN_WAIT_MARKER,
      'council skill',
    ])
      expect(beta).toContain(fact);
  });

  it('replaces big-job stop and council with the scheduled-run line in automation turns', () => {
    const text = finishBriefLines('landed', { trigger: 'automation' }).join('\n');
    expect(text).toContain(FINISH_BRIEF_MARK);
    expect(text).toContain('land --no-ship');
    expect(text).toContain('scheduled run');
    // A change that is hard to take back stops at a pull request, as nobody is there to give the go-ahead.
    expect(text).toContain('migration');
    expect(text).not.toContain(PLAN_WAIT_MARKER);
    expect(text).not.toContain('council skill');
  });

  it('has no plan stop when the person gave their go-ahead in advance, and keeps the council rule', () => {
    const text = finishBriefLines('beta', { trigger: 'dm' }, true).join('\n');
    expect(text).toContain(FINISH_BRIEF_MARK);
    expect(text).toContain('in advance');
    expect(text).toContain('council skill');
    expect(text).not.toContain(PLAN_WAIT_MARKER);
    expect(withFinishBrief('Fix it.', 'beta', { trigger: 'dm' }, true)).not.toContain(PLAN_WAIT_MARKER);
    // A scheduled run keeps its own rule.
    expect(finishBriefLines('beta', { trigger: 'automation' }, true).join('\n')).toContain('scheduled run');
  });

  it('appends once per message via its mark, and updates the line without repeating the brief', () => {
    const first = withFinishBrief('Fix the bug.', 'pr', { trigger: 'dm' });
    expect(first.startsWith('Fix the bug.')).toBe(true);
    expect(first).toContain(FINISH_BRIEF_MARK);
    expect(withFinishBrief(first, 'beta', { trigger: 'dm' })).toBe(first);
    expect(withFinishBrief('   ', 'pr', { trigger: 'dm' })).toBe('   ');

    const changed = withFinishLineUpdate('Ship it now.', 'beta');
    expect(changed).not.toContain(FINISH_BRIEF_MARK);
    expect(changed).toContain('Beta');
    expect(changed).toContain('`land`');
  });
});

describe('plan-wait marker detection and stripping', () => {
  it('detects the marker only when it is the last non-empty line and strips it cleanly', () => {
    const plan = `Here is the plan:\n1. Update the schema.\n\n${PLAN_WAIT_MARKER}\n  \n`;
    expect(isPlanWait(plan)).toBe(true);
    expect(stripPlanWait(plan)).toBe('Here is the plan:\n1. Update the schema.');

    const crlf = `Step 1.\r\n${PLAN_WAIT_MARKER}\r\n`;
    expect(isPlanWait(crlf)).toBe(true);
    expect(stripPlanWait(crlf)).toBe('Step 1.');

    expect(isPlanWait(PLAN_WAIT_MARKER)).toBe(true);
    expect(stripPlanWait(PLAN_WAIT_MARKER)).toBe('');
  });

  it('takes the marker dressed in Markdown', () => {
    for (const dressed of [`\`${PLAN_WAIT_MARKER}\``, `**${PLAN_WAIT_MARKER}**`, `> ${PLAN_WAIT_MARKER}`]) {
      const plan = `The plan.\n${dressed}`;
      expect(isPlanWait(plan)).toBe(true);
      expect(stripPlanWait(plan)).toBe('The plan.');
    }
  });

  it('ignores the marker when it is not the exact last non-empty line', () => {
    const inline = `Checked ${PLAN_WAIT_MARKER} in brief.ts.\nAll tests pass.`;
    expect(isPlanWait(inline)).toBe(false);
    expect(stripPlanWait(inline)).toBe(inline);

    const extra = `Plan.\n${PLAN_WAIT_MARKER} please`;
    expect(isPlanWait(extra)).toBe(false);
    expect(stripPlanWait(extra)).toBe(extra);

    expect(isPlanWait(null)).toBe(false);
    expect(isPlanWait('')).toBe(false);
    expect(stripPlanWait(null)).toBeNull();
  });
});

describe('go-ahead guard helpers', () => {
  it('recognizes person turns and calls that send a thread on', () => {
    expect(PERSONS_TURN.has('dm')).toBe(true);
    expect(PERSONS_TURN.has('t3_thread')).toBe(false);
    expect(PERSONS_TURN.has('automation')).toBe(false);

    expect(goAheadTargetThread('t3_thread_send', { threadId: 't1', message: 'Go' })).toBe('t1');
    expect(goAheadTargetThread('t3_pending_request', { threadId: 't1', action: 'respond' })).toBe('t1');
    expect(goAheadTargetThread('t3_pending_request', { threadId: 't1', action: 'approve' })).toBe('t1');
    expect(goAheadTargetThread('t3_pending_request', { threadId: 't1', action: 'list' })).toBeNull();
    expect(goAheadTargetThread('t3_pending_request', { threadId: 't1', action: 'read' })).toBeNull();
    expect(goAheadTargetThread('t3_thread_read', { threadId: 't1' })).toBeNull();
    expect(goAheadTargetThread('t3_thread_send', { message: 'Go' })).toBeNull();
  });
});
