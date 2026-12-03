/**
 * Pure helpers for idempotent T3 Code launches: deterministic `clientRequestId` generation, transient failure retry
 * checks, commit retry waits, and the sweep's decision on which unanswered launches to tell the person about.
 */
import { describe, expect, it } from 'vitest';
import type { CallResult } from '../connections/call';
import { CONNECTION_WITHHELD_TEXT } from '../connections/http';
import {
  ARM_RETRY_WAITS_MS,
  LAUNCH_UNANSWERED_MS,
  launchDueToTell,
  retryableLaunchFailure,
  retryCommit,
  t3ClientRequestId,
  t3RequestTarget,
} from './launches';

describe('t3ClientRequestId and t3RequestTarget', () => {
  const base = {
    burrowId: 'brw_1',
    dispatchId: 'dsp_1',
    tool: 't3_thread_launch' as const,
    target: 'mcp:project-1',
    ordinal: 1,
  };

  it('produces wb- plus 40 lowercase hex characters, deterministic for the same inputs', () => {
    const a = t3ClientRequestId(base);
    const b = t3ClientRequestId({ ...base });
    expect(a).toBe(b);
    expect(a).toMatch(/^wb-[0-9a-f]{40}$/);
  });

  it('produces a different id when ordinal, target, dispatch, tool or burrow changes', () => {
    const id = t3ClientRequestId(base);
    expect(t3ClientRequestId({ ...base, ordinal: 2 })).not.toBe(id);
    expect(t3ClientRequestId({ ...base, target: 'mcp:project-2' })).not.toBe(id);
    expect(t3ClientRequestId({ ...base, dispatchId: 'dsp_2' })).not.toBe(id);
    expect(t3ClientRequestId({ ...base, tool: 't3_thread_send' })).not.toBe(id);
    expect(t3ClientRequestId({ ...base, burrowId: 'brw_2' })).not.toBe(id);
  });

  it('picks projectId or scratch for launches, and threadId for sends', () => {
    expect(t3RequestTarget('t3_thread_launch', { projectId: 'mcp:project-1' })).toBe('mcp:project-1');
    expect(t3RequestTarget('t3_thread_launch', {})).toBe('scratch');
    expect(t3RequestTarget('t3_thread_launch', { projectId: '   ' })).toBe('scratch');
    expect(t3RequestTarget('t3_thread_send', { threadId: 'mcp:thread-7' })).toBe('mcp:thread-7');
    expect(t3RequestTarget('t3_thread_send', {})).toBe('');
  });
});

describe('launchDueToTell', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  const old = new Date(now.getTime() - LAUNCH_UNANSWERED_MS - 1_000);
  const fresh = new Date(now.getTime() - LAUNCH_UNANSWERED_MS + 1_000);
  const exact = new Date(now.getTime() - LAUNCH_UNANSWERED_MS);
  const unanswered = { answeredAt: null, toldAt: null, sentAt: old };

  it('picks unanswered, untold launches older than 15 minutes whose turn ended or is gone', () => {
    expect(launchDueToTell(unanswered, 'done', now)).toBe(true);
    expect(launchDueToTell(unanswered, 'failed', now)).toBe(true);
    expect(launchDueToTell(unanswered, 'cancelled', now)).toBe(true);
    expect(launchDueToTell(unanswered, null, now)).toBe(true);
  });

  it('skips launches whose turn is still live', () => {
    expect(launchDueToTell(unanswered, 'queued', now)).toBe(false);
    expect(launchDueToTell(unanswered, 'claimed', now)).toBe(false);
    expect(launchDueToTell(unanswered, 'running', now)).toBe(false);
  });

  it('skips launches that were answered, already told, or sent within the last 15 minutes', () => {
    expect(launchDueToTell({ ...unanswered, answeredAt: old }, 'done', now)).toBe(false);
    expect(launchDueToTell({ ...unanswered, toldAt: old }, 'done', now)).toBe(false);
    expect(launchDueToTell({ ...unanswered, sentAt: fresh }, 'done', now)).toBe(false);
    expect(launchDueToTell({ ...unanswered, sentAt: exact }, 'done', now)).toBe(false);
  });
});

describe('retryableLaunchFailure', () => {
  const fail = (reason: Extract<CallResult, { kind: 'failed' }>['reason'], message: string): CallResult => ({
    kind: 'failed',
    reason,
    message,
  });

  it('retries unreachable, timeout, 5xx and generic service errors', () => {
    expect(retryableLaunchFailure(fail('unreachable', 'Couldn’t reach it.'))).toBe(true);
    expect(retryableLaunchFailure(fail('timeout', 'It didn’t answer within 30 seconds.'))).toBe(true);
    expect(retryableLaunchFailure(fail('service_error', 'The server answered 500.'))).toBe(true);
    expect(retryableLaunchFailure(fail('service_error', 'The server answered 502.'))).toBe(true);
    expect(retryableLaunchFailure(fail('service_error', 'The server answered 503.'))).toBe(true);
    expect(retryableLaunchFailure(fail('service_error', 'The service didn’t answer as expected.'))).toBe(
      true,
    );
  });

  it('does not retry ok results, 4xx answers, auth, destination, argument or withheld errors', () => {
    expect(
      retryableLaunchFailure({
        kind: 'ok',
        output: { content: '{}', isError: true, truncated: false, bytes: 2 },
      }),
    ).toBe(false);
    expect(retryableLaunchFailure(fail('service_error', 'The server answered 401.'))).toBe(false);
    expect(retryableLaunchFailure(fail('service_error', 'The server answered 404.'))).toBe(false);
    expect(retryableLaunchFailure(fail('service_error', CONNECTION_WITHHELD_TEXT))).toBe(false);
    expect(retryableLaunchFailure(fail('service_error', 'Its answer was too large.'))).toBe(false);
    expect(retryableLaunchFailure(fail('needs_reauth', 'Sign in again.'))).toBe(false);
    expect(retryableLaunchFailure(fail('invalid_arguments', 'Missing title.'))).toBe(false);
    expect(retryableLaunchFailure(fail('destination_refused', 'Changed.'))).toBe(false);
    expect(retryableLaunchFailure(fail('too_many_calls', 'Busy.'))).toBe(false);
  });
});

describe('retryCommit', () => {
  it('returns immediately on first success without waiting', async () => {
    const waits: number[] = [];
    const value = await retryCommit(
      async () => 'ok',
      ARM_RETRY_WAITS_MS,
      async (ms) => {
        waits.push(ms);
      },
    );
    expect(value).toBe('ok');
    expect(waits).toEqual([]);
  });

  it('retries with growing waits and resolves when a later try succeeds', async () => {
    const waits: number[] = [];
    let tries = 0;
    const value = await retryCommit(
      async () => {
        tries++;
        if (tries < 3) throw new Error('busy');
        return 'armed';
      },
      ARM_RETRY_WAITS_MS,
      async (ms) => {
        waits.push(ms);
      },
    );
    expect(value).toBe('armed');
    expect(tries).toBe(3);
    expect(waits).toEqual([200, 1000]);
  });

  it('exhausts all growing waits before rethrowing the last error', async () => {
    const waits: number[] = [];
    let tries = 0;
    await expect(
      retryCommit(
        async () => {
          tries++;
          throw new Error(`fail-${tries}`);
        },
        ARM_RETRY_WAITS_MS,
        async (ms) => {
          waits.push(ms);
        },
      ),
    ).rejects.toThrow('fail-4');
    expect(tries).toBe(4);
    expect(waits).toEqual([200, 1000, 3000]);
  });
});
