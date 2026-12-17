// @vitest-environment jsdom
/**
 * Cameras in React (Home API 2.31): the list read page by page only where Home answers it, a snapshot asked piece by
 * piece and shown only once checked, kept only in the hook's memory and cleared when its time ends, the person's
 * access ends, the session changes or another Home box opens; nothing asked again by itself; and the owner's grants
 * given and revoked once at the revision seen, a lost answer read again and never resent. Hearth Court is invented.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  CAMERA_SNAPSHOT_PIECE_BYTES,
  type CameraGrantRow,
  type CameraMediaOp,
  type CameraRow,
  type CameraSnapshotPiece,
} from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { base64 } from '../svg';
import type { HomeAppApi } from './api';
import {
  HOME_CAMERAS_KEY,
  type HomeCameraSnapshotOptions,
  useHomeCameraAccess,
  useHomeCameraAccessChange,
  useHomeCameraSnapshot,
  useHomeCameras,
} from './camerasReact';
import { makeHomeBoxQueryClient } from './react';

type Sent = { call: string; input: Record<string, unknown> };

function stub(answer: (call: string, input: Record<string, unknown>, n: number) => unknown) {
  const sent: Sent[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      sent.push({ call, input });
      return answer(call, input, sent.length);
    }) as HomeAppApi['call'],
  };
  return { api, sent };
}

function wrapperOf() {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { qc, wrapper };
}

const V31 = { major: 2, minor: 31 };
const GATE: CameraRow = {
  source: 'yard',
  camera: 'gate-bell',
  name: 'Gate bell',
  live: true,
  connected: true,
  active: [],
  last: null,
  media: ['snapshot'],
  snapshot: ['standard'],
  stream: [],
};
const camera = (i: number): CameraRow => ({
  ...GATE,
  camera: `cam-${i}`,
  name: `Camera ${i}`,
  media: [],
  snapshot: [],
});

function jpeg(size: number): Uint8Array {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 13 + 5) & 255;
  b.set([0xff, 0xd8, 0xff], 0);
  return b;
}

function piecesOf(bytes: Uint8Array, over: Partial<CameraSnapshotPiece> = {}): CameraSnapshotPiece[] {
  const count = Math.ceil(bytes.length / CAMERA_SNAPSHOT_PIECE_BYTES);
  const at = Date.now();
  return Array.from({ length: count }, (_, index) => ({
    status: 'piece' as const,
    snapshot: 'sn_aGVhcnRoLWNvdXJ0LWdhdA',
    source: 'yard',
    camera: 'gate-bell',
    quality: 'standard' as const,
    contentType: 'image/jpeg' as const,
    taken: new Date(at).toISOString(),
    holds: new Date(at + 30_000).toISOString(),
    bytes: bytes.length,
    sha256: bytesToHex(sha256(bytes)),
    count,
    index,
    data: base64(
      bytes.subarray(index * CAMERA_SNAPSHOT_PIECE_BYTES, (index + 1) * CAMERA_SNAPSHOT_PIECE_BYTES),
    ),
    ...over,
  }));
}

/** A Home box that answers a snapshot with `pieces` (the first to `take`, the rest by index). */
function snapshotBox(pieces: readonly CameraSnapshotPiece[] | (() => readonly CameraSnapshotPiece[])) {
  return stub((call, input) => {
    if (call !== 'cameras.snapshot') throw new Error(`unexpected ${call}`);
    const all = typeof pieces === 'function' ? pieces() : pieces;
    return input.action === 'take' ? all[0] : all[input.index as number];
  });
}

const opts = (over: Partial<HomeCameraSnapshotOptions> = {}): HomeCameraSnapshotOptions => ({
  box: 'hb_hearth',
  session: 'hp_ilse|member|home_network',
  rows: [GATE],
  ...over,
});

describe('the camera list', () => {
  it('asks nothing below 2.31 or while the session is away', async () => {
    const { api, sent } = stub(() => ({ cameras: [GATE], next: null }));
    const { wrapper } = wrapperOf();
    const older = renderHook(
      () =>
        useHomeCameras(api, {
          version: { major: 2, minor: 30 },
          role: 'owner',
          route: 'home_network',
          connected: true,
        }),
      { wrapper },
    );
    const away = renderHook(
      () => useHomeCameras(api, { version: V31, role: 'owner', route: null, connected: false }),
      { wrapper: wrapperOf().wrapper },
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(older.result.current.access).toEqual({ view: 'older' });
    expect(away.result.current.rows).toBeNull();
    expect(sent).toEqual([]);
  });

  it('reads every page in Home’s order, each camera once', async () => {
    const first = Array.from({ length: 64 }, (_, i) => camera(i));
    const { api, sent } = stub((_c, input) =>
      input.after ? { cameras: [camera(63), camera(64)], next: null } : { cameras: first, next: 'c1' },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => useHomeCameras(api, { version: V31, role: 'member', route: 'own_link', connected: true }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.rows?.length).toBe(64));
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.more());
    await waitFor(() => expect(result.current.rows?.length).toBe(65));
    expect(sent.map((s) => s.input)).toEqual([{}, { after: 'c1' }]);
    expect(result.current.access).toMatchObject({ view: 'shown', snapshot: true, stream: false });
  });
});

