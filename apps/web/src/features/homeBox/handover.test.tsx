/**
 * The owner's handover rehearsal in the web app, against fixture mode's made-up home: only the owner finds it and
 * reads its report; an interrupted transfer is checked, reviewed in a single-use ask and handed back as a request
 * that only Check result confirms; an outside change keeps it paused; access ending drops everything; an older Home
 * box has no such page. Residents get the room's plain line and nothing of the setup. The journey's rules are tested
 * in `@whombat/client` (handover.test.ts); here, that the page carries them. Words come from the shared catalogs.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxPath, homeHandoverWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, type FakeHandoverScenario } from '@whombat/client/home-box-app/fake';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type fixtureHomeBoxHub,
  HOME_HANDOVER_FIXTURE_KEY,
  HOME_HEALTH_FIXTURE_KEY,
  HOME_HOUSEHOLD_FIXTURE_KEY,
} from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

const w = homeHandoverWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);
const PAGE = `${BASE}/settings/handover`;
// The setup behind the routines: the owner's alone, never on a resident's screen.
const PRIVATE = ['Home Assistant', 'Motion', 'Evening', 'Sun controller', 'Garage timer', 'Comfort'];

type Hub = ReturnType<typeof fixtureHomeBoxHub>;

function open(story: FakeHandoverScenario | null, path: string, as: 'owner' | 'admin' | 'member' = 'owner') {
  localStorage.setItem(HOME_HOUSEHOLD_FIXTURE_KEY, 'ready');
  if (story) localStorage.setItem(HOME_HANDOVER_FIXTURE_KEY, story);
  else localStorage.removeItem(HOME_HANDOVER_FIXTURE_KEY);
  const services = fixtureServices({ homeBoxes: as, homeHandoverMs: 0 });
  const hub = services.homeBoxes as Hub;
  return { hub, ...renderApp(path, services) };
}

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

const status = () => document.querySelector('[data-handover-status]')?.getAttribute('data-handover-status');
const actions = () =>
  [...document.querySelectorAll('[data-handover-action]')].map((b) => b.getAttribute('data-handover-action'));
const action = (name: string) =>
  document.querySelector(`[data-handover-action="${name}"]`) as HTMLButtonElement;
const announced = () => document.querySelector('[data-handover] [data-household-said]')?.textContent ?? '';

afterEach(() => {
  for (const key of [HOME_HANDOVER_FIXTURE_KEY, HOME_HOUSEHOLD_FIXTURE_KEY, HOME_HEALTH_FIXTURE_KEY])
    localStorage.removeItem(key);
});

describe('Settings → Owner tools', () => {
  it('only the owner of a Home with a rehearsal finds Control handover', async () => {
    const owner = open('interrupted', `${BASE}/settings?section=rooms`);
    const row = await waitForEl('[data-household-card="owner-tools"] [data-household-row="handover"]');
    expect(row.getAttribute('href')).toBe(PAGE);
    owner.unmount();

    for (const as of ['admin', 'member'] as const) {
      const other = open('interrupted', `${BASE}/settings?section=rooms`, as);
      await waitForEl('div[data-household-settings]');
      expect(document.querySelector('[data-household-card="owner-tools"]')).toBeNull();
      other.unmount();
    }

    // No rehearsal handed to the app (a live box today): no entry at all.
    open(null, `${BASE}/settings?section=rooms`);
    await waitForEl('div[data-household-settings]');
    expect(document.querySelector('[data-household-card="owner-tools"]')).toBeNull();
  });
});

describe('the owner’s journey', () => {
  it('a proposal shows the equipment, the week’s differences and only Pause, marked as a simulation', async () => {
    const { hub } = open('ready', PAGE);
    await waitForEl('[data-handover-status]');
    expect(document.querySelector('[data-handover-simulation]')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: w.title })).toBeTruthy();
    const groups = document.querySelectorAll('[data-handover-group]');
    expect([...groups].map((g) => g.getAttribute('data-handover-group'))).toEqual([
      'lights',
      'blinds',
      'energy-climate',
    ]);
    expect(groups[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(actions()).toEqual(['pause']);
    // The lamp's route and the chain behind it.
    const equipment = document.querySelector('[data-household-card="handover-equipment"]') as HTMLElement;
    expect(within(equipment).getByText('Reading lamp')).toBeTruthy();
    expect(equipment.textContent).toContain('Motion');
    // One difference, twice in the week, as Home expected.
    expect(document.querySelectorAll('[data-handover-difference]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-handover-difference] time')).toHaveLength(2);
    expect(document.querySelector('[data-handover-verdict]')?.getAttribute('data-handover-verdict')).toBe(
      'sage',
    );
    // Never a real transfer: no step besides the rehearsal’s.
    expect(document.querySelector('[data-handover-lock]')).toBeTruthy();
    expect(hub.rehearsal?.steps).toEqual([]);
  });

  it('a group’s button shows its equipment and says what changed', async () => {
    const user = userEvent.setup();
    open('ready', PAGE);
    await waitForEl('[data-handover-status]');
    await user.click(document.querySelector('[data-handover-group="energy-climate"]') as HTMLElement);
    expect(
      document.querySelector('[data-handover-group="energy-climate"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    const equipment = document.querySelector('[data-household-card="handover-equipment"]') as HTMLElement;
    for (const name of ['Car charger', 'Ventilation', 'Floor valve'])
      expect(within(equipment).getByText(name)).toBeTruthy();
    expect(announced()).not.toBe('');
  });

  it('interrupted: Check again, a single-use ask, then the return waits until Check result confirms it', async () => {
    const user = userEvent.setup();
    const { hub } = open('interrupted', PAGE);
    await waitForEl('[data-handover-status="paused"]');
    expect(actions()).toEqual(['check']);

    await user.click(action('check'));
    await waitFor(() => expect(actions()).toEqual(['review']));
    expect(document.activeElement?.tagName).toBe('H2');
    expect(status()).toBe('paused');

    // Cancel and Escape close the ask without sending anything; focus goes back to Review handback.
    await user.click(action('review'));
    let ask = await waitForEl('[data-handover-ask]');
    expect(document.activeElement).toBe(ask.querySelector('[data-handover-cancel]'));
    expect(ask.textContent).toContain('Reading lamp');
    await user.click(ask.querySelector('[data-handover-cancel]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-handover-ask]')).toBeNull());
    expect(document.activeElement).toBe(action('review'));
    await user.click(action('review'));
    await waitForEl('[data-handover-ask]');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('[data-handover-ask]')).toBeNull());
    expect(hub.rehearsal?.steps.map((s) => s.step)).toEqual(['check']);

    // Confirming asks for the handback once: Home waits for its confirmation, nothing says it is back yet.
    await user.click(action('review'));
    ask = await waitForEl('[data-handover-ask]');
    await user.click(ask.querySelector('[data-handover-confirm]') as HTMLElement);
    await waitFor(() => expect(status()).toBe('waiting'));
    expect(actions()).toEqual(['result']);
    expect(hub.rehearsal?.steps.map((s) => s.step)).toEqual(['check', 'handback']);

    await user.click(action('result'));
    await waitFor(() => expect(status()).toBe('returned'));
    expect(hub.rehearsal?.steps.map((s) => s.step)).toEqual(['check', 'handback', 'verify']);
    expect(announced()).not.toBe('');
  });

  it('an outside change stays paused however often it is checked', async () => {
    const user = userEvent.setup();
    open('outside', PAGE);
    await waitForEl('[data-handover-status="paused"]');
    for (let i = 0; i < 2; i++) {
      await user.click(action('check'));
      await waitForEl('[data-household-notice="said"]');
      expect(document.querySelector('[data-household-notice="said"]')?.textContent).toBe(w.said.stillPaused);
      expect(actions()).toEqual(['check']);
    }
  });

  it('equipment changed after the ask opened: the handback is refused as out of date and stays paused', async () => {
    const user = userEvent.setup();
    const { hub } = open('stale', PAGE);
    await waitForEl('[data-handover-status="paused"]');
    await user.click(action('check'));
    await waitFor(() => expect(actions()).toEqual(['review']));
    await user.click(action('review'));
    const ask = await waitForEl('[data-handover-ask]');
    await user.click(ask.querySelector('[data-handover-confirm]') as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector('[data-household-notice="said"]')?.textContent).toBe(w.said.outOfDate),
    );
    expect(status()).toBe('paused');
    expect(document.querySelector('[data-handover-ask]')).toBeNull();
    expect(hub.rehearsal?.steps.filter((s) => s.step === 'verify')).toEqual([]);
  });

  it('access ending at the handback takes the whole report away', async () => {
    const user = userEvent.setup();
    open('revoking', PAGE);
    await waitForEl('[data-handover-status="paused"]');
    await user.click(action('check'));
    await waitFor(() => expect(actions()).toEqual(['review']));
    await user.click(action('review'));
    const ask = await waitForEl('[data-handover-ask]');
    await user.click(ask.querySelector('[data-handover-confirm]') as HTMLElement);
    await waitForEl('[data-household-notice="lost"]');
    expect(document.querySelector('[data-handover-status]')).toBeNull();
    expect(document.querySelector('[data-handover-ask]')).toBeNull();
    expect(document.body.textContent).not.toContain('Reading lamp');
  });

  it('a failed read says so and Try again reads once more', async () => {
    const user = userEvent.setup();
    const { hub } = open('error', PAGE);
    const notice = await waitForEl('[data-household-notice="error"]');
    expect(hub.rehearsal?.reads).toBe(1);
    await user.click(within(notice).getByRole('button', { name: w.act.retry }));
    await waitForEl('[data-handover-status]');
    expect(hub.rehearsal?.reads).toBe(2);
  });

  it('with Home in control, only energy and climate can be handed back first', async () => {
    const user = userEvent.setup();
    open('active', PAGE);
    await waitForEl('[data-handover-status]');
    expect(
      document.querySelector('[data-handover-group="energy-climate"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(actions()).toContain('review');
    await user.click(document.querySelector('[data-handover-group="lights"]') as HTMLElement);
    expect(actions()).not.toContain('review');
    expect(actions()).toContain('pause');
  });

  it('something that is not a dry-run report is never drawn', async () => {
    open('invalid', PAGE);
    await waitForEl('[data-household-notice="invalid"]');
    expect(document.querySelector('[data-handover-status]')).toBeNull();
    expect(document.querySelector('[data-household-notice="invalid"] button')).toBeNull();
  });
});

describe('anyone else', () => {
  it('another member’s page says it isn’t available and never reads the report', async () => {
    for (const as of ['admin', 'member'] as const) {
      const { hub, unmount } = open('interrupted', PAGE, as);
      await waitForEl('[data-household-notice="not-available"]');
      expect(document.querySelector('[data-handover-status]')).toBeNull();
      expect(document.querySelector('[data-handover-simulation]')).toBeNull();
      expect(hub.rehearsal?.reads).toBe(0);
      unmount();
    }
  });

  it('an older Home box has no such page', async () => {
    localStorage.setItem(HOME_HEALTH_FIXTURE_KEY, 'legacy');
    const { hub } = open('interrupted', PAGE);
    await waitForEl('[data-household-notice="unsupported"]');
    expect(screen.getByRole('heading', { level: 1, name: w.state.unsupportedTitle })).toBeTruthy();
    expect(document.querySelector('[data-handover-simulation]')).toBeNull();
    expect(hub.rehearsal?.reads).toBe(0);
  });

  it('the room says its light routines are paused in plain words, with nothing of the setup', async () => {
    const user = userEvent.setup();
    const { hub } = open('interrupted', `${BASE}/rooms/living-room`, 'member');
    const notice = await waitForEl('[data-handover-room="paused"]');
    for (const name of PRIVATE) expect(notice.textContent).not.toContain(name);
    expect(hub.rehearsal?.reads).toBe(0);
    const before = hub.rehearsal?.roomReads ?? 0;
    await user.click(within(notice).getByRole('button', { name: w.act.check }));
    await waitForEl('[data-handover-room="paused"] [data-household-notice="checked"]');
    // Checking only reads the room: nothing resumes or is retried, and the owner's report and setup stay out of sight.
    expect(hub.rehearsal?.roomReads).toBe(before + 1);
    expect(hub.rehearsal?.steps).toEqual([]);
    expect(hub.rehearsal?.reads).toBe(0);
    const after = document.querySelector('[data-handover-room]') as HTMLElement;
    expect(after.getAttribute('data-handover-room')).toBe('paused');
    for (const name of PRIVATE) expect(after.textContent).not.toContain(name);
  });

  it('a room whose routines run normally shows nothing, and other rooms never show the line', async () => {
    const running = open('ready', `${BASE}/rooms/living-room`, 'member');
    await waitFor(() => expect(running.hub.rehearsal?.roomReads).toBeGreaterThan(0));
    expect(document.querySelector('[data-handover-room]')).toBeNull();
    running.unmount();

    open('interrupted', `${BASE}/rooms/kitchen`, 'member');
    await screen.findAllByText('Kitchen');
    expect(document.querySelector('[data-handover-room]')).toBeNull();
  });
});
