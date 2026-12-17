/**
 * Scenes that play on players and screens (Home API 2.40) on the web, against the made-up Home box with Film night and
 * Morning radio seeded: a press whose steps ask the person opens a real dialog (focus on Cancel, Escape sends nothing),
 * Without sends no yes, a yes names the steps shown and changed steps are shown again first, the line and each step's
 * outcome follow a press that went partly, favourites and dashboards ask the same way, and an app at 2.39 never asks.
 * The scene editor shows the steps in order, sends them with the draft and, saved, stays open on what they need next.
 * Facts, not long text: the words come from the shared catalog, so rewording doesn't mean editing these.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeMediaSceneWords } from '@whombat/client/home-box';
import { fillWords, homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, type FakeHomePerson } from '@whombat/client/home-box-app/fake';
import { describe, expect, it } from 'vitest';
import { createAppServices } from '../../app/services';
import { renderApp, testQueryClient } from '../../test/renderApp';
import {
  dashboardSceneMedia,
  favouriteSceneMedia,
  grantSceneMedia,
  reorderSceneMedia,
  sceneMediaHub,
  sceneMediaIds,
} from './homeSceneMediaFake';

const M = homeMediaSceneWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);

type Hub = ReturnType<typeof sceneMediaHub>;
type Ids = Awaited<ReturnType<typeof sceneMediaIds>>;
type Row = { scene: string; media?: { digest: string } };

const waitForEl = (selector: string, within: ParentNode = document) =>
  waitFor(() => {
    const found = within.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

/** The app on the made-up Home box with media scenes, every call the page makes kept. */
async function open(
  path: (ids: Ids, ready: string | null) => string,
  o: { as?: FakeHomePerson; minor?: number; ready?: (hub: Hub, ids: Ids) => Promise<unknown> } = {},
) {
  const hub = sceneMediaHub({ ...(o.as && { as: o.as }), ...(o.minor !== undefined && { minor: o.minor }) });
  const ids = await sceneMediaIds(hub.app);
  const made = await o.ready?.(hub, ids);
  const ready = typeof made === 'string' ? made : null;
  const calls: { call: string; input: Record<string, unknown> }[] = [];
  const session = hub.app.session;
  const call = session.call.bind(session);
  session.call = ((name: string, input: Record<string, unknown>) => {
    calls.push({ call: name, input });
    return call(name as never, input as never);
  }) as typeof session.call;
  const services = createAppServices({ fixtures: {}, homeBoxes: hub, queryClient: testQueryClient() });
  const app = renderApp(path(ids, ready), services);
  const sent = (name: string) => calls.filter((c) => c.call === name).map((c) => c.input);
  return { ...app, hub, ids, sent };
}

const dialog = () => screen.findByRole('dialog', { name: /Film night/ });
const answer = (box: HTMLElement, a: 'yes' | 'without' | 'cancel') =>
  box.querySelector(`[data-home-scene-ask-answer="${a}"]`) as HTMLButtonElement;
const statuses = (list: Element) =>
  [...list.querySelectorAll('[data-home-scene-outcome]')].map((o) =>
    o.getAttribute('data-home-scene-outcome'),
  );
/** A scene's button once the scenes' rows are read and its mark is on it. */
const marked = (scene: string, within: ParentNode = document) =>
  waitForEl(
    `[data-home-scene="${scene}"][aria-describedby], [data-dash-scene="${scene}"][aria-describedby]`,
    within,
  );

