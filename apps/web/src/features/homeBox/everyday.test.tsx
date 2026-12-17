/**
 * The everyday cards on the web, drawn from their shared views: the first ten minutes' steps (what an admin does right
 * here, what a member only sees), the manual path while the app can't reach the home (on a person's screen and on a
 * shared one), a device's repair path by role, Now and lately from a saved copy, and the Matter guide with the phone
 * first. Words come from the catalog, so these check facts (roles, actions, what was sent), not sentences.
 */
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DevicePage, DeviceRow } from '@whombat/client/home-box';
import {
  type EverydaySetupInput,
  everydayAccess,
  everydayNowView,
  everydayOfflineView,
  everydayRepairView,
  everydaySetupView,
  type HomeOverview,
  homeEverydayWords,
} from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { EverydayNowCard, EverydayRepairCard } from './EverydayDevice';
import { EverydayMatterGuide } from './EverydayMatterGuide';
import { EverydayOfflineCard } from './EverydayOffline';
import { EverydaySetupSteps } from './EverydaySetup';

const NOW = new Date('2026-12-16T14:20:00Z');
const o = { locale: 'en', now: NOW, timeZone: 'Europe/Amsterdam' };
const W = homeEverydayWords('en');

function inRouter(node: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => node }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    notFoundMode: 'root',
  });
  return render(<RouterProvider router={router} />);
}

const lamp = (over: Partial<DeviceRow> = {}): DeviceRow => ({
  id: 'reading-lamp',
  name: 'Reading lamp',
  room: null,
  roomName: null,
  kind: 'light',
  maker: 'zigbee',
  where: 'IKEA LED2101G4',
  main: {
    id: 'reading-lamp.on',
    name: 'On',
    reading: { kind: 'on', on: false },
    since: '2026-12-16T13:05:00Z',
    compare: 'not_compared',
    writable: true,
    range: { kind: 'on' },
    lastSet: null,
  },
  more: [],
  compare: 'not_compared',
  ...over,
});

const overview: HomeOverview = {
  mode: 'switching',
  devices: 1,
  values: 1,
  tiles: {
    lights: { on: 0, of: 1, rooms: 0 },
    open: { count: 0, first: null },
    using: null,
    battery: null,
    outside: null,
  },
  floors: [
    {
      id: 'ground',
      name: 'Ground floor',
      rooms: [
        {
          id: 'living',
          name: 'Living room',
          floor: 'ground',
          outside: false,
          temperature: null,
          facts: [],
          devices: 0,
        },
      ],
    },
  ],
  noRoom: { devices: 1, kinds: [{ maker: 'zigbee', kind: 'light', count: 1 }] },
  compare: null,
};

function setupInput(role: 'admin' | 'member', over: Partial<EverydaySetupInput> = {}): EverydaySetupInput {
  return {
    surface: 'web',
    access: everydayAccess({ role, surface: 'web', reach: 'live' }),
    owner: false,
    // This person already has the app on a phone: that step is ticked.
    you: { ways: [{ kind: 'phone' }] as never },
    overview,
    devices: [lamp()],
    rules: { rows: [], total: 0 },
    paused: false,
    locale: 'en',
    ...over,
  };
}

function drawSetup(
  role: 'admin' | 'member',
  save = vi.fn(),
  over: Partial<EverydaySetupInput> = {},
  said: { said: string | null; failed: boolean } = { said: null, failed: false },
) {
  inRouter(
    <EverydaySetupSteps
      view={everydaySetupView(setupInput(role, over))}
      base="/homebox/abc"
      onHide={() => {}}
      switchOf={() => null}
      room={{ save, saving: false, ...said }}
      hideLabel={W.setup.hide}
    />,
  );
  return save;
}

const stepOf = (name: string) =>
  waitFor(() => {
    const el = document.querySelector(`[data-home-everyday-step="${name}"]`);
    if (!el) throw new Error(`no ${name} step yet`);
    return el as HTMLElement;
  });

