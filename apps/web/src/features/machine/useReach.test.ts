import { act, renderHook } from '@testing-library/react';
import type { ApplianceSession } from '@whombat/client/session';
import type { ReachGetOutput } from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useReach } from './useReach';

const managedMock = vi.hoisted(() => ({
  readReach: vi.fn(),
  linkPollMs: vi.fn(),
}));

vi.mock('@whombat/client/managed', async (original) => {
  const actual = await original<typeof import('@whombat/client/managed')>();
  return {
    ...actual,
    readReach: (...args: unknown[]) => managedMock.readReach(...args),
    linkPollMs: (...args: unknown[]) => managedMock.linkPollMs(...args),
  };
});

afterEach(() => {
  vi.useRealTimers();
  managedMock.readReach.mockReset();
  managedMock.linkPollMs.mockReset();
});

describe('useReach polling while Link is starting', () => {
  it('continues scheduling polls after a transient read error instead of stalling', async () => {
    vi.useFakeTimers();
    const starting = { link: { state: 'starting' } } as unknown as ReachGetOutput;
    const ready = { link: { state: 'on' } } as unknown as ReachGetOutput;
    managedMock.linkPollMs.mockImplementation((link?: { state?: string }) =>
      link?.state === 'starting' ? 2000 : null,
    );
    managedMock.readReach
      .mockResolvedValueOnce(starting)
      .mockRejectedValueOnce(new Error('transient timeout'))
      .mockResolvedValueOnce(ready);

    const session = {} as ApplianceSession;
    const { result, unmount } = renderHook(() => useReach(session));

    // Read 1 resolves with starting -> poll scheduled in 2s.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(managedMock.readReach).toHaveBeenCalledTimes(1);
    expect(result.current.reach).toBe(starting);

    // After 2s, Read 2 rejects -> reach keeps `starting` (same identity), yet another poll is scheduled!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(managedMock.readReach).toHaveBeenCalledTimes(2);
    expect(result.current.reach).toBe(starting);

    // After another 2s, Read 3 succeeds and transitions Link to ready.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(managedMock.readReach).toHaveBeenCalledTimes(3);
    expect(result.current.reach).toBe(ready);

    // No further polls once Link is ready.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(managedMock.readReach).toHaveBeenCalledTimes(3);
    unmount();
  });
});
