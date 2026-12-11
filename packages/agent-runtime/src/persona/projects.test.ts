/**
 * What the agent is told in a project's thread (Whombat projects.md): the interview asks everything at once with one
 * reply to take all suggestions, and the roadmap goes up as soon as it is drafted.
 */
import { DispatchContext } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { mention } from '../testing/contexts';
import { projectTurnLines } from './projects';

const inProject = (state: string, replyLanguage?: 'en' | 'nl') =>
  DispatchContext.parse({
    ...mention,
    ...(replyLanguage ? { replyLanguage } : {}),
    project: { projectId: 'prj_one', state, summary: 'Interview: goal and audience missing.' },
  });

describe('projectTurnLines', () => {
  it('interviews in one message, takes all suggestions in one reply, and puts the roadmap up without asking', () => {
    const text = projectTurnLines(inProject('interview')).join('\n');
    expect(text).toContain('REPLIES: Take all suggestions');
    expect(text).toContain('project_brief');
    expect(text).toContain('project_roadmap');
    expect(text).toContain('Go ahead');
    expect(text).not.toContain('at most three');
  });

  it('keeps live work through the Whombat’s connections the agent’s, done once its step lands', () => {
    expect(projectTurnLines(inProject('interview')).join('\n')).toContain('Whombat’s connections');
    const woken = DispatchContext.parse({
      ...mention,
      dispatch: { ...mention.dispatch, trigger: 'project' },
      project: { projectId: 'prj_one', state: 'running', summary: 'Now: step 1.', event: 'Step 1 landed.' },
    });
    expect(projectTurnLines(woken).join('\n')).toContain('what the builder couldn’t reach');
  });

  it('offers the quick reply that takes all suggestions in the language the person is answered in', () => {
    const text = projectTurnLines(inProject('interview', 'nl')).join('\n');
    expect(text).toContain('REPLIES: Neem alle voorstellen over');
    expect(text).not.toContain('Take all suggestions');
  });

  it('tells the agent how to confirm a step already on the default branch', () => {
    expect(projectTurnLines(inProject('running')).join('\n')).toContain('project_landed');
    expect(projectTurnLines(inProject('paused')).join('\n')).toContain('project_landed');
  });
});