describe('the first ten minutes on the web', () => {
  it('lets an admin choose the lamp’s room right here and sends exactly that', async () => {
    const save = drawSetup('admin');
    const step = await waitFor(() => {
      const el = document.querySelector('[data-home-everyday-step="room"]');
      if (!el) throw new Error('no room step yet');
      return el as HTMLElement;
    });
    expect(step.getAttribute('data-state')).toBe('now');
    expect(step.getAttribute('aria-current')).toBe('step');
    const submit = step.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await userEvent.selectOptions(step.querySelector('select') as HTMLSelectElement, 'living');
    expect(submit.disabled).toBe(false);
    await userEvent.click(submit);
    expect(save).toHaveBeenCalledWith('reading-lamp', 'living');
    // The lamp was found, so its step is ticked; the progress bar says how far.
    expect(document.querySelector('[data-home-everyday-step="lamp"]')?.getAttribute('data-state')).toBe(
      'done',
    );
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('2');
    // The words beside the bar say what its value says: a screen reader hears it once.
    expect(screen.getByRole('progressbar').nextElementSibling?.getAttribute('aria-hidden')).toBe('true');
  });

  it('says a room that was saved politely, and one that wasn’t as an alert in the warning’s tone', async () => {
    drawSetup('admin', vi.fn(), {}, { said: 'Saved in Living room.', failed: false });
    const step = await stepOf('room');
    expect(step.querySelector('[role="status"]:not([data-home-everyday-note])')?.textContent).toContain(
      'Living room',
    );
    expect(step.querySelector('[role="alert"]')).toBeNull();
  });

  it('turns a room that couldn’t be saved into an alert, and leaves the polite line empty', async () => {
    drawSetup('admin', vi.fn(), {}, { said: 'The Home box didn’t answer.', failed: true });
    const step = await stepOf('room');
    const alert = step.querySelector('[data-home-everyday-room-failed]');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('didn’t answer');
    expect(step.querySelector('[role="status"]:not([data-home-everyday-note])')?.textContent).toBe('');
  });

  it('keeps a region for each step’s note before its words come, and hides the copy on screen from it', async () => {
    const lit = lamp({ room: 'living', roomName: 'Living room' });
    drawSetup('admin', vi.fn(), { devices: [lit] });
    const operate = await stepOf('operate');
    const said = operate.querySelector('[data-home-everyday-note]');
    expect(said?.getAttribute('role')).toBe('status');
    // Every step has one, said or not: a region that arrives with its words isn't read everywhere.
    expect(document.querySelectorAll('[data-home-everyday-note]').length).toBe(
      document.querySelectorAll('[data-home-everyday-step]').length,
    );
    for (const note of document.querySelectorAll('[data-home-everyday-step] p[aria-hidden="true"]')) {
      expect(
        note.closest('[data-home-everyday-step]')?.querySelector('[data-home-everyday-note]')?.textContent,
      ).toBe(note.textContent);
    }
  });

  it('links the lamp’s routine that is saved but off to its page, and a new one to the editor', async () => {
    const rules = {
      rows: [
        { rule: 'hr_rail', name: 'Towel rail mornings', on: true, sets: ['towel-rail.on'] },
        { rule: 'hr_dusk', name: 'Dusk', on: false, sets: ['reading-lamp.on'] },
      ],
      total: 2,
    };
    drawSetup('admin', vi.fn(), { rules });
    const link = await waitFor(() => {
      const el = document.querySelector<HTMLAnchorElement>('a[data-home-everyday-act="routine"]');
      if (!el) throw new Error('no routine link yet');
      return el;
    });
    expect(link.getAttribute('href')).toBe('/homebox/abc/automations/hr_dusk');
    expect(link.textContent).toBe(W.setup.routine.open);
    const step = document.querySelector('[data-home-everyday-step="routine"]');
    expect(step?.getAttribute('data-state')).not.toBe('done');
    expect(step?.textContent).toContain('“Dusk”');
  });

  it('shows a member how far the home is, without anything only an owner or admin may do', async () => {
    drawSetup('member');
    await waitFor(() => expect(document.querySelector('[data-home-everyday-step="room"]')).not.toBeNull());
    expect(document.querySelector('[data-home-everyday-step="room"]')?.getAttribute('data-state')).toBe(
      'admin',
    );
    expect(document.querySelector('[data-home-everyday-step="routine"]')?.getAttribute('data-state')).toBe(
      'admin',
    );
    expect(document.querySelector('select')).toBeNull();
    expect(document.querySelector('[data-home-everyday-act="routine"]')).toBeNull();
    expect(document.querySelector('[data-home-everyday-act="discover"]')).toBeNull();
  });
});

