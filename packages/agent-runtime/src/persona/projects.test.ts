/**
 * What the agent is told in a project's thread (Whombat projects.md): the interview asks everything at once with one
 * reply to take all suggestions, and the roadmap goes up as soon as it is drafted.
 */
import { DispatchContext } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { mention } from '../testing/contexts';
import { projectTurnLines } from './projects';

const NO = 'NO_REPLY';

const inProject = (state: string, replyLanguage?: 'en' | 'nl') =>
  DispatchContext.parse({
    ...mention,
    ...(replyLanguage ? { replyLanguage } : {}),
    project: { projectId: 'prj_one', state, summary: 'Interview: goal and audience missing.' },
  });

describe('projectTurnLines', () => {
  it('interviews in one message, takes all suggestions in one reply, and puts the roadmap up without asking', () => {
    const text = projectTurnLines(inProject('interview'), NO).join('\n');
    expect(text).toContain('REPLIES: Take all suggestions');
    expect(text).toContain('project_brief');
    expect(text).toContain('project_roadmap');
    expect(text).toContain('Go ahead');
    expect(text).not.toContain('at most three');
  });

  it('starts the read-only look with the interview, and a look back before the answers posts nothing', () => {
    const text = projectTurnLines(inProject('interview'), NO).join('\n');
    expect(text).toContain('same turn as the interview');
    for (const fact of ['feature folders', 'uses', 'apps/server/src/audit']) expect(text).toContain(fact);
    expect(text).toContain('t3_thread_read');
    expect(text).toContain('end with only NO_REPLY');
  });

  it('keeps live work through the Whombat’s connections the agent’s, done once its step lands', () => {
    expect(projectTurnLines(inProject('interview'), NO).join('\n')).toContain('Whombat’s connections');
    const woken = DispatchContext.parse({
      ...mention,
      dispatch: { ...mention.dispatch, trigger: 'project' },
      project: { projectId: 'prj_one', state: 'running', summary: 'Now: step 1.', event: 'Step 1 landed.' },
    });
    expect(projectTurnLines(woken, NO).join('\n')).toContain('what the builder couldn’t reach');
  });

  it('stays silent on a check-in with nothing worth a message, with its no-reply word', () => {
    const woken = DispatchContext.parse({
      ...mention,
      dispatch: { ...mention.dispatch, trigger: 'project' },
      project: { projectId: 'prj_one', state: 'running', summary: 'Now: step 1.', event: 'Check-in.' },
    });
    const text = projectTurnLines(woken, NO).join('\n');
    expect(text).toContain('on a check-in');
    expect(text).toContain('end with only NO_REPLY');
    expect(text).not.toContain('{noReply}');
  });

  it('offers the quick reply that takes all suggestions in the language the person is answered in', () => {
    const text = projectTurnLines(inProject('interview', 'nl'), NO).join('\n');
    expect(text).toContain('REPLIES: Neem alle voorstellen over');
    expect(text).not.toContain('Take all suggestions');
  });

  it('tells the agent how to confirm a step already on the default branch', () => {
    expect(projectTurnLines(inProject('running'), NO).join('\n')).toContain('project_landed');
    expect(projectTurnLines(inProject('paused'), NO).join('\n')).toContain('project_landed');
  });
});
