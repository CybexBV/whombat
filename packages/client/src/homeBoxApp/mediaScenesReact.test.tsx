// @vitest-environment jsdom
/**
 * Pressing a scene whose player steps ask the person first (Home API 2.40), from a room's scenes, a favourite and a
 * dashboard: only a yes sends the digest shown, once, for that press; without sends no yes; cancel sends nothing;
 * steps that changed while asking are shown again; another session drops the question; a lost answer is never sent
 * again by itself; below 2.40 nothing asks. Film night and Juniper Court are the contract's examples.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { SceneRow } from '@whombat/home-api/v2';
import {
  FILM_NIGHT_SCENE,
  FILM_NIGHT_WITHOUT_YES,
  MEDIA_PAGE,
  MEDIA_SCENE_CALL_EXAMPLES,
  MEDIA_SCENES_LIST,
} from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { type DashSceneMissed, dashSceneNote } from './dashboards';
import { useHomeDashboardAct } from './dashboardsReact';
import type { HomeScenePressOptions } from './mediaScenesReact';
import { useHomeFavouriteAct } from './quickAccessReact';
import { makeHomeBoxQueryClient } from './react';
import { homeAppQueryKey } from './reactBase';
import { useHomeSceneApply } from './rulesReact';

afterEach(cleanup);

const FILM = FILM_NIGHT_SCENE.scene;
const DIGEST = FILM_NIGHT_SCENE.media.digest;
const OTHER_DIGEST = '0123456789abcdef0123456789abcdef';

type Sent = { scene: string; request: string; confirm?: string };

/** A Home box at 2.40 with Film night, answering each press as the contract's example. */
function box(o: { lose?: number } = {}) {
  const sent: Sent[] = [];
  let lose = o.lose ?? 0;
  let still = true;
  const app: HomeAppApi = {
    call: (async (name: string, input: Sent) => {
      if (name === 'scenes') return MEDIA_SCENES_LIST;
      if (name === 'media') return MEDIA_PAGE;
      if (name !== 'scenes.apply') throw new Error(`unexpected ${name}`);
      sent.push(input);
      if (lose > 0) {
        lose -= 1;
        throw new HomeBoxV2Error({ code: 'unreachable' } as never);
      }
      const example = input.confirm
        ? MEDIA_SCENE_CALL_EXAMPLES['scenes.apply'].output
        : FILM_NIGHT_WITHOUT_YES.output;
      return { ...example, request: input.request };
    }) as HomeAppApi['call'],
    reviewSession: () => () => still,
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return {
    app,
    qc,
    sent,
    wrapper,
    leave: () => {
      still = false;
    },
  };
}

const AT_40: HomeScenePressOptions = { minor: 40, box: 'box-a', session: 'mara:owner:local' };
const row = FILM_NIGHT_SCENE as unknown as SceneRow;

describe('a scene button whose steps ask first', () => {
  it('asks, and sends the digest shown only with a yes and only for that press', async () => {
    const h = box();
    const hook = renderHook(() => useHomeSceneApply(h.app, AT_40), { wrapper: h.wrapper });
    await act(() => hook.result.current.apply({ scene: FILM, name: 'Film night', row }));
    expect(h.sent).toEqual([]);
    expect(hook.result.current.ask).toMatchObject({ scene: FILM, digest: DIGEST, asks: [1], changed: false });
    await act(() => hook.result.current.answer('yes'));
    expect(hook.result.current.ask).toBeNull();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.confirm).toBe(DIGEST);
    expect(hook.result.current.press).toMatchObject({
      scene: FILM,
      state: 'done',
      output: { outcome: 'on_its_way' },
    });
    // The next press asks again: a yes is never kept.
    await act(() => hook.result.current.apply({ scene: FILM, name: 'Film night', row }));
    expect(hook.result.current.ask).not.toBeNull();
    expect(h.sent).toHaveLength(1);
  });

  it('presses without a yes when the person leaves those steps out, and sends nothing on cancel', async () => {
    const h = box();
    const hook = renderHook(() => useHomeSceneApply(h.app, AT_40), { wrapper: h.wrapper });
    await act(() => hook.result.current.apply({ scene: FILM, row }));
    await act(() => hook.result.current.answer('cancel'));
    expect(hook.result.current.ask).toBeNull();
    expect(h.sent).toEqual([]);
    await act(() => hook.result.current.apply({ scene: FILM, row }));
    await act(() => hook.result.current.answer('without'));
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).not.toHaveProperty('confirm');
    const press = hook.result.current.press;
    expect(press).toMatchObject({ state: 'done', output: { outcome: 'partly' } });
    // The steps go with the answer, so each step's outcome can be told.
    expect(press && 'steps' in press && press.steps?.length).toBe(3);
  });

  it('shows the steps again when they changed while it asked', async () => {
    const h = box();
    const key = homeAppQueryKey('scenes', { room: '*' });
    h.qc.setQueryData(key, [row]);
    const hook = renderHook(() => useHomeSceneApply(h.app, AT_40), { wrapper: h.wrapper });
    // A bare id: the row comes from the cache.
    await act(() => hook.result.current.apply(FILM));
    expect(hook.result.current.ask?.digest).toBe(DIGEST);
    h.qc.setQueryData(key, [{ ...row, media: { ...row.media, digest: OTHER_DIGEST } }]);
    await act(() => hook.result.current.answer('yes'));
    expect(h.sent).toEqual([]);
    expect(hook.result.current.ask).toMatchObject({ digest: OTHER_DIGEST, changed: true });
    await act(() => hook.result.current.answer('yes'));
    expect(h.sent.map((s) => s.confirm)).toEqual([OTHER_DIGEST]);
  });

  it('drops the question when the session changes, and sends nothing from it', async () => {
    const h = box();
    const hook = renderHook((o: HomeScenePressOptions) => useHomeSceneApply(h.app, o), {
      wrapper: h.wrapper,
      initialProps: AT_40,
    });
    await act(() => hook.result.current.apply({ scene: FILM, row }));
    expect(hook.result.current.ask).not.toBeNull();
    hook.rerender({ ...AT_40, session: 'mara:member:local' });
    expect(hook.result.current.ask).toBeNull();
    await act(() => hook.result.current.answer('yes'));
    expect(h.sent).toEqual([]);
    // A session that closed under the question: the yes goes nowhere.
    await act(() => hook.result.current.apply({ scene: FILM, row }));
    h.leave();
    await act(() => hook.result.current.answer('yes'));
    expect(h.sent).toEqual([]);
    expect(hook.result.current.ask).toBeNull();
  });

  // This used to send a lost answer once more with the same request. One engine owns control now (HOM-311): a send
  // alone never proves delivery, and Home may have set the scene before the answer was lost, so a repeat could undo
  // what someone changed at the wall since. The press is sent once, says it didn't go, and the page reads what Home has.
  it('sends a press whose answer was lost only once, and reads the rooms and players again', async () => {
    const h = box({ lose: 1 });
    const room = homeAppQueryKey('room', { room: 'living' });
    const media = homeAppQueryKey('media');
    h.qc.setQueryData(room, {});
    h.qc.setQueryData(media, { pages: [MEDIA_PAGE] });
    const hook = renderHook(() => useHomeSceneApply(h.app, AT_40), { wrapper: h.wrapper });
    await act(() => hook.result.current.apply({ scene: FILM, row }));
    await act(() => hook.result.current.answer('yes'));
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.confirm).toBe(DIGEST);
    expect(hook.result.current.press).toMatchObject({
      scene: FILM,
      state: 'failed',
      error: { code: 'unreachable' },
    });
    expect(h.qc.getQueryState(room)?.isInvalidated).toBe(true);
    expect(h.qc.getQueryState(media)?.isInvalidated).toBe(true);
    // Only the person's next press sends it again, with a request of its own.
    await act(() => hook.result.current.apply({ scene: FILM, row }));
    await act(() => hook.result.current.answer('yes'));
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]?.request).not.toBe(h.sent[0]?.request);
    expect(hook.result.current.press).toMatchObject({ state: 'done' });
  });

  it('never asks nor says yes below 2.40, or without the agreed minor', async () => {
    for (const options of [{ ...AT_40, minor: 39 }, undefined]) {
      const h = box();
      const hook = renderHook(() => useHomeSceneApply(h.app, options), { wrapper: h.wrapper });
      await act(() => hook.result.current.apply({ scene: FILM, row }));
      expect(hook.result.current.ask).toBeNull();
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]).not.toHaveProperty('confirm');
    }
  });
});

