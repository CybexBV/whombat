/**
 * Optional help in the web app, against fixture mode's made-up help (docs/design-handoff/home-assistance/): Routines'
 * own cards only where the app was handed help; the consent preview before anything is shared; the original decision
 * and its limits; a suggestion's Decline, Edit and Save turned off; a routine made by hand; turning a saved routine on
 * only in its own confirmation; and every way it stops: withdrawal, an ended access, a lost connection, an expired
 * review. Shared screens never read it. The journey's rules are tested in `@whombat/client` (assistanceJourney.test.ts);
 * here, that the page carries them. Words come from the shared catalogs.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeAssistanceWords, homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, type FakeAssistanceScenario } from '@whombat/client/home-box-app/fake';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type fixtureHomeBoxHub,
  HOME_ASSISTANCE_FIXTURE_KEY,
  HOME_HOUSEHOLD_FIXTURE_KEY,
} from '../../app/homeBoxAppFixtures';
import { LOCALE_OVERRIDE_KEY } from '../../app/theme/noFlash';
import { fixtureServices, renderApp } from '../../test/renderApp';

const w = homeAssistanceWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);
const ROUTINES = `${BASE}/routines`;
const HELP = `${ROUTINES}/help`;

type Hub = ReturnType<typeof fixtureHomeBoxHub>;

function open(
  story: FakeAssistanceScenario | null,
  path: string,
  as: 'owner' | 'admin' | 'member' = 'owner',
) {
  localStorage.setItem(HOME_HOUSEHOLD_FIXTURE_KEY, 'ready');
  if (story) localStorage.setItem(HOME_ASSISTANCE_FIXTURE_KEY, story);
  else localStorage.removeItem(HOME_ASSISTANCE_FIXTURE_KEY);
  const services = fixtureServices({ homeBoxes: as, homeAssistanceMs: 0 });
  const hub = services.homeBoxes as Hub;
  return { hub, help: hub.help, ...renderApp(path, services) };
}

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

const button = (name: string) =>
  document.querySelector(`[data-assistance-do="${name}"]`) as HTMLButtonElement;
const buttons = () =>
  [...document.querySelectorAll('[data-assistance-do]')].map((b) => b.getAttribute('data-assistance-do'));
const announced = () =>
  document.querySelector('[data-assistance-page] [data-household-said]')?.textContent ?? '';
const heading = () => screen.getByRole('heading', { level: 1 });

afterEach(() => {
  for (const key of [HOME_ASSISTANCE_FIXTURE_KEY, HOME_HOUSEHOLD_FIXTURE_KEY]) localStorage.removeItem(key);
  sessionStorage.removeItem(LOCALE_OVERRIDE_KEY);
});

describe('Routines', () => {
  it('without help handed to the app (a live box today) Routines has no help cards and the page says so', async () => {
    const routines = open(null, ROUTINES);
    expect(routines.help).toBeNull();
    await waitForEl('[data-household-place="routines"]');
    await waitForEl('[data-household-card="preference"]');
    expect(document.querySelector('[data-assistance-entry]')).toBeNull();
    routines.unmount();

    open(null, HELP);
    await waitForEl('[data-household-notice="unavailable"]');
    expect(heading().textContent).toBe(w.title);
    expect(document.querySelector('[data-assistance-simulation]')).toBeNull();
    expect(document.body.textContent).not.toContain('Reading lamp');
  });

  it('Your choices leads to Optional help and the saved routine; Do it yourself keeps the room’s controls', async () => {
    const owner = open('ready', ROUTINES);
    const help = await waitForEl('[data-household-card="choices"] [data-household-row="help"]');
    expect(help.getAttribute('href')).toBe(HELP);
    expect(help.textContent).toContain(w.entry.off);
    const manual = document.querySelector('[data-household-card="manual"]') as HTMLElement;
    expect(manual.querySelector('[data-household-row="rooms"]')?.getAttribute('href')).toBe(`${BASE}/rooms`);
    expect(manual.querySelector('[data-household-row="make"]')?.getAttribute('href')).toBe(`${HELP}/new`);
    // Reading the cards decides nothing.
    expect(owner.help?.writes).toEqual([]);
    owner.unmount();

    const saved = open('saved', ROUTINES);
    const routine = await waitForEl('[data-household-row="routine"]');
    expect(routine.getAttribute('href')).toBe(`${HELP}/routine`);
    expect(routine.textContent).toContain('21:00');
    expect(routine.textContent).toContain(w.entry.routineOff);
    expect(document.querySelector('[data-household-row="make"]')).toBeNull();
    saved.unmount();

    // A member gets the way in, never the owners’ routine or Make a routine.
    const member = open('saved', ROUTINES, 'member');
    await waitForEl('[data-household-row="help"]');
    expect(document.querySelector('[data-household-row="routine"]')).toBeNull();
    expect(document.querySelector('[data-household-row="make"]')).toBeNull();
    member.unmount();

    // After a restore the pause replaces the way in.
    open('restore', ROUTINES);
    await waitForEl('[data-household-card="choices"] [data-household-notice="restore"]');
    expect(document.querySelector('[data-household-row="help"]')).toBeNull();
    expect(document.querySelector('[data-household-row="make"]')).toBeNull();
  });

  it('opened while Home is out of reach, the cards say so and keep the room’s controls; back in reach, they read again', async () => {
    const user = userEvent.setup();
    const { hub, help } = open('proposal', ROUTINES);
    await waitForEl('[data-assistance-entry="entry"]');
    await act(async () => hub.app.setReachable(false));
    await user.click(
      document.querySelector('[data-household-card="manual"] [data-household-row="rooms"]') as HTMLElement,
    );
    await waitFor(() => expect(document.querySelector('[data-assistance-entry]')).toBeNull());
    await user.click(screen.getAllByRole('link', { name: 'Routines' })[0] as HTMLElement);
    const cards = await waitForEl('[data-assistance-entry="error"]');
    expect(cards.querySelector('[data-household-notice="offline"]')).toBeTruthy();
    expect(cards.querySelector('[data-household-row="rooms"]')).toBeTruthy();
    expect(cards.querySelector('[data-household-row="make"]')).toBeNull();

    // Back in reach: still Routines' cards, never the help page, and the private report is never read.
    await act(async () => hub.app.setReachable(true));
    await waitForEl('[data-assistance-entry="entry"] [data-household-row="help"]');
    expect(document.querySelector('[data-assistance]')).toBeNull();
    expect(help?.calls).not.toContain('report');
    expect(help?.writes).toEqual([]);
  });
});

describe('the consent preview', () => {
  it('shows what Home would use, marked as a simulation, before anything is shared; No thanks sends nothing', async () => {
    const user = userEvent.setup();
    const { help } = open('ready', HELP);
    await waitForEl('[data-assistance="permission"]');
    expect(document.querySelector('[data-assistance-simulation]')?.textContent).toBe(w.simulation);
    expect(document.querySelector('[data-assistance-back]')?.getAttribute('href')).toBe(ROUTINES);
    const use = document.querySelector('[data-household-card="use"]') as HTMLElement;
    for (const words of [w.permission.choices, w.permission.last, w.permission.days])
      expect(within(use).getByText(words)).toBeTruthy();
    expect(document.querySelector('[data-household-card="privacy"]')?.textContent).toContain(
      w.permission.justYou,
    );
    // The manual way stays beside it.
    expect(
      document.querySelector('[data-household-card="manual"] [data-household-row="rooms"]'),
    ).toBeTruthy();
    expect(buttons()).toEqual(expect.arrayContaining(['noThanks', 'allow']));
    expect(help?.writes).toEqual([]);

    await user.click(button('noThanks'));
    await waitForEl('[data-assistance-notice="noThanks"]');
    expect(document.activeElement).toBe(heading());
    expect(help?.writes).toEqual([]);
    expect(help?.granted).toBe(false);
  });

  it('Allow shares for 7 days; the report shows the original decision; Stop using my choices clears it', async () => {
    const user = userEvent.setup();
    const { help } = open('ready', HELP);
    await waitForEl('[data-assistance="permission"]');
    // A second press while the first is on its way sends nothing more.
    await user.dblClick(button('allow'));
    await waitForEl('[data-assistance="report"]');
    expect(help?.writes.map((x) => x.call)).toEqual(['allow']);
    const permission = document.querySelector('[data-household-card="permission"]') as HTMLElement;
    expect(permission.textContent).toContain('Living room · Reading lamp');
    expect(permission.textContent).toContain('Until');
    expect(document.querySelector('[data-household-card="decision"]')).toBeTruthy();

    await user.click(button('withdraw'));
    await waitForEl('[data-assistance-notice="ended"]');
    expect(help?.writes.map((x) => x.call)).toEqual(['allow', 'withdraw']);
    expect(help?.granted).toBe(false);
    expect(document.querySelector('[data-household-card="decision"]')).toBeNull();
    expect(document.querySelector('[data-household-card="permission"]')).toBeNull();
  });

  it('the original decision shows its trigger, hold and result, and a private reason stays hidden', async () => {
    const confirmed = open('confirmed', HELP);
    const facts = await waitForEl('[data-assistance-facts]');
    expect(facts.textContent).toContain(w.decision.triggers.time);
    expect(facts.textContent).toContain(w.decision.results.confirmedOn);
    expect(document.querySelector('[data-household-card="decision"]')?.textContent).toContain(
      w.decision.original,
    );
    // Another routine controls the light: no Make a routine beside it.
    expect(document.querySelector('[data-assistance-conflict="another_routine"]')).toBeTruthy();
    expect(document.querySelector('[data-household-row="make"]')).toBeNull();
    confirmed.unmount();

    open('private', HELP);
    await waitForEl('[data-assistance="report"]');
    const decision = document.querySelector('[data-household-card="decision"]') as HTMLElement;
    expect(decision.querySelector('[data-household-row="unknown"]')?.textContent).toContain(w.decision.none);
    expect(decision.querySelector('[data-assistance-facts]')).toBeNull();
  });
});

describe('a suggestion', () => {
  it('Decline cancels only the review: nothing is saved and permission stays on', async () => {
    const user = userEvent.setup();
    const { help } = open('proposal', HELP);
    await waitForEl('[data-assistance="proposal"]');
    expect(heading().textContent).toBe(w.proposal.title);
    expect(document.querySelector('[data-assistance-timing]')?.getAttribute('data-assistance-timing')).toBe(
      '21:00',
    );
    expect(document.querySelector('[data-household-card="why"]')?.textContent).toContain('2 different days');
    await user.click(button('decline'));
    await waitForEl('[data-assistance-notice="declined"]');
    expect(help?.writes.map((x) => x.call)).toEqual(['review']);
    expect(help?.writes[0]?.input).toMatchObject({ action: 'cancel' });
    expect(help?.routineList).toEqual([]);
    expect(help?.granted).toBe(true);
  });

  it('Edit, a time Home can’t use, then Review and Save turned off; turning it on is its own confirmed step', async () => {
    const user = userEvent.setup();
    const { help } = open('proposal', HELP);
    await waitForEl('[data-assistance="proposal"]');
    await user.click(button('edit'));
    await waitForEl('[data-assistance="form"]');
    expect(heading().textContent).toBe(w.manual.title);

    // An empty time is caught on the page: no preview is asked for.
    const time = screen.getByLabelText(w.manual.time) as HTMLInputElement;
    await user.clear(time);
    await user.click(button('submit'));
    await waitFor(() => expect(time.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByRole('alert').textContent).toBe(w.manual.badTime);
    expect(help?.calls.filter((c) => c === 'preview')).toEqual([]);

    await user.type(time, '21:30');
    await user.selectOptions(screen.getByLabelText(w.manual.repeat), 'weekdays');
    await user.click(button('submit'));
    await waitForEl('[data-assistance="manualReview"]');
    expect(document.querySelector('[data-assistance-timing]')?.getAttribute('data-assistance-timing')).toBe(
      '21:30',
    );
    expect(document.body.textContent).toContain(w.manual.draftOnly);

    await user.click(button('save'));
    await waitForEl('[data-assistance="saved"][data-assistance-routine="off"]');
    expect(heading().textContent).toBe(w.saved.off);
    expect(help?.routineList.map((r) => [r.plan.at, r.plan.days, r.enabled])).toEqual([
      ['21:30', 'weekdays', false],
    ]);

    // Cancel is focused first; Escape and Cancel send nothing and give focus back.
    await user.click(button('enable'));
    let ask = await waitForEl('[data-assistance-ask="enable"]');
    expect(document.activeElement).toBe(ask.querySelector('[data-assistance-cancel]'));
    expect(ask.textContent).toContain(w.ask.stays);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('[data-assistance-ask]')).toBeNull());
    expect(document.activeElement).toBe(button('enable'));
    await user.click(button('enable'));
    ask = await waitForEl('[data-assistance-ask="enable"]');
    await user.click(ask.querySelector('[data-assistance-cancel]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-assistance-ask]')).toBeNull());
    expect(help?.writes.filter((x) => x.call === 'setRoutine')).toEqual([]);

    await user.click(button('enable'));
    ask = await waitForEl('[data-assistance-ask="enable"]');
    await user.click(ask.querySelector('[data-assistance-confirm]') as HTMLElement);
    await waitForEl('[data-assistance="saved"][data-assistance-routine="on"]');
    expect(heading().textContent).toBe(w.saved.on);
    expect(help?.writes.filter((x) => x.call === 'setRoutine').map((x) => x.input)).toEqual([
      expect.objectContaining({ on: true }),
    ]);
  });

  it('a review that ran out: the decision gives way to Check again, which takes the focus and is said', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      open('proposal', HELP);
      await waitForEl('[data-assistance="proposal"]');
      button('save').focus();
      await act(async () => vi.advanceTimersByTime(30_000));
      await waitForEl('[data-assistance-decision="expired"]');
      expect(document.activeElement).toBe(button('check'));
      expect(announced()).toBe(w.proposal.expired);
      expect(button('save')).toBeNull();
      expect(buttons()).toEqual(expect.arrayContaining(['decline', 'check']));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a review Home no longer takes asks for a fresh look, and nothing is saved', async () => {
    const user = userEvent.setup();
    const { help } = open('timeout', HELP);
    await waitForEl('[data-assistance="proposal"]');
    await user.click(button('save'));
    await waitForEl('[data-assistance-decision="changed"]');
    expect(document.activeElement).toBe(button('check'));
    expect(announced()).toBe(w.proposal.changed);
    expect(help?.routineList).toEqual([]);
    await user.click(button('check'));
    await waitForEl('[data-assistance-decision="open"]');
    expect(button('save')).toBeTruthy();
  });

  it('access ending at Save takes the whole page away', async () => {
    const user = userEvent.setup();
    const { help } = open('refused', HELP);
    await waitForEl('[data-assistance="proposal"]');
    await user.click(button('save'));
    await waitForEl('[data-household-notice="locked"]');
    expect(heading().textContent).toBe('Whombat Home');
    expect(document.querySelector('[data-assistance-simulation]')).toBeNull();
    expect(document.querySelector('[data-assistance-back]')).toBeNull();
    expect(document.body.textContent).not.toContain('Reading lamp');
    expect(help?.routineList).toEqual([]);
  });
});

describe('a saved routine', () => {
  it('can’t be turned on while the owner paused control or another routine is in charge', async () => {
    for (const story of ['paused', 'competing'] as const) {
      const { help, unmount } = open(story, `${HELP}/routine`);
      await waitForEl(`[data-assistance="saved"]`);
      expect(button('enable')).toBeNull();
      expect(document.querySelector('[data-household-notice^="blocked-"]')).toBeTruthy();
      expect(help?.writes).toEqual([]);
      unmount();
    }
  });
});

describe('the connection', () => {
  it('a failed read says so and Try again reads once more', async () => {
    const user = userEvent.setup();
    const { help } = open('error', HELP);
    const notice = await waitForEl('[data-household-notice="error"]');
    await user.click(within(notice).getByRole('button', { name: w.act.retry }));
    await waitForEl('[data-assistance="permission"]');
    expect(help?.calls.filter((c) => c === 'status')).toHaveLength(2);
    expect(help?.writes).toEqual([]);
  });

  it('while Home is out of reach nothing can be sent; back in reach, it reads again first', async () => {
    const { hub, help } = open('ready', HELP);
    await waitForEl('[data-assistance="permission"]');
    const reads = help?.calls.filter((c) => c === 'status').length ?? 0;
    await act(async () => hub.app.setReachable(false));
    await waitForEl('[data-household-notice="offline"]');
    expect(button('allow')?.disabled).toBe(true);
    await act(async () => hub.app.setReachable(true));
    await waitFor(() => expect(help?.calls.filter((c) => c === 'status').length).toBe(reads + 1));
    await waitFor(() => expect(button('allow')?.disabled).toBe(false));
    expect(help?.writes).toEqual([]);
  });
});

describe('anyone else', () => {
  it('a member reads the explanation and gets no suggestion, Edit or Save', async () => {
    const { help } = open('proposal', HELP, 'member');
    await waitForEl('[data-assistance="report"]');
    expect(document.body.textContent).toContain(w.report.member);
    for (const name of ['save', 'edit', 'decline']) expect(button(name)).toBeNull();
    expect(document.querySelector('[data-household-row="make"]')).toBeNull();
    expect(help?.calls).not.toContain('preview');
  });

  it('the wall never reads anyone’s help', async () => {
    const { help } = open('proposal', `${BASE}/wall`);
    await waitForEl('[data-household-wall="ready"]');
    expect(help?.calls).toEqual([]);
    expect(document.body.textContent).not.toContain(w.title);
  });

  it('speaks Dutch', async () => {
    sessionStorage.setItem(LOCALE_OVERRIDE_KEY, 'nl-NL');
    const nl = homeAssistanceWords('nl');
    open('ready', HELP);
    await waitForEl('[data-assistance="permission"]');
    expect(heading().textContent).toBe(nl.title);
    expect(button('allow').textContent).toBe(nl.act.allow);
    expect(document.querySelector('[data-assistance-simulation]')?.textContent).toBe(nl.simulation);
  });
});