describe('a scene that plays on players and screens', () => {
  it('asks first in a real dialog: focus on Cancel, Escape sends nothing and gives focus back', async () => {
    const user = userEvent.setup();
    const { ids, sent } = await open(() => BASE);
    const card = await waitForEl('[data-home-scenes="home"]');
    const film = await marked(ids.film, card);
    // The button tells screen readers it plays on players and asks first, not by an icon alone.
    const mark = document.getElementById(film.getAttribute('aria-describedby') ?? '');
    expect(mark?.textContent).toContain(M.button.media);
    expect(mark?.textContent).toContain(M.button.asks);
    await user.click(film);
    const box = await dialog();
    await waitFor(() => expect(document.activeElement).toBe(answer(box, 'cancel')));
    // The whole scene in order, the step that asks marked with words.
    const steps = box.querySelectorAll('[data-home-scene-ask-step]');
    expect(steps).toHaveLength(3);
    expect([...steps].map((s) => s.getAttribute('data-asks'))).toEqual(['false', 'true', 'false']);
    expect(steps[1]?.textContent).toContain(M.button.asks);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent('scenes.apply')).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(film));
  });

  it('sends no yes without these steps, then says which players didn’t go, step by step', async () => {
    const user = userEvent.setup();
    const { ids, sent } = await open(() => BASE);
    const card = await waitForEl('[data-home-scenes="home"]');
    await user.click(await marked(ids.film, card));
    await user.click(answer(await dialog(), 'without'));
    await waitFor(() => expect(sent('scenes.apply')).toHaveLength(1));
    expect(sent('scenes.apply')[0]).not.toHaveProperty('confirm');
    // Nothing granted yet: no step went, and the line and each step say so.
    const outcomes = await waitForEl('[data-home-scene-outcomes]', card);
    expect(statuses(outcomes)).toEqual(['not_done', 'not_done', 'not_done']);
    const line = card.querySelector('[data-home-scene-line]') as HTMLElement;
    expect(line.getAttribute('aria-live')).toBe('polite');
    expect(line.textContent).toContain('Film night');
    expect(line.contains(outcomes)).toBe(false);
  });

  it('sends the digest shown with a yes, once granted, and every step goes', async () => {
    const user = userEvent.setup();
    const { ids, sent, hub } = await open(() => BASE, { ready: (h, i) => grantSceneMedia(h.app, i.film) });
    const card = await waitForEl('[data-home-scenes="home"]');
    await user.click(await marked(ids.film, card));
    await user.click(answer(await dialog(), 'yes'));
    await waitFor(() => expect(sent('scenes.apply')).toHaveLength(1));
    const rows = (await hub.app.session.call('scenes', { limit: 100 })) as { scenes: Row[] };
    expect(sent('scenes.apply')[0]?.confirm).toBe(
      rows.scenes.find((s) => s.scene === ids.film)?.media?.digest,
    );
    await waitFor(() =>
      expect(card.querySelector('[data-home-scene-line]')?.textContent).toContain('Film night'),
    );
    expect(card.querySelector('[data-home-scene-outcomes]')).toBeNull();
  });

  it('shows steps that changed while it asked again, and a yes counts only for the steps shown', async () => {
    const user = userEvent.setup();
    const { ids, sent, hub } = await open(() => BASE, { ready: (h, i) => grantSceneMedia(h.app, i.film) });
    const card = await waitForEl('[data-home-scenes="home"]');
    await user.click(await marked(ids.film, card));
    const box = await dialog();
    expect(box.querySelector('[data-home-scene-ask-changed]')).toBeNull();
    const before = () => [...box.querySelectorAll('[data-home-scene-ask-step]')].map((s) => s.textContent);
    const shown = before();
    // Someone changes the scene's steps while the question is open; the page reads the scenes again.
    const reads = sent('scenes').length;
    await reorderSceneMedia(hub.app, ids.film);
    await waitFor(() => expect(sent('scenes').length).toBeGreaterThan(reads));
    await user.click(answer(box, 'yes'));
    await waitForEl('[data-home-scene-ask-changed]');
    expect(sent('scenes.apply')).toHaveLength(0);
    // The steps are shown again as they are now, before a yes counts.
    const again = await dialog();
    expect([...again.querySelectorAll('[data-home-scene-ask-step]')].map((s) => s.textContent)).not.toEqual(
      shown,
    );
    await user.click(answer(again, 'yes'));
    await waitFor(() => expect(sent('scenes.apply')).toHaveLength(1));
    const rows = (await hub.app.session.call('scenes', { limit: 100 })) as { scenes: Row[] };
    expect(sent('scenes.apply')[0]?.confirm).toBe(
      rows.scenes.find((s) => s.scene === ids.film)?.media?.digest,
    );
  });

  it('never asks or says yes on a Home box at 2.39, where scenes have no player steps', async () => {
    const user = userEvent.setup();
    // Kept among the favourites as the harness keeps them: the scenes this older Home box lists, Film night alone.
    const { ids, sent } = await open(() => BASE, { minor: 39, ready: (h) => favouriteSceneMedia(h.app) });
    expect(ids.radio).toBe('');
    const card = await waitForEl('[data-home-scenes="home"]');
    const film = await waitForEl(`[data-home-scene="${ids.film}"]`, card);
    expect(film.getAttribute('aria-describedby')).toBeNull();
    const favourites = await waitForEl('[data-home-favourites="shown"]');
    await waitFor(() => expect(favourites.querySelectorAll('button[data-home-favourite]')).toHaveLength(1));
    expect(document.querySelector('[data-home-scene-media]')).toBeNull();
    await user.click(film);
    await waitFor(() => expect(sent('scenes.apply')).toHaveLength(1));
    expect(sent('scenes.apply')[0]).not.toHaveProperty('confirm');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('[data-home-scene-outcomes]')).toBeNull();
  });

  it('asks from a favourite, and a tile whose steps didn’t go says so instead of Applied', async () => {
    const user = userEvent.setup();
    const { ids, sent } = await open(() => BASE, { ready: (h) => favouriteSceneMedia(h.app) });
    const card = await waitForEl('[data-home-favourites="shown"]');
    const tile = await waitFor(() => {
      const t = [...card.querySelectorAll<HTMLElement>('button[data-home-favourite]')].find((b) =>
        b.textContent?.includes('Film night'),
      );
      if (!t?.getAttribute('aria-describedby')) throw new Error('no marked tile yet');
      return t;
    });
    await user.click(tile);
    const box = await dialog();
    await waitFor(() => expect(document.activeElement).toBe(answer(box, 'cancel')));
    await user.click(answer(box, 'without'));
    await waitFor(() => expect(sent('scenes.apply')).toHaveLength(1));
    expect(sent('scenes.apply')[0]).toMatchObject({ scene: ids.film });
    expect(sent('scenes.apply')[0]).not.toHaveProperty('confirm');
    const note = await waitForEl('[data-home-scene-partly] [data-home-scene-outcomes]', card);
    expect(statuses(note)).toHaveLength(3);
    expect(tile.textContent).not.toContain('Applied');
  });

  it('asks from a dashboard’s scene button, and Cancel sends nothing', async () => {
    const user = userEvent.setup();
    const { ids, sent } = await open((_, id) => `${BASE}/dashboards/${id}`, {
      ready: (h) => dashboardSceneMedia(h.app),
    });
    await user.click(await marked(ids.film));
    const box = await dialog();
    await waitFor(() => expect(document.activeElement).toBe(answer(box, 'cancel')));
    await user.click(answer(box, 'cancel'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent('scenes.apply')).toHaveLength(0);
  });
});

