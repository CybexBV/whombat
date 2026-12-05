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
    for (const tool of ['t3_thread_launch', 't3_thread_send']) {
      for (const finishLine of ['pr', 'landed', 'beta'] as const) {
        const res = takeFinishLine(tool, { title: 'Fix it', message: 'Go', finishLine });
        expect(res).toEqual({ ok: true, finishLine, args: { title: 'Fix it', message: 'Go' } });
        if (res.ok) expect('finishLine' in res.args).toBe(false);
      }
    }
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
  it('describes each finish line, the never list, the report leftovers, big-job stop and the council only when asked', () => {
    const pr = finishBriefLines('pr', { trigger: 'dm' }).join('\n');
    expect(pr).toContain(FINISH_BRIEF_MARK);
    expect(pr).toContain('pull request');
    expect(pr).toContain('don’t merge or land');
    expect(pr).not.toContain('land --no-ship');

    const landed = finishBriefLines('landed', { trigger: 'mention' }).join('\n');
    expect(landed).toContain('land --no-ship');
    expect(landed).toContain('without releasing');

    const beta = finishBriefLines('beta', { trigger: 'dm' }).join('\n');
    expect(beta).toContain('Beta');
    expect(beta).toContain('`land`');

    for (const text of [pr, landed, beta]) {
      for (const fact of [
        'Production',
        '--cloud',
        '--app',
        'support',
        'phone apps',
        'automations',
        PLAN_WAIT_MARKER,
        'council skill',
        'only when the person asked',
        'Never start one on your own',
      ])
        expect(text).toContain(fact);
      // No kind of change sits the council by itself any more.
      expect(text).not.toContain('sit the council (your council skill) before');
    }
  });

  it('replaces big-job stop and council with the scheduled-run line in automation turns', () => {
    const text = finishBriefLines('landed', { trigger: 'automation' }).join('\n');
    expect(text).toContain(FINISH_BRIEF_MARK);
    expect(text).toContain('land --no-ship');
    expect(text).toContain('--cloud');
    expect(text).toContain('scheduled run');
    expect(text).toContain('never sit a council');
    expect(text).toContain('never ask a question');
    // A change that is hard to take back stops at a pull request, as nobody is there to give the go-ahead.
    expect(text).toContain('migration');
    expect(text).toContain('pull request whatever the finish line');
    expect(text).not.toContain(PLAN_WAIT_MARKER);
    expect(text).not.toContain('council skill');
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
    for (const t of ['mention', 'dm', 'retry']) expect(PERSONS_TURN.has(t)).toBe(true);
    for (const t of ['t3_thread', 'automation', 'schedule', 'council', 'delegation'])
      expect(PERSONS_TURN.has(t)).toBe(false);

    expect(goAheadTargetThread('t3_thread_send', { threadId: 't1', message: 'Go' })).toBe('t1');
    expect(goAheadTargetThread('t3_pending_request', { threadId: 't1', action: 'respond' })).toBe('t1');
    expect(goAheadTargetThread('t3_pending_request', { threadId: 't1', action: 'approve' })).toBe('t1');
    expect(goAheadTargetThread('t3_pending_request', { threadId: 't1', action: 'list' })).toBeNull();
    expect(goAheadTargetThread('t3_pending_request', { threadId: 't1', action: 'read' })).toBeNull();
    expect(goAheadTargetThread('t3_thread_read', { threadId: 't1' })).toBeNull();
    expect(goAheadTargetThread('t3_thread_send', { message: 'Go' })).toBeNull();
  });
});
