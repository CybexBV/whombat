/**
 * The rules every job handed to T3 Code keeps (`launch-rules.ts`): full access, a worktree started from origin, a line
 * to pull the latest code first, and none of Whombat's own arguments. Pure.
 */
import { describe, expect, it } from 'vitest';
import { PULL_FIRST_MARK, withoutOwnArgs, withRules } from './launch-rules';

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
