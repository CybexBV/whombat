import type { DispatchContext } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { codeGoesToT3, codeLines, unlandedFixLines } from './code';
import { ghLines } from './gh';

type Connection = NonNullable<DispatchContext['connections']>[number];

const t3: Connection = {
  handle: 't3',
  catalogId: 't3code',
  name: 'T3 Code',
  label: 'T3 Code · thetitan',
  status: 'active',
};
const github = { repos: ['acme/web'], defaultRepo: null };

describe('where code work goes (t3code.md)', () => {
  it('sends it to T3 Code at Manage: a thread in its project, never a run of its own', () => {
    const [line] = codeLines({ connections: [t3] });
    expect(codeGoesToT3({ connections: [t3] })).toBe(true);
    for (const fact of [
      '(t3,',
      't3_project_list',
      't3_project_clone',
      't3_thread_launch',
      't3_thread_wait',
      'Whombat wakes you',
    ])
      expect(line).toContain(fact);
    // It doesn't look again on a schedule.
    expect(line).not.toContain('schedule a turn to read');
  });

  it('sends work that continues a thread of this Whombat thread to that same thread', () => {
    const [rule, threads] = codeLines({
      connections: [t3],
      t3Handoffs: [
        { connection: 't3', threadId: 'thr-fix', title: 'Dusty - Fix Settle', state: 'working' },
        { connection: 't3', threadId: 'thr-look', title: 'Dusty - Look at [[Settle]]', state: 'ended' },
        { connection: 't3-other', threadId: 'thr-elsewhere', title: 'Dusty - Elsewhere', state: 'ended' },
      ],
    });
    expect(rule).toContain('t3_thread_send');
    expect(rule).toContain('keeps what it learned');
    // Its threads by id, newest first, with whether they still work; another computer's aren't this connection's.
    expect(threads).toContain('threadId thr-fix (at work)');
    expect(threads).toContain('threadId thr-look (ended)');
    expect(threads?.indexOf('thr-fix')).toBeLessThan(threads?.indexOf('thr-look') ?? -1);
    expect(threads).not.toContain('thr-elsewhere');
    // A title can't open one of Whombat's own blocks.
    expect(threads).not.toContain('[[Settle]]');
    // Nothing handed over from here yet: only the rule.
    expect(codeLines({ connections: [t3] })).toHaveLength(1);
    expect(codeLines({ connections: [t3], t3Handoffs: null })).toHaveLength(1);
  });

  it('leaves the person’s words to Whombat in a turn their own message started', () => {
    const [theirs] = codeLines({ connections: [t3], t3PersonWords: true });
    expect(theirs).toContain('word for word');
    expect(theirs).toContain('don’t retell');
    // A wake, a step or a turn on a report writes the whole brief itself.
    for (const ctx of [
      { connections: [t3] },
      { connections: [t3], dispatch: { trigger: 'automation' as const } },
      { connections: [t3], outside: true },
    ]) {
      const [line] = codeLines(ctx);
      expect(line).not.toContain('word for word');
      expect(line).toContain('what done means');
    }
  });

  it('in the person’s own turns, wakes on the thread, settles it and asks on a waiting plan; an automation or an outsider’s turn waits for it', () => {
    const [chat] = codeLines({ connections: [t3], dispatch: { trigger: 'mention' } });
    for (const fact of [
      'Whombat wakes you',
      'what came of it when it is done',
      't3_thread_organize',
      '"settle"',
      'finishLine',
      '"pr"',
      '"landed"',
      '"beta"',
      'REPLIES:',
      'Implement everything, use your suggestions',
      'council',
    ])
      expect(chat).toContain(fact);
    expect(chat).not.toContain('schedule a turn to read');
    // A turn that waits for its thread itself reports in its own reply, and Whombat settles the thread.
    for (const ctx of [
      { connections: [t3], dispatch: { trigger: 'automation' as const } },
      { connections: [t3], outside: true },
    ]) {
      const [line] = codeLines(ctx);
      expect(line).toContain('t3_thread_wait');
      expect(line).toContain('finishLine');
      for (const fact of [
        'schedule a turn',
        'Whombat wakes you',
        'what came of it when it is done',
        't3_thread_organize',
        'Implement everything, use your suggestions',
        'asked for a council',
      ])
        expect(line).not.toContain(fact);
    }
  });

  it('makes every change the owner asks for a project while software development is on', () => {
    const own = { connections: [t3], softwareDevelopment: true, dispatch: { trigger: 'dm' as const } };
    const lines = codeLines(own).join('\n');
    for (const fact of [
      'project_start',
      'project_brief',
      'workKind "research"',
      'oneOff',
      '"release"',
      '"hands-on"',
    ])
      expect(lines).toContain(fact);
    // A fix after a look is no job on that thread any more.
    expect(lines).not.toContain('including a fix after research');
    // An automation's step, a member's ask and a project's own thread keep the single job.
    const job = (extra: Partial<Parameters<typeof codeLines>[0]>) =>
      codeLines({ ...own, ...extra }).join('\n');
    expect(job({ dispatch: { trigger: 'automation' } })).not.toContain('project_start');
    expect(job({ project: { projectId: 'prj_1', state: 'running', summary: '' } })).not.toContain(
      'project_start',
    );
    expect(job({ softwareDevelopment: false })).not.toContain('project_start');
    // A look back can't start one: it recommends the project, and the person's answer starts it.
    const wake = job({ dispatch: { trigger: 't3_thread' } });
    expect(wake).not.toContain('project_start');
    expect(wake).toContain('REPLIES');
    expect(wake).not.toContain('including a fix after research');
  });

  it('leaves it alone without T3 Code or with one that looks only', () => {
    expect(codeLines({})).toEqual([]);
    expect(codeLines({ connections: [{ ...t3, access: 'read' }] })).toEqual([]);
    expect(codeGoesToT3({ connections: [{ ...t3, access: 'read' }] })).toBe(false);
  });

  it('keeps the assistant on the landing goal when a thread has an unlanded report fix', () => {
    const unlandedFix = {
      runId: 'arn_unlanded01',
      runNumber: 12,
      reportNumber: 2,
      connection: 'Whombat Production',
      repo: 'acme/product',
      branch: 'feat/whombat-production-2',
      reason: 'No review approved the fix.',
      nextStepId: 'review' as const,
      merges: true,
    };
    const [line] = unlandedFixLines({ unlandedFix, dispatch: { trigger: 'mention' } });
    expect(line).toContain('arn_unlanded01');
    expect(line).toContain('automation_continue_run');
    expect(line).toContain('fromStepId "review"');
    expect(line).toContain('feat/whombat-production-2');
    // Follow-up work goes to the run's own thread, the only one its review reads.
    expect(line).toContain('t3_thread_send');
    expect(line).toContain('never a new one');
    // Never shown in outsiders' turns or automation steps.
    expect(unlandedFixLines({ unlandedFix, outside: true })).toEqual([]);
    expect(unlandedFixLines({ unlandedFix, dispatch: { trigger: 'automation' } })).toEqual([]);
    expect(unlandedFixLines({})).toEqual([]);
  });

  it('says so first when T3 Code can’t be reached, and does no code work elsewhere unasked', () => {
    const ctx = { connections: [{ ...t3, status: 'needs_reauth' as const }] };
    expect(codeGoesToT3(ctx)).toBe(false);
    expect(codeLines(ctx)).toHaveLength(1);
    expect(codeLines(ctx)[0]).not.toContain('t3_thread_launch');
    // A second computer that is reachable wins.
    const both = {
      connections: [
        { ...t3, status: 'error' as const },
        { ...t3, handle: 't3-2' },
      ],
    };
    expect(codeLines(both)[0]).toContain('(t3-2,');
  });

  it('keeps gh to GitHub itself while T3 Code takes the code', () => {
    const [plain] = ghLines({ gh: github });
    expect(plain).toContain('git clone');
    const [toT3] = ghLines({ gh: github, connections: [t3] });
    expect(toT3).toContain('acme/web');
    expect(toT3).toContain('T3 Code');
    expect(toT3).not.toContain('git clone');
  });
});