describe('a snapshot', () => {
  it('asks each piece in order and shows the picture only once its size and SHA-256 hold, never in the cache', async () => {
    const bytes = jpeg(2 * CAMERA_SNAPSHOT_PIECE_BYTES + 77);
    const { api, sent } = snapshotBox(piecesOf(bytes));
    const { qc, wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeCameraSnapshot(api, opts()), { wrapper });
    await act(async () => {
      await result.current.take(GATE, 'standard');
    });
    expect(sent.map((s) => s.input)).toEqual([
      { action: 'take', source: 'yard', camera: 'gate-bell', quality: 'standard' },
      { action: 'piece', snapshot: 'sn_aGVhcnRoLWNvdXJ0LWdhdA', index: 1 },
      { action: 'piece', snapshot: 'sn_aGVhcnRoLWNvdXJ0LWdhdA', index: 2 },
    ]);
    const s = result.current.state;
    expect(s.status).toBe('shown');
    expect(s.status === 'shown' && Array.from(s.picture.bytes)).toEqual(Array.from(bytes));
    const cached = qc
      .getQueryCache()
      .getAll()
      .map((q) => q.state.data);
    expect(cached.some((d) => d instanceof Uint8Array)).toBe(false);
    expect(JSON.stringify(cached)).not.toContain(base64(bytes.subarray(0, 30)));
  });

  it('never shows a picture whose SHA-256 doesn’t match, and asks nothing again by itself', async () => {
    const bytes = jpeg(CAMERA_SNAPSHOT_PIECE_BYTES + 9);
    const { api, sent } = snapshotBox(piecesOf(bytes, { sha256: 'a'.repeat(64) }));
    const { result } = renderHook(() => useHomeCameraSnapshot(api, opts()), { wrapper: wrapperOf().wrapper });
    await act(async () => {
      await result.current.take(GATE, 'standard');
    });
    expect(result.current.state).toEqual({ status: 'spoiled', key: 'yard/gate-bell', why: 'digest' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toHaveLength(2);
  });

  it('says a refusal, reads the list again when the grant is gone, and a lost answer is never sent again', async () => {
    const { api, sent } = stub(() => ({ status: 'refused', why: 'expired' }));
    const { qc, wrapper } = wrapperOf();
    qc.setQueryData(HOME_CAMERAS_KEY, { pages: [{ cameras: [GATE], next: null }], pageParams: [null] });
    const { result } = renderHook(() => useHomeCameraSnapshot(api, opts()), { wrapper });
    await act(async () => {
      await result.current.take(GATE, 'standard');
    });
    expect(result.current.state).toEqual({ status: 'refused', key: 'yard/gate-bell', why: 'expired' });
    expect(qc.getQueryState(HOME_CAMERAS_KEY)?.isInvalidated).toBe(true);
    const lost = stub(() => {
      throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
    });
    const second = renderHook(() => useHomeCameraSnapshot(lost.api, opts()), { wrapper });
    await act(async () => {
      await second.result.current.take(GATE, 'standard');
    });
    expect(second.result.current.state.status).toBe('failed');
    await new Promise((r) => setTimeout(r, 20));
    expect(lost.sent).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it('takes one at a time', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const pieces = piecesOf(jpeg(500));
    const { api, sent } = stub(async () => {
      await gate;
      return pieces[0];
    });
    const { result } = renderHook(() => useHomeCameraSnapshot(api, opts()), { wrapper: wrapperOf().wrapper });
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.take(GATE, 'standard');
    });
    await waitFor(() => expect(result.current.taking).toBe(true));
    await act(async () => {
      await result.current.take(GATE, 'standard');
    });
    release();
    await act(async () => {
      await first;
    });
    expect(sent).toHaveLength(1);
    expect(result.current.state.status).toBe('shown');
  });

  it('clears the picture when its time ends', async () => {
    const { api } = snapshotBox(piecesOf(jpeg(800)));
    const { result } = renderHook(() => useHomeCameraSnapshot(api, opts({ showMs: 40 })), {
      wrapper: wrapperOf().wrapper,
    });
    await act(async () => {
      await result.current.take(GATE, 'standard');
    });
    expect(result.current.state.status).toBe('shown');
    await waitFor(() =>
      expect(result.current.state).toEqual({ status: 'cleared', key: 'yard/gate-bell', why: 'expired' }),
    );
  });

  it('clears the picture when the camera no longer opens snapshots for the person, or the session changes', async () => {
    const { api } = snapshotBox(piecesOf(jpeg(800)));
    const { result, rerender } = renderHook((o: HomeCameraSnapshotOptions) => useHomeCameraSnapshot(api, o), {
      wrapper: wrapperOf().wrapper,
      initialProps: opts(),
    });
    await act(async () => {
      await result.current.take(GATE, 'standard');
    });
    // Read again with the same grant: the picture stays.
    rerender(opts({ rows: [{ ...GATE }] }));
    expect(result.current.state.status).toBe('shown');
    rerender(opts({ rows: [{ ...GATE, media: [], snapshot: [] }] }));
    expect(result.current.state).toEqual({ status: 'cleared', key: 'yard/gate-bell', why: 'revoked' });

    await act(async () => {
      await result.current.take(GATE, 'standard');
    });
    rerender(opts({ rows: [GATE] }));
    await act(async () => {
      await result.current.take(GATE, 'standard');
    });
    expect(result.current.state.status).toBe('shown');
    rerender(opts({ session: null }));
    expect(result.current.state).toEqual({ status: 'cleared', key: 'yard/gate-bell', why: 'session' });
  });

  it('drops everything, a late answer too, when another Home box opens', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const pieces = piecesOf(jpeg(500));
    const { api } = stub(async () => {
      await gate;
      return pieces[0];
    });
    const { result, rerender } = renderHook((o: HomeCameraSnapshotOptions) => useHomeCameraSnapshot(api, o), {
      wrapper: wrapperOf().wrapper,
      initialProps: opts(),
    });
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.take(GATE, 'standard');
    });
    rerender(opts({ box: 'hb_other' }));
    release();
    await act(async () => {
      await first;
    });
    expect(result.current.state).toEqual({ status: 'idle' });
  });
});

