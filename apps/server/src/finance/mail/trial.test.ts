import { describe, expect, it } from 'vitest';
import { GoogleApiError } from '../../connectors/types';
import { isBusy, patiently } from './trial';

const busy = () => new GoogleApiError(429, 'Too many requests', 'rate_limited');

/** A call that fails with the given answers first, then gives `done`; it counts its calls. */
function callFailing(...answers: Error[]) {
  const left = [...answers];
  const call = async () => {
    call.calls++;
    const next = left.shift();
    if (next) throw next;
    return 'done';
  };
  call.calls = 0;
  return call;
}

describe('a test run while the mailbox is busy', () => {
  it('counts a rate limit and Google’s own passing faults as busy, nothing else', () => {
    expect(isBusy(busy())).toBe(true);
    expect(isBusy(new GoogleApiError(403, 'User-rate limit exceeded', 'rate_limited'))).toBe(true);
    expect(isBusy(new GoogleApiError(503, 'Backend error', 'other'))).toBe(true);
    expect(isBusy(new GoogleApiError(401, 'Invalid credentials', 'unauthorized'))).toBe(false);
    expect(isBusy(new GoogleApiError(404, 'Not found', 'not_found'))).toBe(false);
    expect(isBusy(new GoogleApiError(400, 'Bad request', 'other'))).toBe(false);
    expect(isBusy(new TypeError('fetch failed'))).toBe(false);
  });

  it('asks again after each wait until the mailbox answers', async () => {
    const slept: number[] = [];
    const call = callFailing(busy(), new GoogleApiError(500, 'Backend error', 'other'));
    const sleep = async (ms: number) => {
      slept.push(ms);
    };
    await expect(patiently(call, [1_000, 2_000, 4_000], sleep)).resolves.toBe('done');
    expect(call.calls).toBe(3);
    expect(slept).toEqual([1_000, 2_000]);
  });

  it('gives the last busy answer once the waits run out, or when a wait isn’t allowed', async () => {
    const sleep = async () => {};
    const always = callFailing(busy(), busy(), busy());
    await expect(patiently(always, [0, 0], sleep)).rejects.toMatchObject({ status: 429 });
    expect(always.calls).toBe(3);
    const late = callFailing(busy());
    await expect(patiently(late, [1_000], sleep, () => false)).rejects.toMatchObject({ status: 429 });
    expect(late.calls).toBe(1);
  });

  it('never asks again after an answer that isn’t busy', async () => {
    const call = callFailing(new GoogleApiError(401, 'Invalid credentials', 'unauthorized'));
    await expect(patiently(call, [0, 0], async () => {})).rejects.toMatchObject({ status: 401 });
    expect(call.calls).toBe(1);
  });
});