describe('a scene’s player steps in its editor', () => {
  it('shows the steps in order, waiting for approval, and sends them as moved with the draft', async () => {
    const user = userEvent.setup();
    const { ids, sent } = await open(() => BASE);
    const card = await waitForEl('[data-home-scenes="home"]');
    await user.click(await waitForEl('[data-home-scenes-edit]', card));
    await user.click(await waitForEl(`[data-home-scene-open="${ids.film}"]`, card));
    const editor = await waitForEl(`[data-home-scene-editor="${ids.film}"]`);
    const steps = await waitFor(() => {
      const found = editor.querySelectorAll('[data-home-scene-media="edit"] [data-home-scene-media-step]');
      if (found.length !== 3) throw new Error('no steps yet');
      return found;
    });
    const players = () =>
      [...editor.querySelectorAll<HTMLSelectElement>('[data-home-scene-media-player]')].map((s) => s.value);
    expect(players()).toEqual(['attic-projector', 'attic-screen', 'attic-projector']);
    expect(steps[0]?.textContent).toContain(fillWords(M.editor.pinned, { room: 'Study' }));
    // Saved steps without a grant wait for it; owners open the review from here.
    expect(editor.querySelector('[data-home-scene-media-waits]')).toBeTruthy();
    const review = await waitForEl('[data-home-scene-media-review]', editor);
    expect(review.getAttribute('aria-expanded')).toBe('false');
    await user.click(review);
    expect(review.getAttribute('aria-expanded')).toBe('true');
    await user.click(
      screen.getByRole('button', { name: fillWords(M.editor.moveUp, { n: '2' }) }) as HTMLButtonElement,
    );
    expect(players()).toEqual(['attic-screen', 'attic-projector', 'attic-projector']);
    expect(steps[0]?.isConnected).toBe(true);
    await waitFor(() => {
      const last = sent('scenes.draft').at(-1) as { media?: { player: string }[] } | undefined;
      expect(last?.media?.map((s) => s.player)).toEqual([
        'attic-screen',
        'attic-projector',
        'attic-projector',
      ]);
    });
    // Saved, it stays open on what the steps need next, with the keyboard on Close.
    await user.click(await waitForEl('[data-home-scene-save]:enabled'));
    const after = await waitForEl('[data-home-scene-saved]');
    expect(after.querySelector('[data-home-scene-media-waits]')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(after.querySelector('[data-home-scene-done]')));
  });
});
