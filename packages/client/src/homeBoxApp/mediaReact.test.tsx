// @vitest-environment jsdom
/**
 * Media players in React (Home API 2.35): the list read page by page only where Home answers it; each press one action
 * with a request id of its own, a second press while one is on its way sending nothing; a lost answer said as unknown
 * and never sent again, the players read again instead; a late answer after the session changed dropped; a grant that
 * names the review seen, a stale review read again and never granted in its place; revoking once. Larkspur Lane is
 * invented.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { MediaPlayerRow } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { applyHomeLiveMessage } from './live';
import { useHomeMedia, useHomeMediaAct, useHomeMediaGrant, useHomeMediaReview } from './mediaReact';
import { makeHomeBoxQueryClient } from './react';

type Sent = { call: string; input: Record<string, unknown> };

function stub(answer: (call: string, input: Record<string, unknown>, n: number) => unknown) {
  const sent: Sent[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      sent.push({ call, input });
      return answer(call, input, sent.filter((s) => s.call === call).length);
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

const V35 = { major: 2, minor: 35 };
const ROW: MediaPlayerRow = {
  player: 'lounge-speaker',
  device: 'lounge-speaker',
  name: 'Lounge speaker',
  room: 'lounge',
  kind: 'media_player',
  via: 'heos',
  private: false,
  availability: 'online',
  fresh: true,
  observed: '2027-02-03T19:58:00+01:00',
  power: 'on',
  playback: 'playing',
  appliance: 'ready',
  volume: 20,
  muted: false,
  source: null,
  radio: null,
  screen: null,
  group: null,
  lampHours: null,
  faults: [],
  manual: null,
  last: null,
  may: {
    permission: 'allowed',
    acts: ['set_volume', 'set_mute'],
    sources: [],
    presets: [],
    keys: [],
    maxVolume: 60,
  },
};
const row = (i: number): MediaPlayerRow => ({ ...ROW, player: `player-${i}`, name: `Player ${i}` });
const SUBJECT = { rule: 'hr_movienightlarkspu' };
const review = (digest: string) => ({
  status: 'review',
  subject: SUBJECT,
  review: digest,
  family: 1,
  fanOut: 1,
  steps: [],
  blocks: false,
  grant: null,
});

describe('the players', () => {
  it('asks nothing of a Home box below 2.35', async () => {
    const { api, sent } = stub(() => ({ players: [], groups: [], next: null }));
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () =>
        useHomeMedia(api, {
          version: { major: 2, minor: 34 },
          role: 'owner',
          route: 'home_network',
          connected: true,
        }),
      { wrapper },
    );
    expect(result.current.access.view).toBe('older');
    await new Promise((r) => setTimeout(r, 10));
    expect(sent).toEqual([]);
  });

  it('reads every page, the groups with the first, each player once', async () => {
    const { api, sent } = stub((_call, input) =>
      input.after
        ? { players: [row(16), row(1)], groups: null, next: null }
        : {
            players: Array.from({ length: 16 }, (_, i) => row(i)),
            groups: [],
            next: 'page-two',
          },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => useHomeMedia(api, { version: V35, role: 'member', route: 'whombat', connected: true }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.rows?.length).toBe(16));
    expect(result.current.groups).toEqual([]);
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.more());
    await waitFor(() => expect(result.current.rows?.length).toBe(17));
    expect(sent.map((s) => s.input)).toEqual([{}, { after: 'page-two' }]);
  });
});

describe('one action, once', () => {
  const opts = { box: 'hb_larkspur', session: 'hp_ada|owner|home_network' };

  it('sends one action per press with its own request id, and nothing while one is on its way', async () => {
    let release: (v: unknown) => void = () => {};
    const { api, sent } = stub((call, input, n) => {
      if (call !== 'media.act') return { players: [ROW], groups: [], next: null };
      if (n > 1) return { status: 'sent', request: input.request, player: input.player, again: false };
      return new Promise((r) => {
        release = r;
      });
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeMediaAct(api, opts), { wrapper });
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.act('lounge-speaker', { kind: 'set_mute', muted: true }, { confirmed: false });
    });
    await waitFor(() => expect(result.current.sending).toBe(true));
    await act(async () => {
      await result.current.act('lounge-speaker', { kind: 'set_mute', muted: true }, { confirmed: false });
    });
    expect(sent.filter((s) => s.call === 'media.act')).toHaveLength(1);
    const request = sent[0]?.input.request as string;
    release({ status: 'confirmed', request, player: 'lounge-speaker', again: false });
    await act(async () => {
      await first;
    });
    expect(result.current.state.status).toBe('answered');
    await act(async () => {
      await result.current.act(
        'lounge-speaker',
        { kind: 'set_volume', percent: 30 },
        { confirmed: true, room: 'lounge' },
      );
    });
    const acts = sent.filter((s) => s.call === 'media.act');
    expect(acts).toHaveLength(2);
    expect(acts[1]?.input.request).not.toBe(request);
    expect(acts[1]?.input).toMatchObject({
      confirmed: true,
      room: 'lounge',
      act: { kind: 'set_volume', percent: 30 },
    });
    expect(String(acts[1]?.input.request)).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });

  it('says a lost answer as unknown, reads the players again and never sends it again', async () => {
    const { api, sent } = stub((call) => {
      if (call === 'media.act') throw new Error('socket closed');
      return { players: [ROW], groups: [], next: null };
    });
    const { wrapper, qc } = wrapperOf();
    const media = renderHook(
      () => useHomeMedia(api, { version: V35, role: 'member', route: 'home_network', connected: true }),
      { wrapper },
    );
    await waitFor(() => expect(media.result.current.rows).not.toBeNull());
    const { result } = renderHook(() => useHomeMediaAct(api, opts), { wrapper });
    await act(async () => {
      await result.current.act('lounge-speaker', { kind: 'set_volume', percent: 40 }, { confirmed: false });
    });
    expect(result.current.state.status).toBe('lost');
    await waitFor(() => expect(sent.filter((s) => s.call === 'media').length).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.filter((s) => s.call === 'media.act')).toHaveLength(1);
    expect(qc.getQueryCache().findAll().length).toBeGreaterThan(0);
  });

  it('says a refusal Home answered with as failed, not as unknown', async () => {
    const { api } = stub(() => {
      throw new HomeBoxV2Error({ code: 'not_allowed' } as never);
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeMediaAct(api, opts), { wrapper });
    await act(async () => {
      await result.current.act('lounge-speaker', { kind: 'set_mute', muted: false }, { confirmed: false });
    });
    expect(result.current.state.status).toBe('failed');
  });

  it('drops an answer that comes after the session changed', async () => {
    let release: (v: unknown) => void = () => {};
    const { api } = stub(
      () =>
        new Promise((r) => {
          release = r;
        }),
    );
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ session }) => useHomeMediaAct(api, { box: 'hb_larkspur', session }),
      {
        wrapper,
        initialProps: { session: 'hp_ada|owner|home_network' as string | null },
      },
    );
    let pending: Promise<unknown> = Promise.resolve();
    act(() => {
      pending = result.current.act('lounge-speaker', { kind: 'set_mute', muted: true }, { confirmed: false });
    });
    rerender({ session: 'hp_ada|owner|whombat' });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));
    release({ status: 'confirmed', request: 'wAAAAAAAA', player: 'lounge-speaker', again: false });
    await act(async () => {
      await pending;
    });
    expect(result.current.state.status).toBe('idle');
  });
});

describe('the review and its grant', () => {
  it('grants the review seen once; a stale one reads the review again and grants nothing in its place', async () => {
    let digest = 'a'.repeat(32);
    const { api, sent } = stub((call, input) => {
      if (call === 'media.review') return review(digest);
      if (call === 'media.grant') {
        if (input.reviewed !== digest) return { status: 'refused', why: 'stale' };
        return { status: 'granted', review: digest, grant: { state: 'unreadable' } };
      }
      throw new Error(call);
    });
    const { wrapper } = wrapperOf();
    const read = renderHook(() => useHomeMediaReview(api, SUBJECT, true), { wrapper });
    await waitFor(() => expect(read.result.current.data).toBeDefined());
    const { result } = renderHook(() => useHomeMediaGrant(api, { box: 'hb_larkspur', subject: SUBJECT }), {
      wrapper,
    });
    digest = 'b'.repeat(32);
    await act(async () => {
      await result.current.grant('a'.repeat(32), 30);
    });
    expect(result.current.state).toEqual({ status: 'refused', kind: 'grant', why: 'stale' });
    await waitFor(() => expect(sent.filter((s) => s.call === 'media.review').length).toBe(2));
    expect(sent.filter((s) => s.call === 'media.grant')).toEqual([
      { call: 'media.grant', input: { subject: SUBJECT, reviewed: 'a'.repeat(32), days: 30 } },
    ]);
    await act(async () => {
      await result.current.grant('b'.repeat(32), null);
    });
    expect(sent.filter((s) => s.call === 'media.grant')[1]?.input).toEqual({
      subject: SUBJECT,
      reviewed: 'b'.repeat(32),
      days: null,
    });
  });

  it('says a lost grant or revoke as unknown and sends it once only', async () => {
    const { api, sent } = stub((call) => {
      if (call === 'media.review') return review('c'.repeat(32));
      throw new Error('gone');
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeMediaGrant(api, { box: 'hb_larkspur', subject: SUBJECT }), {
      wrapper,
    });
    await act(async () => {
      await result.current.revoke();
    });
    expect(result.current.state).toEqual({ status: 'lost', kind: 'revoke' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.filter((s) => s.call === 'media.revoke')).toHaveLength(1);
  });

  it('revokes, and says a revoke with nothing to revoke as refused', async () => {
    let n = 0;
    const { api } = stub((call) => {
      if (call === 'media.revoke') {
        n += 1;
        return n === 1 ? { status: 'revoked' } : { status: 'refused', why: 'no_grant' };
      }
      return review('d'.repeat(32));
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeMediaGrant(api, { box: 'hb_larkspur', subject: SUBJECT }), {
      wrapper,
    });
    await act(async () => {
      await result.current.revoke();
    });
    expect(result.current.state).toEqual({ status: 'revoked' });
    await act(async () => {
      await result.current.revoke();
    });
    expect(result.current.state).toEqual({ status: 'refused', kind: 'revoke', why: 'no_grant' });
  });
});

describe('players kept current by Home’s live messages', () => {
  it('reads the players again when devices or the person change, and not for a rule', async () => {
    const { api, sent } = stub(() => ({ players: [ROW], groups: [], next: null }));
    const { qc, wrapper } = wrapperOf();
    const { result } = renderHook(
      () => useHomeMedia(api, { version: V35, role: 'member', route: 'home_network', connected: true }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    const reads = () => sent.filter((s) => s.call === 'media').length;
    act(() => {
      applyHomeLiveMessage(qc, { kind: 'changed', what: ['rules'] } as never);
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(reads()).toBe(1);
    act(() => {
      applyHomeLiveMessage(qc, { kind: 'changed', what: ['devices'] } as never);
    });
    await waitFor(() => expect(reads()).toBe(2));
    act(() => {
      applyHomeLiveMessage(qc, { kind: 'changed', what: ['you'] } as never);
    });
    await waitFor(() => expect(reads()).toBe(3));
  });
});