describe('the owner’s grants', () => {
  const ILSE: CameraGrantRow = {
    grant: 'cg_aaaaaaaaaaaaaaaa',
    person: 'hp_ilsevandenbergaa',
    name: 'Ilse',
    role: 'member',
    roleNow: 'member',
    source: 'yard',
    camera: 'gate-bell',
    ops: ['snapshot'],
    from: '2027-03-01T10:00:00+01:00',
    until: '2099-03-31T10:00:00+02:00',
  };

  it('reads the grants, and gives once at the revision seen; a stale one is refused and read again', async () => {
    let revision = 4;
    const { api, sent } = stub((call, input) => {
      if (call === 'cameras.access') return { status: 'grants', revision, grants: [ILSE], next: null };
      if (call === 'cameras.access.set') {
        if (input.revision !== revision) return { status: 'refused', why: 'stale', revision };
        revision += 1;
        return { status: 'granted', revision, grant: { ...ILSE, ops: input.ops } };
      }
      if (call === 'cameras') return { cameras: [GATE], next: null };
      throw new Error(call);
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({ list: useHomeCameraAccess(api, true), change: useHomeCameraAccessChange(api, 'hb_hearth') }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.list.revision).toBe(4));
    const ask = {
      person: ILSE.person,
      source: 'yard',
      camera: 'gate-bell',
      ops: ['snapshot', 'stream'] as CameraMediaOp[],
      days: 30,
    };
    await act(async () => {
      await result.current.change.give({ ...ask, revision: 4 });
    });
    expect(result.current.change.state).toMatchObject({ status: 'given' });
    await waitFor(() => expect(result.current.list.revision).toBe(5));
    await act(async () => {
      await result.current.change.give({ ...ask, revision: 4 });
    });
    expect(result.current.change.state).toEqual({ status: 'refused', why: 'stale' });
    expect(sent.filter((s) => s.call === 'cameras.access.set')).toHaveLength(2);
  });

  it('revokes at the revision seen; a lost answer reads the grants again and sends nothing again', async () => {
    let lose = true;
    const { api, sent } = stub((call) => {
      if (call === 'cameras.access') return { status: 'grants', revision: 9, grants: [ILSE], next: null };
      if (call === 'cameras.access.revoke') {
        if (lose) throw new HomeBoxV2Error({ code: 'tunnel', problem: 'closed' });
        return { status: 'revoked', revision: 10 };
      }
      return { cameras: [GATE], next: null };
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({ list: useHomeCameraAccess(api, true), change: useHomeCameraAccessChange(api, 'hb_hearth') }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.list.grants).toHaveLength(1));
    const reads = () => sent.filter((s) => s.call === 'cameras.access').length;
    const before = reads();
    await act(async () => {
      await result.current.change.revoke(ILSE, 9);
    });
    expect(result.current.change.state).toEqual({ status: 'lost' });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.filter((s) => s.call === 'cameras.access.revoke')).toEqual([
      { call: 'cameras.access.revoke', input: { revision: 9, grant: ILSE.grant } },
    ]);
    lose = false;
    await act(async () => {
      await result.current.change.revoke(ILSE, 9);
    });
    expect(result.current.change.state).toEqual({ status: 'revoked', grant: ILSE });
  });

  it('says Home refused the route and keeps no grants', async () => {
    const { api } = stub(() => ({ status: 'refused', why: 'route', revision: 3 }));
    const { result } = renderHook(() => useHomeCameraAccess(api, true), { wrapper: wrapperOf().wrapper });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.grants).toBeNull();
    expect((result.current.error as { why?: string }).why).toBe('route');
  });
});
