/**
 * Which of Dusty's pictures a run or a reply shows (`@whombat/avatars`' states). Pure, unit-tested in Node.
 */
import type { FaceState } from '@whombat/avatars';
import type { RunStatus } from '@whombat/core';

/**
 * A run's face: at work while it runs, thinking while nothing has started yet, needs the person while it waits on them
 * (it stopped and asked, or someone paused it), glad when done, sorry when it failed. Taken over: just there.
 */
export function runFaceState(run: {
  status: RunStatus;
  attention?: string | null;
  steps: readonly { state: string }[];
  logCount: number;
}): FaceState {
  switch (run.status) {
    case 'failed':
      return 'sorry';
    case 'done':
      return 'done';
    case 'paused':
      return 'needs';
    case 'taken_over':
      return 'idle';
    case 'live':
      if (run.attention?.trim()) return 'needs';
      if (run.logCount === 0 && run.steps.every((s) => s.state === 'queued')) return 'thinking';
      return 'working';
  }
}

/** The agent's newest message while it works on the next reply: thinking, at work once it does something, sorry when it failed. */
export function replyFaceState(reply: { typing: boolean; acting: boolean; failed: boolean }): FaceState {
  if (reply.typing) return reply.acting ? 'working' : 'thinking';
  return reply.failed ? 'sorry' : 'idle';
}
