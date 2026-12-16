import { describe, expect, it } from 'vitest';
import { STUB_PROVIDERS } from '../connections/testing/t3code-stub';
import { providersOf } from '../t3code/providers';
import { blockedOf, choiceLine, chooseModel, chooseReviewer, type T3Caps } from './choose';
import { withRules } from './handover';

const body = { providers: STUB_PROVIDERS };
const caps: T3Caps = { providers: providersOf(body), blocked: blockedOf(body) };
const sol = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' };
const opus = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high' };
const cursor = { provider: 'cursor', model: 'cursor-fast', effort: null };
const gone = { provider: 'codex', model: 'gpt-9-gone', effort: null };

describe('who builds', () => {
  it('is T3 Code’s own choice when nothing is set or T3 Code can’t be asked', () => {
    expect(chooseModel(null, opus, caps)).toMatchObject({ use: 'default', why: 'unset' });
    expect(chooseModel(sol, null, null)).toMatchObject({ use: 'default', why: 'unknown' });
  });

  it('is the builder at its effort when it runs', () => {
    const c = chooseModel(sol, opus, caps);
    expect(c).toMatchObject({
      use: 'model',
      fellBack: false,
      selection: { instanceId: 'codex', model: 'gpt-6.1-sol' },
    });
    expect(c.use === 'model' && c.selection.options).toContainEqual({
      id: 'reasoningEffort',
      value: 'xhigh',
    });
  });

  it('drops an effort the model no longer takes', () => {
    expect(chooseModel({ ...sol, effort: 'max' }, null, caps)).toMatchObject({
      use: 'model',
      effortDropped: true,
    });
  });

  it('is T3 Code’s own choice when the model is gone, not the fallback', () => {
    const c = chooseModel(gone, opus, caps);
    expect(c).toMatchObject({ use: 'default', why: 'gone' });
    expect(choiceLine('backend', c)).toContain('no longer in T3 Code');
  });

  it('is the fallback when the builder’s company can’t run, and waits with none', () => {
    const c = chooseModel(cursor, opus, caps);
    expect(c).toMatchObject({ use: 'model', fellBack: true, selection: { instanceId: 'claudeAgent' } });
    expect(choiceLine('frontend', c)).toContain('fallback');
    expect(chooseModel(cursor, null, caps)).toMatchObject({ use: 'wait' });
    expect(chooseModel(cursor, cursor, caps)).toMatchObject({ use: 'wait' });
  });

  it('never makes a review wait', () => {
    expect(chooseReviewer(cursor, caps)).toMatchObject({ use: 'default' });
  });
});

describe('the standing rules', () => {
  const launch = { message: 'Do it.', workspaceStrategy: { type: 'worktree', branch: 'b' } };

  it('give full access, a worktree from origin and the line to pull first, once', () => {
    const out = withRules(launch, { pullFirst: true, fullAccess: true, finishLines: [] });
    expect(out).toMatchObject({
      runtimeMode: 'full-access',
      workspaceStrategy: { type: 'worktree', startFromOrigin: true },
    });
    const again = withRules(out, { pullFirst: true, fullAccess: true, finishLines: [] });
    expect(String(again.message).split('Start from the latest code:')).toHaveLength(2);
  });

  it('leave a launch alone when turned off, and a delegation’s own base', () => {
    expect(withRules(launch, { pullFirst: false, fullAccess: false, finishLines: [] })).toEqual(launch);
    expect(
      withRules(launch, { pullFirst: true, fullAccess: false, finishLines: [] }, false).workspaceStrategy,
    ).toEqual(launch.workspaceStrategy);
  });
});
