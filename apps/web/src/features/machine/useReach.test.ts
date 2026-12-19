import { act, renderHook } from '@testing-library/react';
import { type ApplianceSession, OperationError, sessionOps } from '@whombat/client/session';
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

describe('useReach: Open from anywhere', () => {
  it('shows what the box answered once it saved, and keeps what was shown when it didn’t', async () => {
    managedMock.linkPollMs.mockReturnValue(null);
    const own = { host: 'maple.whombat.app', reachable: true };
    managedMock.readReach.mockResolvedValue({ link: { state: 'on' }, ownAddress: own, tailscale: null });
    const set = vi.spyOn(sessionOps, 'ownAddressReachSet');
    set.mockResolvedValueOnce({ ownAddress: { ...own, reachable: false } } as never);
    set.mockRejectedValueOnce(new OperationError('ownAddress.reach.set', 403, 'forbidden', 'refused'));
    const session = {} as ApplianceSession;
    const { result, unmount } = renderHook(() => useReach(session));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.reach?.ownAddress?.reachable).toBe(true);

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.setOpen(false);
    });
    expect(saved).toBe(true);
    expect(set).toHaveBeenLastCalledWith(session, false);
    expect(result.current.reach?.ownAddress?.reachable).toBe(false);

    await act(async () => {
      saved = await result.current.setOpen(true);
    });
    expect(saved).toBe(false);
    expect(result.current.reach?.ownAddress?.reachable).toBe(false);
    expect(result.current.openBusy).toBe(false);
    set.mockRestore();
    unmount();
  });
});

describe('useReach: Old address', () => {
  it('shows what the box answered once it saved, and keeps what was shown when it didn’t', async () => {
    managedMock.linkPollMs.mockReturnValue(null);
    const own = { host: 'maple.whombat.app', reachable: true, closed: false, onlyHere: 0 };
    managedMock.readReach.mockResolvedValue({ link: { state: 'on' }, ownAddress: own, tailscale: null });
    const set = vi.spyOn(sessionOps, 'ownAddressClosedSet');
    set.mockResolvedValueOnce({ ownAddress: { ...own, closed: true } } as never);
    set.mockRejectedValueOnce(new OperationError('ownAddress.closed.set', 403, 'forbidden', 'refused'));
    const session = {} as ApplianceSession;
    const { result, unmount } = renderHook(() => useReach(session));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.reach?.ownAddress?.closed).toBe(false);

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.setClosed(true);
    });
    expect(saved).toBe(true);
    expect(set).toHaveBeenLastCalledWith(session, true);
    expect(result.current.reach?.ownAddress?.closed).toBe(true);

    await act(async () => {
      saved = await result.current.setClosed(false);
    });
    expect(saved).toBe(false);
    expect(result.current.reach?.ownAddress?.closed).toBe(true);
    expect(result.current.closedBusy).toBe(false);
    set.mockRestore();
    unmount();
  });
});
