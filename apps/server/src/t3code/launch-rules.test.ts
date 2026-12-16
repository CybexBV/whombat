/**
 * The rules every job handed to T3 Code keeps (`launch-rules.ts`): full access, a worktree started from origin, a line
 * to pull the latest code first, and none of Whombat's own arguments; a send gets them only when it gives a finished
 * thread new work. The job's watch is a stand-in, so this needs no database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { launchRules, PULL_FIRST_MARK, withoutOwnArgs, withRules } from './launch-rules';
import { handoverWatch } from './reads';

vi.mock('./reads', () => ({ handoverWatch: vi.fn() }));

describe('the launch rules', () => {
  it('run a new thread with full access, in a worktree from origin, pulling the latest code first', () => {
    const out = withRules({
      projectId: 'mcp:project-1',
      message: 'Fix the footer.',
      runtimeMode: 'approval-required',
      workspaceStrategy: { type: 'worktree', branch: 'whombat/footer' },
    });
    expect(out).toMatchObject({
      runtimeMode: 'full-access',
      workspaceStrategy: { type: 'worktree', branch: 'whombat/footer', startFromOrigin: true },
    });
    expect(String(out.message)).toContain('Fix the footer.');
    expect(String(out.message)).toContain(PULL_FIRST_MARK);
    // Once is enough: a message that has the line keeps one.
    expect(String(withRules(out).message).split(PULL_FIRST_MARK)).toHaveLength(2);
  });

  it('leave an existing worktree as named, and an empty message empty', () => {
    const out = withRules({
      workspaceStrategy: { type: 'existing_worktree', worktreePath: '/srv/a' },
      message: ' ',
    });
    expect(out.workspaceStrategy).toEqual({ type: 'existing_worktree', worktreePath: '/srv/a' });
    expect(out.message).toBe(' ');
  });

  it('take Whombat’s own arguments out, and leave a call without them as it is', () => {
    const plain = { projectId: 'mcp:project-1', title: 'Look' };
    expect(withoutOwnArgs(plain)).toBe(plain);
    expect(withoutOwnArgs({ ...plain, workKind: 'research', defaultModel: true, oneOff: 'release' })).toEqual(
      plain,
    );
  });
});

describe('a call the agent makes', () => {
  const services = { db: {} } as Services;
  const call = (reportTurn = false) => ({
    burrowId: 'brw_1',
    connection: { id: 'cnc_1' } as CatalogConnectionRow,
    reportTurn,
  });
  /** The job's watch as `handoverWatch` reads it: at work, or done and idle. */
  const watch = (over: Record<string, unknown> = {}) =>
    vi.mocked(handoverWatch).mockResolvedValue({
      state: 'idle',
      goAheadSince: null,
      repo: 'acme/site',
      merge: null,
      finishLine: null,
      originDispatchId: null,
      ...over,
    } as Awaited<ReturnType<typeof handoverWatch>>);
  const launch = {
    projectId: 'mcp:project-1',
    message: 'Fix the footer.',
    workKind: 'bugfix',
    workspaceStrategy: { type: 'worktree' },
  };
  const send = { threadId: 'thread-1', message: 'Now the header.', runtimeMode: 'approval-required' };

  beforeEach(() => {
    vi.mocked(handoverWatch).mockReset();
  });

  it('starts a new thread with the rules and without Whombat’s own arguments', async () => {
    const { args } = await launchRules(services, call(), 't3_thread_launch', launch, 'pr');
    expect(args).toMatchObject({ runtimeMode: 'full-access', workspaceStrategy: { startFromOrigin: true } });
    expect(String(args.message)).toContain(PULL_FIRST_MARK);
    expect(args).not.toHaveProperty('workKind');
  });

  it('keeps a report turn’s call as it checked it, only without Whombat’s own arguments', async () => {
    const { args, finishLine } = await launchRules(services, call(true), 't3_thread_launch', launch, 'pr');
    const { workKind: _, ...given } = launch;
    expect(args).toEqual(given);
    expect(finishLine).toBe('pr');
  });

  it('gives a finished thread new work with the pull-first line, keeping the access it started with', async () => {
    watch();
    const { args, finishLine } = await launchRules(services, call(), 't3_thread_send', send, 'landed');
    expect(String(args.message)).toContain(PULL_FIRST_MARK);
    expect(args).not.toHaveProperty('runtimeMode');
    expect(finishLine).toBe('landed');
  });

  it('sends on as it is to a job still at work, or one whose plan waits for the person', async () => {
    for (const over of [{ state: 'watching' }, { goAheadSince: new Date() }]) {
      watch(over);
      const { args, finishLine } = await launchRules(services, call(), 't3_thread_send', send, 'landed');
      expect(args).toEqual(send);
      expect(finishLine).toBe('landed');
    }
    // A send naming no finish line steers the job: its watch isn't even read.
    vi.mocked(handoverWatch).mockClear();
    expect((await launchRules(services, call(), 't3_thread_send', send, undefined)).args).toEqual(send);
    expect(handoverWatch).not.toHaveBeenCalled();
  });

  it('takes a job Whombat merges itself no further than its pull request', async () => {
    watch({ state: 'watching', merge: { state: 'wanted' } });
    const { args, finishLine } = await launchRules(services, call(), 't3_thread_send', send, 'landed');
    expect(args).toEqual(send);
    expect(finishLine).toBe('pr');
  });
});