describe('a favourite and a dashboard’s scene button', () => {
  it('ask first as a room’s button does, and say which players didn’t go', async () => {
    const h = box();
    h.qc.setQueryData(homeAppQueryKey('scenes', { room: '*' }), [row]);
    const fav = renderHook(() => useHomeFavouriteAct(h.app, AT_40), { wrapper: h.wrapper });
    await act(() => fav.result.current.act({ key: 'fav-film', action: { kind: 'scene', scene: FILM } }));
    expect(fav.result.current.ask).toMatchObject({ key: 'fav-film', digest: DIGEST });
    await act(() => fav.result.current.answer('without'));
    expect(h.sent.at(-1)).not.toHaveProperty('confirm');
    // The screen asked first and stayed up: the tile names it, never “Applied”.
    expect(fav.result.current.press).toMatchObject({ key: 'fav-film', state: 'partly' });
    const names = (fav.result.current.press as { names: Record<string, string> }).names;
    expect(names['attic-screen']).toBe('Attic screen');

    const dash = renderHook(() => useHomeDashboardAct(h.app, undefined, AT_40), { wrapper: h.wrapper });
    await act(() =>
      dash.result.current.act(`scene:${FILM}`, { kind: 'scene', scene: FILM, name: 'Film night' }),
    );
    expect(dash.result.current.ask).toMatchObject({ key: `scene:${FILM}`, name: 'Film night' });
    await act(() => dash.result.current.answer('yes'));
    expect(h.sent.at(-1)?.confirm).toBe(DIGEST);
    expect(h.sent).toHaveLength(2);
    // Without the yes the dashboard's note names the screen that stayed up.
    await act(() =>
      dash.result.current.act(`scene:${FILM}`, { kind: 'scene', scene: FILM, name: 'Film night' }),
    );
    await act(() => dash.result.current.answer('without'));
    const missed = (dash.result.current.press as { scene: DashSceneMissed }).scene;
    expect(dashSceneNote(missed, { locale: 'en' })).toContain('attic screen');
  });
});
