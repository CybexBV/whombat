import { describe, expect, it } from 'vitest';
import { replyFaceState, runFaceState } from './faceState';

const run = (status: 'live' | 'paused' | 'done' | 'failed' | 'taken_over', more: object = {}) => ({
  status,
  attention: null,
  steps: [{ state: 'running' }],
  logCount: 3,
  ...more,
});

describe('which picture shows', () => {
  it('follows a run', () => {
    expect(runFaceState(run('live'))).toBe('working');
    expect(runFaceState(run('live', { steps: [{ state: 'queued' }], logCount: 0 }))).toBe('thinking');
    expect(runFaceState(run('live', { attention: 'Which branch?' }))).toBe('needs');
    expect(runFaceState(run('live', { attention: '  ' }))).toBe('working');
    expect(runFaceState(run('paused'))).toBe('needs');
    expect(runFaceState(run('done'))).toBe('done');
    expect(runFaceState(run('failed'))).toBe('sorry');
    expect(runFaceState(run('taken_over'))).toBe('idle');
  });

  it('follows the agent’s next reply', () => {
    expect(replyFaceState({ typing: true, acting: false, failed: false })).toBe('thinking');
    expect(replyFaceState({ typing: true, acting: true, failed: false })).toBe('working');
    expect(replyFaceState({ typing: false, acting: false, failed: true })).toBe('sorry');
    expect(replyFaceState({ typing: false, acting: false, failed: false })).toBe('idle');
  });
});
