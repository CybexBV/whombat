// @vitest-environment jsdom
/**
 * The equipment review in React (Home API 2.37), over the made-up Home box: an older Home box, anyone but the owner,
 * another route or a closed session is never asked; a role or route that changes forgets the list and any preview; a
 * `changed` of devices reads the list again; Confirm waits until every part is ticked and is sent once, with the
 * preview's token; a preview made stale by a change, or past its time, sends nothing; a lost answer reads the list
 * again and sends nothing again; a refusal and an error read the list again.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { EquipmentReviewRequest, HomeRole, HomeRoute } from '@whombat/home-api/v2';
import { EQUIPMENT_REQUEST } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { HomeLiveEvent } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  HOME_EQUIPMENT_REVIEW_KEY,
  type HomeEquipmentOptions,
  useHomeEquipmentReview,
  useHomeEquipmentSteps,
} from './equipmentReviewReact';
import { createDemoEquipment } from './fakeEquipmentReview';
import { makeHomeBoxQueryClient } from './react';

type Input = { action: string } & Record<string, unknown>;
const ASKED = EQUIPMENT_REQUEST as unknown as EquipmentReviewRequest;
const V37 = { major: 2, minor: 37 } as const;

function stand({
  now = () => Date.now(),
  delayPreview,
  confirm,
}: {
  now?: () => number;
  delayPreview?: Promise<void>;
  confirm?: (input: Input) => unknown;
} = {}) {
  const box = createDemoEquipment({ now });
  const sent: Input[] = [];
  const listeners = new Set<(e: HomeLiveEvent) => void>();
  const api: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'equipment.review') throw new Error(`unexpected ${call}`);
      sent.push(input);
      if (input.action === 'preview' && delayPreview) await delayPreview;
      if (input.action === 'confirm' && confirm) return confirm(input);
      return box.answer(input, { person: 'p_owner', role: 'owner', route: 'home_network' });
    }) as HomeAppApi['call'],
  };
  const live = {
    onLive(l: (e: HomeLiveEvent) => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
  const say = (event: HomeLiveEvent) =>
    act(() => {
      for (const l of listeners) l(event);
    });
  const count = (action: string) => sent.filter((i) => i.action === action).length;
  return { box, api, live, say, sent, count };
}

interface Props extends HomeEquipmentOptions {
  box: string;
}

function useBoth(api: HomeAppApi, o: Props) {
  const review = useHomeEquipmentReview(api, o);
  const steps = useHomeEquipmentSteps(api, {
    box: o.box,
    shown: review.access.view === 'shown',
    connected: o.connected,
    revision: review.revision,
    reading: review.reading,
  });
  return { review, steps };
}

function draw(api: HomeAppApi, props: Props) {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook((p: Props) => useBoth(api, p), { wrapper, initialProps: props });
  return { ...hook, qc };
}

const owner = (over: Partial<Props> = {}): Props => ({
  box: 'box-a',
  version: V37,
  role: 'owner' as HomeRole,
  route: 'home_network' as HomeRoute,
  connected: true,
  ...over,
});

async function previewed(h: ReturnType<typeof draw>) {
  await waitFor(() => expect(h.result.current.review.list).not.toBeNull());
  await act(async () => {
    await h.result.current.steps.askPreview(ASKED);
  });
  expect(h.result.current.steps.step.status).toBe('preview');
}

const tickAll = (h: ReturnType<typeof draw>) =>
  act(() => {
    for (const key of h.result.current.steps.checks) h.result.current.steps.tick(key, true);
  });

describe('who is asked', () => {
  it('never an older Home box, anyone but the owner, another route or a closed session', async () => {
    const s = stand();
    for (const over of [
      { version: { major: 2, minor: 36 } },
      { role: 'admin' as const },
      { role: 'member' as const },
      { role: null },
      { route: 'own_link' as const },
      { route: 'whombat' as const },
      { connected: false },
    ]) {
      const h = draw(s.api, owner(over));
      await act(async () => {});
      expect(h.result.current.review.list).toBeNull();
      h.unmount();
    }
    expect(s.sent).toEqual([]);
  });

  it('discards a delayed preview even if access returns before its answer', async () => {
    let release!: () => void;
    const delayPreview = new Promise<void>((resolve) => {
      release = resolve;
    });
    const s = stand({ delayPreview });
    const h = draw(s.api, owner());
    await waitFor(() => expect(h.result.current.review.revision).toBe(41));
    let pending: Promise<unknown> | undefined;
    act(() => {
      pending = h.result.current.steps.askPreview(ASKED);
    });
    expect(h.result.current.steps.step.status).toBe('previewing');
    h.rerender(owner({ route: 'own_link' }));
    h.rerender(owner());
    await act(async () => {
      release();
      await pending;
    });
    expect(h.result.current.steps.step).toEqual({ status: 'idle' });
    expect(s.count('confirm')).toBe(0);
  });

  it('forgets the list and any preview once the role or the route changes', async () => {
    const s = stand();
    const h = draw(s.api, owner({ live: s.live }));
    await previewed(h);
    h.rerender(owner({ live: s.live, route: 'own_link' }));
    await act(async () => {});
    expect(h.result.current.review.access).toEqual({ view: 'hidden', why: 'route' });
    expect(h.result.current.review.list).toBeNull();
    expect(h.result.current.steps.step).toEqual({ status: 'idle' });
    expect(h.qc.getQueryData(HOME_EQUIPMENT_REVIEW_KEY)).toBeUndefined();
    h.rerender(owner({ live: s.live, role: 'admin' }));
    await act(async () => {});
    expect(h.result.current.review.list).toBeNull();
    expect(s.count('confirm')).toBe(0);
  });
});

describe('the owner at home', () => {
  it('reads again on a change of devices', async () => {
    const s = stand();
    const h = draw(s.api, owner({ live: s.live }));
    await waitFor(() => expect(h.result.current.review.revision).toBe(41));
    s.box.set('ventilation', { status: 'missing' });
    await s.say({ type: 'message', seq: 1, message: { kind: 'changed', what: ['devices'] } as never });
    await waitFor(() => expect(h.result.current.review.revision).toBe(42));
    await s.say({ type: 'message', seq: 2, message: { kind: 'changed', what: ['people'] } as never });
    expect(s.count('list')).toBe(2);
  });

  it('confirms only once every part is ticked, once, with the preview’s token', async () => {
    const s = stand();
    const h = draw(s.api, owner());
    await previewed(h);
    expect(h.result.current.steps.checks).toEqual(['write:charging', 'write:current']);
    expect(h.result.current.steps.mayConfirm).toBe(false);
    // Nothing is sent until every part is ticked.
    await act(async () => {
      await h.result.current.steps.confirm();
    });
    expect(s.count('confirm')).toBe(0);
    act(() => h.result.current.steps.tick('write:charging', true));
    expect(h.result.current.steps.left).toBe(1);
    await tickAll(h);
    expect(h.result.current.steps.mayConfirm).toBe(true);
    const token = h.result.current.steps.preview?.confirm;
    await act(async () => {
      await h.result.current.steps.confirm();
    });
    expect(h.result.current.steps.step).toMatchObject({ status: 'saved', entry: { device: 'car-charger' } });
    expect(s.sent.filter((i) => i.action === 'confirm')).toEqual([
      { action: 'confirm', ...ASKED, confirm: token },
    ]);
    await waitFor(() =>
      expect(h.result.current.review.list?.devices[1]).toMatchObject({
        device: 'car-charger',
        status: 'pinned',
      }),
    );
  });

  it('sends nothing from a preview a change made stale', async () => {
    const s = stand();
    const h = draw(s.api, owner({ live: s.live }));
    await previewed(h);
    await tickAll(h);
    s.box.bump();
    await s.say({ type: 'read_again', why: 'reopened' });
    await waitFor(() => expect(h.result.current.steps.step).toEqual({ status: 'changed', why: 'revision' }));
    expect(h.result.current.steps.mayConfirm).toBe(false);
    await act(async () => {
      await h.result.current.steps.confirm();
    });
    expect(s.count('confirm')).toBe(0);
  });

  it('drops a preview when the session closes, and one past its time, sending nothing', async () => {
    const s = stand();
    const h = draw(s.api, owner());
    await previewed(h);
    h.rerender(owner({ connected: false }));
    await waitFor(() => expect(h.result.current.steps.step).toEqual({ status: 'changed', why: 'offline' }));

    // A preview whose five minutes end a moment from now.
    const late = stand({ now: () => Date.now() - 299_950 });
    const l = draw(late.api, owner());
    await previewed(l);
    await tickAll(l);
    await waitFor(() => expect(l.result.current.steps.step).toEqual({ status: 'expired' }));
    await act(async () => {
      await l.result.current.steps.confirm();
    });
    expect(late.count('confirm')).toBe(0);
  });

  it('after a lost answer reads the list again and sends nothing again', async () => {
    const s = stand({
      confirm: () => {
        throw new Error('the line dropped');
      },
    });
    const h = draw(s.api, owner());
    await previewed(h);
    await tickAll(h);
    const lists = s.count('list');
    await act(async () => {
      await h.result.current.steps.confirm();
    });
    expect(h.result.current.steps.step).toEqual({ status: 'lost', at: 'confirm' });
    await waitFor(() => expect(s.count('list')).toBe(lists + 1));
    await act(async () => {
      await h.result.current.steps.confirm();
    });
    expect(s.count('confirm')).toBe(1);
  });

  it('a refusal or an error reads the list again and stores nothing', async () => {
    const s = stand();
    const h = draw(s.api, owner());
    await previewed(h);
    await tickAll(h);
    s.box.failNextVerify();
    await act(async () => {
      await h.result.current.steps.confirm();
    });
    expect(h.result.current.steps.step).toMatchObject({
      status: 'refused',
      at: 'confirm',
      why: 'verify_failed',
    });
    await waitFor(() => expect(s.count('list')).toBe(2));
    expect(h.result.current.review.list?.devices[1]).toMatchObject({ status: 'missing' });

    const failing = stand({
      confirm: () => {
        throw new HomeBoxV2Error({ code: 'removed' });
      },
    });
    const f = draw(failing.api, owner());
    await previewed(f);
    await tickAll(f);
    await act(async () => {
      await f.result.current.steps.confirm();
    });
    expect(f.result.current.steps.step).toMatchObject({ status: 'failed', at: 'confirm' });
    await waitFor(() => expect(failing.count('list')).toBe(2));
  });

  it('a refused preview says why and reads the list again', async () => {
    const s = stand();
    const h = draw(s.api, owner());
    await waitFor(() => expect(h.result.current.review.list).not.toBeNull());
    await act(async () => {
      await h.result.current.steps.askPreview({ ...ASKED, identity: { ...ASKED.identity, firmware: '1.1' } });
    });
    expect(h.result.current.steps.step).toEqual({
      status: 'refused',
      at: 'preview',
      why: 'firmware_unsupported',
      device: 'car-charger',
    });
    await waitFor(() => expect(s.count('list')).toBe(2));
  });
});