describe('the manual path while the app can’t reach the home', () => {
  it('tells a person what keeps working, how old the copy is and how to get back in, with Try again', async () => {
    const onRetry = vi.fn();
    const view = everydayOfflineView(
      { home: 'Our house', surface: 'web', role: 'owner', savedAt: '2026-12-16T14:00:00Z', retryAt: null },
      o,
    );
    render(<EverydayOfflineCard view={view} onRetry={onRetry} />);
    const card = document.querySelector('[data-home-everyday-offline]') as HTMLElement;
    expect(card.textContent).toContain('Our house');
    expect(card.querySelectorAll('ol li').length).toBe(view.back?.steps.length);
    expect(screen.getByRole('status').textContent).toContain('15:00');
    await userEvent.click(screen.getByRole('button', { name: view.retry }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('says nothing is saved when the page holds no copy, never a time for one', () => {
    const view = everydayOfflineView(
      {
        home: 'Our house',
        surface: 'web',
        role: 'owner',
        savedAt: '2026-12-16T14:00:00Z',
        shown: false,
        retryAt: null,
      },
      o,
    );
    render(<EverydayOfflineCard view={view} onRetry={() => {}} />);
    const said = screen.getByRole('status').textContent ?? '';
    expect(said).toContain('browser');
    expect(said).not.toContain('15:00');
  });

  it('gives a shared screen no advice meant for the people who run the home', () => {
    const view = everydayOfflineView(
      { home: 'Our house', surface: 'wall', role: null, savedAt: null, retryAt: null },
      o,
    );
    render(<EverydayOfflineCard view={view} onRetry={() => {}} />);
    const card = document.querySelector('[data-home-everyday-offline]') as HTMLElement;
    expect(card.querySelector('ol')).toBeNull();
    expect(card.querySelector('[role="status"]')).toBeNull();
  });
});

describe('a device that stopped answering', () => {
  const quiet = { state: 'not_responding' as const, battery: null };
  const device = { name: 'Reading lamp', maker: 'zigbee' as const, kind: 'light' as const };

  it('gives a member the checks by hand and whom to tell, without adding it again or remote help', async () => {
    const view = everydayRepairView(
      { device, health: quiet, access: everydayAccess({ role: 'member', surface: 'web', reach: 'live' }) },
      'en',
    );
    if (!view) throw new Error('no repair view');
    const onCheckAgain = vi.fn();
    inRouter(
      <EverydayRepairCard view={view} base="/homebox/abc" onCheckAgain={onCheckAgain} checking={false} />,
    );
    await waitFor(() => expect(document.querySelector('[data-home-everyday-repair]')).not.toBeNull());
    expect(document.querySelector('[data-home-everyday-again]')).toBeNull();
    expect(document.querySelector('[data-home-everyday-help]')).toBeNull();
    expect(
      Number(
        document.querySelector('[data-home-everyday-checks]')?.getAttribute('data-home-everyday-checks'),
      ),
    ).toBe(view.checks.length);
    fireEvent.click(screen.getByRole('button', { name: view.checkAgain }));
    expect(onCheckAgain).toHaveBeenCalledOnce();
  });

  it('lets the owner add it again (Zigbee’s join window) and ask for remote help', async () => {
    const view = everydayRepairView(
      { device, health: quiet, access: everydayAccess({ role: 'owner', surface: 'web', reach: 'live' }) },
      'en',
    );
    if (!view) throw new Error('no repair view');
    inRouter(<EverydayRepairCard view={view} base="/homebox/abc" onCheckAgain={() => {}} checking />);
    const again = await waitFor(() => {
      const el = document.querySelector('[data-home-everyday-again]');
      if (!el) throw new Error('no again yet');
      return el as HTMLAnchorElement;
    });
    expect(again.getAttribute('data-home-everyday-again')).toBe('zigbee');
    expect(again.getAttribute('href')).toBe('/homebox/abc/discover');
    expect(document.querySelector('[data-home-everyday-help]')?.getAttribute('href')).toBe(
      '/homebox/abc/settings',
    );
    expect((screen.getByRole('button', { name: view.checkAgain }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('a device now and lately', () => {
  it('marks a saved copy as not live', () => {
    const main = lamp().main;
    if (!main) throw new Error('no main value');
    const page: DevicePage = {
      device: lamp({ room: 'living', roomName: 'Living room' }),
      values: [main],
      groups: [],
      source: { via: 'zigbee', ieee: '0x00158d0001a2b3c4', model: 'LED2101G4', sends: 'nothing' },
      comparison: null,
      chart: [],
    };
    const view = everydayNowView({ page, reach: 'saved', savedAt: Date.parse('2026-12-16T14:00:00Z') }, o);
    render(<EverydayNowCard view={view} />);
    expect(document.querySelector('[data-home-everyday-fresh]')?.textContent).toContain('15:00');
    expect(document.querySelector('[data-home-everyday-value]')?.textContent).toContain(view.now.value);
  });

  it('gives a sensor no line about setting, and names a range of another measure than Now’s', () => {
    const presence = {
      id: 'hall.presence',
      name: 'Presence',
      reading: { kind: 'state' as const, state: 'someone' },
      since: '2026-12-16T13:54:00Z',
      compare: 'not_compared' as const,
      writable: false,
    };
    const humidity = { ...presence, id: 'hall.humidity', name: 'Humidity', reading: null };
    const page: DevicePage = {
      device: lamp({ kind: 'sensor', name: 'Hall sensor', main: presence }),
      values: [presence, humidity],
      groups: [],
      source: { via: 'zigbee', ieee: '0x00158d0001a2b3c4', model: 'SNZB-06P', sends: 'nothing' },
      comparison: null,
      chart: [],
    };
    const history = { series: [{ value: 'hall.humidity', unit: '%' as const, home: [47, 51] }] };
    const view = everydayNowView({ page, history, reach: 'live' }, o);
    render(<EverydayNowCard view={view} />);
    const terms = [...document.querySelectorAll('[data-home-everyday-now] dt')].map((d) => d.textContent);
    expect(terms).not.toContain(W.now.lastSet);
    expect(terms).toContain(W.now.today);
    expect(screen.getByText('Humidity')).toBeTruthy();
  });
});

describe('Matter with the phone first', () => {
  it('opens by itself when the device pairs only over Bluetooth, with the steps for the phone chosen', async () => {
    render(<EverydayMatterGuide locale="en" problem="ble_only" />);
    const toggle = screen.getByRole('button', { name: W.matter.open });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await userEvent.click(screen.getByRole('radio', { name: W.matter.android }));
    const steps = document.querySelector('[data-home-everyday-matter-steps]') as HTMLElement;
    expect(steps.getAttribute('data-home-everyday-matter-steps')).toBe('android');
    expect(steps.querySelectorAll('li').length).toBe(3);
    expect(steps.textContent).toContain(W.matter.androidSteps.add.slice(0, 12));
    // No Thread trouble said here: the device needed Bluetooth, it wasn't lost.
    expect(
      document.querySelector('[data-home-everyday-thread]')?.getAttribute('data-home-everyday-thread'),
    ).toBe('');
  });

  it('stays closed until asked, and says what a Thread device needs once it wasn’t found', async () => {
    const { rerender } = render(<EverydayMatterGuide locale="en" problem={null} />);
    expect(screen.getByRole('button', { name: W.matter.open }).getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-home-everyday-matter-steps]')).toBeNull();
    rerender(<EverydayMatterGuide locale="en" problem="not_found" />);
    await waitFor(() =>
      expect(
        document.querySelector('[data-home-everyday-thread]')?.getAttribute('data-home-everyday-thread'),
      ).toBe('not_found'),
    );
  });
});
