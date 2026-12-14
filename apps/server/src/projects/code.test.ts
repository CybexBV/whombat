import { describe, expect, it } from 'vitest';
import type { ProjectRow } from '../db/schema/index';
import { type CodeMessage, promptApproves } from './code';
import { briefLines } from './drive';
import { newMilestone } from './record';

const WORDS = 'Fix the date in the export header.\n\nStart there and keep the work there.';
const MESSAGE: CodeMessage = { id: 'msg_code', authorId: 'mara', conversationId: 'dm', threadRootId: null };
const OPTIONS = {
  projectId: 'mcp:project-1',
  connectionId: 'con_t3',
  merge: true,
  goOn: true,
  words: WORDS,
};
const step = newMilestone({ stepId: 's1', stages: ['bugfix'], doneCheck: 'The header shows the date.' });
const project = (more: Partial<ProjectRow> = {}) => ({
  personId: 'mara',
  conversationId: 'dm',
  threadRootId: 'msg_code',
  brief: { goal: WORDS, success: 'The change works as asked.', fromPrompt: 'msg_code' },
  connectionId: 'con_t3',
  t3ProjectId: 'mcp:project-1',
  repo: 'o/r',
  milestones: [step],
  approval: null,
  state: 'roadmap' as const,
  ...more,
});

describe('a /code prompt as a one-step project', () => {
  it('is approved by the person’s own message when they let it go on, on its first draft only', () => {
    expect(promptApproves(project(), MESSAGE, OPTIONS, true)).toBe(true);
    expect(promptApproves(project(), MESSAGE, OPTIONS, false)).toBe(false);
    expect(promptApproves(project(), MESSAGE, { ...OPTIONS, goOn: false }, true)).toBe(false);
    expect(promptApproves(project(), MESSAGE, { ...OPTIONS, merge: false }, true)).toBe(false);
    expect(promptApproves(project(), MESSAGE, null, true)).toBe(false);
    // A message from before the words were recorded can't vouch for the goal.
    expect(promptApproves(project(), MESSAGE, { ...OPTIONS, words: undefined }, true)).toBe(false);
  });

  it('needs the message to be the person’s own, in the project’s thread, and the one it came from', () => {
    expect(promptApproves(project(), { ...MESSAGE, authorId: 'dusty' }, OPTIONS, true)).toBe(false);
    expect(promptApproves(project(), { ...MESSAGE, conversationId: 'other' }, OPTIONS, true)).toBe(false);
    expect(promptApproves(project(), { ...MESSAGE, threadRootId: 'msg_else' }, OPTIONS, true)).toBe(false);
    expect(promptApproves(project(), null, OPTIONS, true)).toBe(false);
    const elsewhere = project({ brief: { goal: WORDS, success: 'ok', fromPrompt: 'msg_other' } });
    expect(promptApproves(elsewhere, MESSAGE, OPTIONS, true)).toBe(false);
    // In a thread: the message answers in it, and the project is that thread's.
    const inThread = { ...MESSAGE, threadRootId: 'msg_root' };
    expect(promptApproves(project({ threadRootId: 'msg_root' }), inThread, OPTIONS, true)).toBe(true);
  });

  it('holds only for what the person asked: their words, their project, Settings’ builders, one step there', () => {
    const goal = project({ brief: { goal: 'Something else', success: 'ok', fromPrompt: 'msg_code' } });
    expect(promptApproves(goal, MESSAGE, OPTIONS, true)).toBe(false);
    expect(promptApproves(project({ t3ProjectId: 'mcp:project-2' }), MESSAGE, OPTIONS, true)).toBe(false);
    expect(promptApproves(project({ connectionId: 'con_other' }), MESSAGE, OPTIONS, true)).toBe(false);
    const own = project({
      brief: {
        goal: WORDS,
        fromPrompt: 'msg_code',
        software: { bugfix: { builder: null, reviewers: [], mustAgree: false, fallback: null } },
      },
    });
    expect(promptApproves(own, MESSAGE, OPTIONS, true)).toBe(false);
    const two = newMilestone({ stepId: 's2', stages: ['frontend'], doneCheck: 'shown' });
    expect(promptApproves(project({ milestones: [step, two] }), MESSAGE, OPTIONS, true)).toBe(false);
    expect(promptApproves(project({ milestones: [] }), MESSAGE, OPTIONS, true)).toBe(false);
    const away = { ...step, repo: 'o/other', t3ProjectId: 'mcp:project-2' };
    expect(promptApproves(project({ milestones: [away] }), MESSAGE, OPTIONS, true)).toBe(false);
    expect(promptApproves(project({ milestones: [{ ...step, repo: 'o/r' }] }), MESSAGE, OPTIONS, true)).toBe(
      true,
    );
  });

  it('never stands in for an approval already given or a project that isn’t waiting for one', () => {
    const approved = project({ approval: { fingerprint: 'f', at: '2026-12-14T10:00:00Z', by: 'mara' } });
    expect(promptApproves(approved, MESSAGE, OPTIONS, true)).toBe(false);
    expect(promptApproves(project({ state: 'paused' }), MESSAGE, OPTIONS, true)).toBe(false);
    expect(promptApproves(project({ state: 'running' }), MESSAGE, OPTIONS, true)).toBe(false);
  });

  it('gives the builder the person’s prompt as they wrote it', () => {
    const lines = briefLines({ goal: WORDS, success: 'The change works as asked.', fromPrompt: 'msg_code' });
    expect(lines).toContain(WORDS);
    expect(lines.join('\n')).toContain('own prompt');
    expect(briefLines({ goal: 'Export invoices' })).toEqual(['Goal: Export invoices']);
  });
});
