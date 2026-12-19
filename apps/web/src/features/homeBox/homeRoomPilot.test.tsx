/**
 * The room-first page on the web against fixture mode's made-up living room, as Teo (a member, no installer access)
 * sees it: the light that stayed on after Good night first, with why and until when; reversing it through a review;
 * Good night's preview and each light's own result; the owner's pause, an offline lamp and a failed read; and every
 * other room keeping its existing page. Words come from the shared catalog, so rewording doesn't mean editing these.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import { homeBoxPath, homeRoomWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, type FakeRoomScenario } from '@whombat/client/home-box-app/fake';
import { afterEach, describe, expect, it } from 'vitest';
import { type fixtureHomeBoxHub, HOME_ROOM_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

const w = homeRoomWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);
const ROOM = `${BASE}/rooms/living-room`;
const LAMP = 'ht_g4nxa73wsyfkcazv';
const DESK = 'ht_byvgpzzvybdeapzf';

type Hub = ReturnType<typeof fixtureHomeBoxHub>;

function open(story: FakeRoomScenario | null, path = ROOM, as: 'owner' | 'member' = 'member') {
  if (story) localStorage.setItem(HOME_ROOM_FIXTURE_KEY, story);
  else localStorage.removeItem(HOME_ROOM_FIXTURE_KEY);
  const services = fixtureServices({ homeBoxes: as });
  const hub = services.homeBoxes as Hub;
  // Every call the page makes, to see what it sent and that it never needed an installer's call.
  const calls: string[] = [];
  const refused: string[] = [];
  // Calls Home refuses to this person from now on, as when an owner takes their access away.
  const denied = new Set<string>();
  // Calls Home answers at once, but whose answer reaches the page only when the test lets it.
  const gates = new Map<string, { gate: Promise<void>; asked: () => void }>();
  const session = hub.app.session;
  const call = session.call.bind(session);
  session.call = ((name: string, input: unknown) => {
    calls.push(name);
    const answer: Promise<unknown> = denied.has(name)
      ? Promise.reject(new HomeBoxV2Error({ code: 'not_allowed', need: 'member' }))
      : call(name as never, input as never).catch((e: unknown) => {
          const code = (e as { error?: { code?: string } }).error?.code;
          if (code === 'not_allowed' || code === 'only_owner') refused.push(name);
          throw e;
        });
    const held = gates.get(name);
    if (!held) return answer;
    gates.delete(name);
    held.asked();
    const settled = answer.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    return held.gate
      .then(() => settled)
      .then((out) => ('error' in out ? Promise.reject(out.error) : out.value));
  }) as typeof session.call;
  const hold = (name: string) => {
    let release = () => {};
    let reached = () => {};
    const asked = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    gates.set(name, { gate, asked: reached });
    return { asked, release: () => act(async () => release()) };
  };
  // The same person reconnects in a new sealed session, as after the network drops for a moment.
  const connection = hub.app.connection;
  const first = connection.session.bind(connection);
  let replaced: typeof session | null = null;
  connection.session = () => (first() ? (replaced ?? first()) : null);
  const reconnect = () =>
    act(async () => {
      replaced = { ...session };
      hub.app.setReachable(false);
      hub.app.setReachable(true);
    });
  const app = renderApp(path, services);
  const sent = () => calls.filter((c) => c === 'targets.choose' || c === 'lights.off');
  return { ...app, hub, calls, refused, sent, denied, hold, reconnect };
}

const title = () => screen.findByRole('heading', { level: 1, name: 'Living room' });
const hero = async () => (await waitFor(() => document.querySelector('[data-hero]') as HTMLElement)) ?? null;
const row = (target: string) => document.querySelector(`[data-target="${target}"]`) as HTMLElement;
const announced = () => document.querySelector('[role="status"][aria-atomic="true"]')?.textContent ?? '';

afterEach(() => localStorage.removeItem(HOME_ROOM_FIXTURE_KEY));

describe('the room-first page', () => {
  it('finds the light that stayed on, explains it and reverses the choice without installer access', async () => {
    const user = userEvent.setup();
    const { sent, refused } = open('wall');
    await title();
    const right = await waitFor(() => {
      const found = document.querySelector('[data-hero]') as HTMLElement | null;
      if (!found?.textContent?.includes('Reading lamp')) throw new Error('no Right now yet');
      return found;
    });
    // State, why and end come before anything else, with the actions that reverse it.
    expect(within(right).getByRole('heading', { level: 2 }).textContent).toContain(w.value.on);
    expect(right.textContent).toContain(w.why.wallBackOn.split('{time}')[0]);
    expect(right.textContent).toContain(w.end.resume.split('{time}')[0]);
    for (const name of [w.act.turnOff, w.act.resume, w.act.extend])
      expect(within(right).getByRole('button', { name: `${name} · Reading lamp` })).toBeTruthy();

    // Its switch is named and described, and opens the review; Escape gives focus back to it.
    const sw = screen.getByRole('switch', { name: 'Reading lamp' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(document.getElementById(sw.getAttribute('aria-describedby') ?? '')?.textContent).toBeTruthy();
    await user.click(sw);
    const review = await screen.findByRole('dialog');
    expect(review.getAttribute('aria-describedby')).toBeTruthy();
    expect(within(review).getByRole('heading', { level: 2 }).textContent).toContain(w.act.turnOff);
    expect(review.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(sw));
    expect(sent()).toEqual([]);

    // Turn off, confirm: the lamp waits for its reading, and the page's title takes focus.
    await user.click(within(right).getByRole('button', { name: `${w.act.turnOff} · Reading lamp` }));
    const dialog = await screen.findByRole('dialog');
    const buttons = within(dialog).getAllByRole('button');
    await user.click(buttons.at(-1) as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toEqual(['targets.choose']);
    await waitFor(() => expect(row(LAMP).textContent).toContain(w.detail.waiting));
    expect(document.activeElement?.tagName).toBe('H1');
    expect(announced()).toContain('Reading lamp');

    // Check again only reads; the lamp then reports off.
    await user.click(within(await hero()).getByRole('button', { name: w.act.check }));
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Reading lamp' }).getAttribute('aria-checked')).toBe('false'),
    );
    expect(sent()).toEqual(['targets.choose']);
    // Teo is a member: the Home box refused none of the page's calls.
    expect(refused).toEqual([]);
  });

  it('previews Good night without sending, then shows each light’s own result and a late reply', async () => {
    const user = userEvent.setup();
    const { sent } = open('ready');
    await title();
    const night = await screen.findByRole('button', { name: w.night.title });
    await user.click(night);
    const preview = await screen.findByRole('dialog');
    expect(within(preview).getByRole('heading', { level: 2 }).textContent).toBe(w.night.title);
    expect(sent()).toEqual([]);
    await user.click(within(preview).getByRole('button', { name: w.night.start }));
    // The same sheet now shows the press's results: the ceiling light still waits.
    await waitFor(() =>
      expect(within(screen.getByRole('dialog')).getByRole('button', { name: w.act.check })).toBeTruthy(),
    );
    expect(sent()).toEqual(['lights.off']);
    const results = screen.getByRole('dialog');
    expect(within(results).getAllByText(w.night.outcome.pending).length).toBe(1);
    await user.click(within(results).getByRole('button', { name: w.act.check }));
    await waitFor(() =>
      expect(within(screen.getByRole('dialog')).queryByRole('button', { name: w.act.check })).toBeNull(),
    );
    expect(sent()).toEqual(['lights.off']);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: w.act.done }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Once pressed, the button names its results.
    expect(screen.getByRole('button', { name: w.night.results })).toBeTruthy();
  });

  it('moves between Room and Activity by keyboard and keeps it in the address', async () => {
    const user = userEvent.setup();
    const { location } = open('wall');
    await title();
    const nav = await screen.findByRole('navigation', { name: 'Living room' });
    const room = within(nav).getByRole('button', { name: w.nav.room });
    expect(room.getAttribute('aria-current')).toBe('page');
    within(nav).getByRole('button', { name: w.nav.activity }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(location()).toContain('show=activity'));
    await screen.findByRole('heading', { level: 2, name: w.today });
    expect(within(nav).getByRole('button', { name: w.nav.activity }).getAttribute('aria-current')).toBe(
      'page',
    );
    await user.click(screen.getByRole('button', { name: w.viewResults }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('respects the owner’s pause: a notice, no switches and no Good night', async () => {
    open('paused');
    await title();
    await screen.findByText(w.notice.paused);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: `${w.act.turnOff} · Reading lamp` })).toBeNull();
  });

  it('shows an offline lamp as unknown and offers only Check again', async () => {
    open('offline');
    await title();
    await waitFor(() => expect(row(LAMP)?.textContent).toContain(w.detail.offline));
    expect(row(LAMP).textContent).toContain(w.value.unknown);
    expect(within(row(LAMP)).queryByRole('switch')).toBeNull();
    const right = await hero();
    expect(
      within(right)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([w.act.check]);
  });

  it('turns a quiet lamp on or off as its own reviewed choice, with no switch that guesses what it reads', async () => {
    const user = userEvent.setup();
    const { sent, calls } = open('quiet');
    await title();
    const right = await waitFor(() => {
      const found = document.querySelector('[data-hero]') as HTMLElement | null;
      if (!found?.textContent?.includes('Reading lamp')) throw new Error('no Right now yet');
      return found;
    });
    // It reads Unknown, with its last reading said apart; the list has no switch for it.
    expect(within(right).getByRole('heading', { level: 2 }).textContent).toContain(w.value.unknown);
    expect(row(LAMP).textContent).toContain(w.value.unknown);
    expect(row(LAMP).textContent).toContain(w.lower.on);
    expect(within(row(LAMP)).queryByRole('switch')).toBeNull();
    expect(within(row(DESK)).queryByRole('switch')).toBeNull();
    for (const name of [w.act.turnOn, w.act.turnOff, w.act.resume, w.act.extend])
      expect(within(right).getByRole('button', { name: `${name} · Reading lamp` })).toBeTruthy();
    // Check again only reads.
    await user.click(within(right).getByRole('button', { name: w.act.check }));
    await waitFor(() => expect(within(right).getByRole('button', { name: w.act.check })).toBeTruthy());
    expect(sent()).toEqual([]);

    // Turn off: Home's review of replacing the other resident's choice first; only Confirm sends it.
    await user.click(within(right).getByRole('button', { name: `${w.act.turnOff} · Reading lamp` }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toContain(w.act.turnOff);
    expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toContain('Reading lamp');
    expect(calls.filter((c) => c === 'targets.review')).toHaveLength(1);
    expect(sent()).toEqual([]);
    await user.click(within(dialog).getAllByRole('button').at(-1) as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toEqual(['targets.choose']);
    // While Home waits for the lamp, neither choice is offered again.
    await waitFor(() => expect(row(LAMP).textContent).toContain(w.detail.waiting));
    const after = await hero();
    expect(within(after).queryByRole('button', { name: `${w.act.turnOn} · Reading lamp` })).toBeNull();
    expect(within(after).queryByRole('button', { name: `${w.act.turnOff} · Reading lamp` })).toBeNull();
    expect(sent()).toEqual(['targets.choose']);
  });

  it('shows the review of a lamp whose every change needs a yes, even with nobody else’s choice, and Cancel sends nothing', async () => {
    const user = userEvent.setup();
    const { sent } = open('quiet');
    await title();
    await waitFor(() => expect(row(DESK)).toBeTruthy());
    await user.click(within(row(DESK)).getByRole('button', { name: 'Desk lamp' }));
    const right = await waitFor(() => {
      const found = document.querySelector('[data-hero]') as HTMLElement | null;
      if (!found?.textContent?.includes('Desk lamp')) throw new Error('not in Right now yet');
      return found;
    });
    expect(right.textContent).toContain(w.why.noReading);
    expect(within(right).queryByRole('button', { name: `${w.act.resume} · Desk lamp` })).toBeNull();
    await user.click(within(right).getByRole('button', { name: `${w.act.turnOn} · Desk lamp` }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toContain(w.act.turnOn);
    await user.click(within(dialog).getByRole('button', { name: w.act.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toEqual([]);
    // Confirmed, it is sent once; the lamp never reports back, so it stays Unknown and can be chosen again.
    await user.click(within(await hero()).getByRole('button', { name: `${w.act.turnOn} · Desk lamp` }));
    const again = await screen.findByRole('dialog');
    await user.click(within(again).getAllByRole('button').at(-1) as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toEqual(['targets.choose']);
    await waitFor(() =>
      expect(
        within(document.querySelector('[data-hero]') as HTMLElement).getByRole('button', {
          name: `${w.act.turnOff} · Desk lamp`,
        }),
      ).toBeTruthy(),
    );
    expect(row(DESK).textContent).toContain(w.value.unknown);
  });

  it('says it can’t reach Home, and Try again reads the room', async () => {
    const user = userEvent.setup();
    open('error');
    await title();
    const retry = await screen.findByRole('button', { name: w.act.retry });
    expect(screen.getByText(w.state.errorLine)).toBeTruthy();
    await user.click(retry);
    await waitFor(() => expect(screen.getAllByRole('switch').length).toBe(3));
  });

  it('takes the room-first page away at once when Home says the person’s access changed and refuses the room', async () => {
    const { hub, denied, sent } = open('wall');
    await title();
    await waitFor(() => expect(document.querySelector('[data-hero]')?.textContent).toContain('Reading lamp'));
    denied.add('targets');
    denied.add('lights.results');
    await act(async () => {
      hub.app.emit({ kind: 'changed', what: ['you'] });
    });
    await waitFor(() => expect(document.querySelector('[data-room-page]')).toBeNull());
    expect(document.querySelector('[data-hero]')).toBeNull();
    expect(document.body.textContent).not.toContain(w.why.wallBackOn.split('{time}')[0]);
    expect(screen.queryByRole('navigation', { name: 'Living room' })).toBeNull();
    expect(sent()).toEqual([]);
  });

  it('keeps the existing page for rooms outside the pilot and boxes without it', async () => {
    const pilot = open('wall', `${BASE}/rooms/kitchen`);
    await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(pilot.calls).toContain('targets'));
    await act(async () => {});
    expect(screen.queryByRole('navigation', { name: 'Kitchen' })).toBeNull();
    expect(document.querySelector('[data-hero]')).toBeNull();
    pilot.unmount();

    const plain = open(null);
    await title();
    await waitFor(() => expect(plain.calls).toContain('targets'));
    await act(async () => {});
    expect(screen.queryByRole('navigation', { name: 'Living room' })).toBeNull();
    expect(document.querySelector('[data-hero]')).toBeNull();
  });

  it('drops the last session’s notice once the same person reconnects, and keeps the room', async () => {
    const user = userEvent.setup();
    const { denied, reconnect, sent } = open('wall');
    await title();
    denied.add('targets.review');
    const right = await waitFor(() => {
      const found = document.querySelector('[data-hero]') as HTMLElement | null;
      if (!found?.textContent?.includes('Reading lamp')) throw new Error('no Right now yet');
      return found;
    });
    await user.click(within(right).getByRole('button', { name: `${w.act.turnOff} · Reading lamp` }));
    await waitFor(() => expect(screen.getAllByText(w.notice.notAllowed).length).toBeGreaterThan(0));
    await reconnect();
    await waitFor(() => expect(screen.queryAllByText(w.notice.notAllowed)).toEqual([]));
    expect(screen.getByRole('switch', { name: 'Reading lamp' })).toBeTruthy();
    expect(sent()).toEqual([]);
  });

  it('shows nothing in the next session of a review the last one asked', async () => {
    const user = userEvent.setup();
    const { hold, reconnect, sent } = open('wall');
    await title();
    const turnOff = () =>
      within(document.querySelector('[data-hero]') as HTMLElement).getByRole('button', {
        name: `${w.act.turnOff} · Reading lamp`,
      });
    await waitFor(turnOff);
    const answer = hold('targets.review');
    await user.click(turnOff());
    await answer.asked;
    await reconnect();
    await answer.release();
    await waitFor(() => expect(turnOff().hasAttribute('disabled')).toBe(false));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryAllByText(w.notice.changed)).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it('closes a Good night preview as soon as the session changes, with no press', async () => {
    const { reconnect, sent } = open('ready');
    await title();
    await userEvent.setup().click(await screen.findByRole('button', { name: w.night.title }));
    await screen.findByRole('dialog');
    await reconnect();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toEqual([]);
  });

  it('shows no Good night in the next session for a press the last one sent, and never presses again', async () => {
    const user = userEvent.setup();
    const { hold, reconnect, sent } = open('ready');
    await title();
    await user.click(await screen.findByRole('button', { name: w.night.title }));
    const preview = await screen.findByRole('dialog');
    const answer = hold('lights.off');
    await user.click(within(preview).getByRole('button', { name: w.night.start }));
    await answer.asked;
    await reconnect();
    await answer.release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryAllByText(w.notice.lostNight)).toEqual([]);
    // Not this session's press: Good night offers its preview again.
    expect(screen.getByRole('button', { name: w.night.title })).toBeTruthy();
    expect(sent()).toEqual(['lights.off']);
  });

  it('keeps a long light name readable', async () => {
    open('long');
    await title();
    const sw = await screen.findByRole('switch', { name: /tall bookcase/ });
    fireEvent.focus(sw);
    expect(sw.getAttribute('aria-label')).toContain('Reading lamp by the tall bookcase');
  });
});
