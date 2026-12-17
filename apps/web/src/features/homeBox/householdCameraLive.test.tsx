// @vitest-environment jsdom
/**
 * Live view on the web (Home API 2.40), over the made-up Home box's live view for Hearth Court, an invented home whose
 * pictures are invented drawings: Live view only where the person's row lists it, at home, from 2.40; checked frames
 * drawn on a canvas from memory, never an address of any kind; Stop, Close and a hidden tab each stop the view, tell
 * Home and wipe the frame, and only Watch again opens a new one; a spoiled frame never shows; and every other place says
 * why live view doesn't open, the owner's form included.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type CameraRow, fillWords, type HomeAppApi, homeCamerasWords } from '@whombat/client/home-box-app';
import { createDemoCameraLive } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HouseholdCameraAccess } from './HouseholdCameraAccess';
import { type HomeCamerasPlace, HouseholdCameras } from './HouseholdCameras';

const W = homeCamerasWords('en');
const O: HomeViewOptions = { locale: 'en' };
type Input = Record<string, unknown>;

const GATE: CameraRow = {
  source: 'yard',
  camera: 'gate-bell',
  name: 'Gate bell',
  live: true,
  connected: true,
  active: ['doorbell'],
  last: null,
  media: ['stream'],
  snapshot: [],
  stream: ['medium'],
  liveView: ['low', 'medium'],
};
const { liveView: _none, ...NO_FRAMES } = GATE;
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

function homeBox(rows: readonly CameraRow[] = [GATE]) {
  let t = Date.UTC(2032, 3, 7, 18);
  const live = createDemoCameraLive({
    now: () => t,
    wait: async (ms) => {
      t += ms;
      await pause(5);
    },
    source: {
      grant: () => ({ opens: true, until: t + 86_400_000 }),
      camera: () => ({ live: true, connected: true, liveView: ['low', 'medium'] }),
    },
  });
  const session = {};
  const sent: { call: string; input: Input }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      if (call === 'cameras') return { cameras: rows, next: null };
      if (call === 'people') return { you: 'hp_wilhearthcourtaa', people: [] };
      if (call === 'cameras.access') return { status: 'grants', revision: 1, grants: [], next: null };
      if (call === 'cameras.live') return live.answer(input as never, session, 'hp_wil', 'home_network');
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  const of = (action: string) =>
    sent.filter((s) => s.call === 'cameras.live' && s.input.action === action).map((s) => s.input);
  return { app, live, sent, of };
}

function placeOf(app: HomeAppApi, { minor = 40, route = 'home_network', role = 'member' } = {}) {
  return {
    app,
    box: 'hb_hearth',
    version: { major: 2, minor },
    role,
    route,
    connected: true,
    session: `hp_wil|${role}|${route}`,
  } as HomeCamerasPlace;
}

function show(page: ReactNode) {
  return render(<QueryClientProvider client={makeHomeBoxQueryClient()}>{page}</QueryClientProvider>);
}

const drawn = { frames: 0, made: 0 };
beforeEach(() => {
  drawn.frames = 0;
  drawn.made = 0;
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async (blob: Blob) => {
      expect(blob.type).toBe('image/jpeg');
      return { width: 192, height: 144, close: () => undefined };
    }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        drawImage: () => {
          drawn.frames += 1;
        },
        clearRect: () => undefined,
      }) as never,
  );
  Object.assign(URL, {
    createObjectURL: () => {
      drawn.made += 1;
      return 'blob:hearth/1';
    },
    revokeObjectURL: () => undefined,
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

const watchButton = () =>
  screen.findByRole('button', { name: fillWords(W.live.watchOf, { name: 'Gate bell' }) });

async function drawing(dialog: HTMLElement) {
  const canvas = await within(dialog).findByRole('img', {
    name: fillWords(W.live.alt, { name: 'Gate bell' }),
  });
  await waitFor(() => expect(canvas.getAttribute('data-camera-frame')).toMatch(/^\d+$/));
  return canvas;
}

describe('live view on the web', () => {
  it('draws checked frames from memory, says it is live, and Stop and Close tell Home and wipe it', async () => {
    const home = homeBox();
    show(<HouseholdCameras place={placeOf(home.app)} o={O} />);
    const watch = await watchButton();
    watch.focus();
    fireEvent.click(watch);
    const dialog = await screen.findByRole('dialog');
    // What scrolls comes first and the sheet's buttons last, right after it, so Stop can stay pinned in sight.
    const body = dialog.querySelector('[data-camera-live-body]');
    expect(body?.parentElement).toBe(dialog);
    expect(body?.nextElementSibling).toBe(dialog.lastElementChild);
    within(dialog.lastElementChild as HTMLElement).getByRole('button', { name: W.live.stop });
    const canvas = await drawing(dialog);
    expect(canvas.tagName).toBe('CANVAS');
    await waitFor(() => expect(Number(canvas.getAttribute('data-camera-frame'))).toBeGreaterThan(2));
    expect(home.of('open')).toEqual([
      { action: 'open', source: 'yard', camera: 'gate-bell', quality: 'low', seconds: 300 },
    ]);
    expect(within(dialog).getByRole('status').textContent).toMatch(/^Live until \d\d:\d\d$/);
    expect(within(dialog).getByRole('radio', { name: W.live.low })).toHaveProperty('checked', true);
    // No address of any kind, and nothing names the view.
    expect(drawn.made).toBe(0);
    expect(dialog.querySelectorAll('img, a, video')).toHaveLength(0);
    expect(document.body.innerHTML).not.toMatch(/blob:|data:image|lv_|rtsps/);

    fireEvent.click(within(dialog).getByRole('button', { name: W.live.stop }));
    expect(home.of('close')).toHaveLength(1);
    expect(within(dialog).queryByRole('img')).toBeNull();
    const stopped = await within(dialog).findByText(W.live.stopped.closed);
    expect(stopped.closest('[role="status"][data-notice-tone="plain"]')).not.toBeNull();
    // Medium opens a new view, at the person's word.
    fireEvent.click(within(dialog).getByRole('radio', { name: W.live.medium }));
    expect(home.of('open')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: W.live.again }));
    await drawing(dialog);
    expect(home.of('open').at(-1)).toMatchObject({ quality: 'medium' });
    fireEvent.click(within(dialog).getByRole('button', { name: W.live.close }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(home.of('close')).toHaveLength(2);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: watch.getAttribute('aria-label') ?? '' }),
      ),
    );
  });

  it('stops when the tab is hidden and says so; only Watch again opens a new view', async () => {
    const home = homeBox();
    show(<HouseholdCameras place={placeOf(home.app)} o={O} />);
    fireEvent.click(await watchButton());
    const dialog = await screen.findByRole('dialog');
    await drawing(dialog);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await within(dialog).findByText(W.live.stopped.hidden);
    expect(within(dialog).queryByRole('img')).toBeNull();
    expect(home.of('close')).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: W.live.again })).toHaveProperty('disabled', true);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(() => pause(40));
    expect(home.of('open')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: W.live.again }));
    await drawing(dialog);
    expect(home.of('open')).toHaveLength(2);
  });

  it('never draws a frame whose digest is another’s, and says why', async () => {
    const home = homeBox();
    home.live.fault('spoil');
    show(<HouseholdCameras place={placeOf(home.app)} o={O} />);
    fireEvent.click(await watchButton());
    const dialog = await screen.findByRole('dialog');
    const said = await within(dialog).findByText(W.live.stopped.spoiled);
    // Said where the sheet's warning tone reaches it.
    expect(
      said.closest(
        '[data-camera-live-body] [data-household-notice="camera-live-stopped"][role="alert"][data-notice-tone="warn"]',
      ),
    ).not.toBeNull();
    expect(within(dialog).queryByRole('img')).toBeNull();
    expect(drawn.frames).toBe(0);
  });

  it('offers no Live view below 2.40, away from home or for a camera without frames, and says why', async () => {
    const cases = [
      { rows: [GATE], place: { minor: 39 }, says: W.stream.unavailable },
      { rows: [GATE], place: { minor: 39, route: 'whombat' }, says: W.stream.older },
      { rows: [GATE], place: { route: 'whombat' }, says: W.stream.away },
      { rows: [NO_FRAMES], place: {}, says: W.stream.noFrames },
    ];
    for (const c of cases) {
      const home = homeBox(c.rows);
      show(<HouseholdCameras place={placeOf(home.app, c.place)} o={O} />);
      await screen.findByText(c.says);
      expect(
        screen.queryByRole('button', { name: fillWords(W.live.watchOf, { name: 'Gate bell' }) }),
      ).toBeNull();
      expect(home.of('open')).toEqual([]);
      cleanup();
    }
  });

  it('tells the owner what a grant of live view gives, as the Home box speaks', async () => {
    for (const [minor, line] of [
      [40, W.access.streamLine.live],
      [39, W.access.streamLine.older],
    ] as const) {
      const home = homeBox();
      show(<HouseholdCameraAccess place={placeOf(home.app, { minor, role: 'owner' })} o={O} />);
      const give = await screen.findByRole('button', { name: W.access.give });
      await screen.findByText(W.access.none);
      await waitFor(() => expect(give).toHaveProperty('disabled', false));
      fireEvent.click(give);
      const dialog = await screen.findByRole('dialog');
      expect(dialog.textContent).toContain(line);
      cleanup();
    }
  });
});
