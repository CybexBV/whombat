import type { Run } from '@whombat/core';
import { run as fixtureRun } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { runFaceState, runNotice } from './runModel';

const names = {
  agent: 'Banjo',
  nameOf: (id: string) => (id === 'prn_waffle' ? 'Waffle' : '?'),
  viewerId: 'prn_mara',
};

describe('a failed run’s notice', () => {
  it('shows the failure summary, else points to Try again when it is there', () => {
    const failed: Run = { ...fixtureRun, status: 'failed', summary: 'Stopped after an error.' };
    expect(runNotice(failed, names)).toEqual({ tone: 'bad', text: 'Stopped after an error.' });
    const bare: Run = { ...failed, summary: null };
    expect(runNotice(bare, names)?.text).toBe('Banjo stopped after an error. Ask again to retry.');
    expect(runNotice(bare, { ...names, canRetry: true })?.text).toBe(
      'Banjo stopped after an error. Try again to give it another turn.',
    );
  });
});

describe('the agent’s face in the header', () => {
  const started: Run = { ...fixtureRun, status: 'live', attention: null, progress: 40 };

  it('thinks until the run has started on something, then works', () => {
    const queued: Run = {
      ...started,
      progress: 0,
      logCount: 0,
      steps: started.steps.map((s) => ({ ...s, state: 'queued' as const, at: null })),
    };
    expect(runFaceState(queued)).toBe('thinking');
    expect(runFaceState(started)).toBe('working');
  });

  it('waits for the person when the run needs one', () => {
    expect(runFaceState({ ...started, attention: 'Banjo stopped without finishing this run.' })).toBe(
      'needs',
    );
  });

  it('is glad when done, sorry when failed and rests when paused or taken over', () => {
    expect(runFaceState({ ...started, status: 'done' })).toBe('done');
    expect(runFaceState({ ...started, status: 'failed' })).toBe('sorry');
    expect(runFaceState({ ...started, status: 'paused' })).toBe('idle');
    expect(runFaceState({ ...started, status: 'taken_over' })).toBe('idle');
  });
});
