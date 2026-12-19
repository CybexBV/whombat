import { fireEvent, render, screen, within } from '@testing-library/react';
import type { HomeOverview } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import { HomesNow, HomesNowView, type YourHome } from './homesNow';

const LINDEN = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';
const BEACH = '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur';

const OVERVIEW = {
  mode: 'home',
  devices: 12,
  values: 40,
  tiles: {
    lights: { on: 3, of: 9, rooms: 2 },
    open: { count: 0, first: null },
    using: { watts: 1240, fromSun: 0 },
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
          temperature: 21.5,
          facts: [],
          devices: 4,
        },
      ],
    },
  ],
  noRoom: { devices: 0, kinds: [] },
  compare: null,
  pause: { paused: false, since: null, by: null },
  health: { ok: 10, notResponding: 2, batteryLow: 0, unknown: 0 },
} as unknown as HomeOverview;

const HOMES: YourHome[] = [
  {
    box: LINDEN,
    name: 'Linden Lane',
    now: {
      read: { kind: 'read', overview: OVERVIEW, at: Date.UTC(2026, 11, 12, 18, 42) },
      api: { major: 2, minor: 47 },
    },
  },
  { box: BEACH, name: 'Beach house', now: { read: { kind: 'waiting' }, api: null } },
];

function setup(homes: readonly YourHome[] = HOMES) {
  const onOpen = vi.fn();
  const view = render(
    <WebI18nProvider>
      <HomesNowView homes={homes} onOpen={onOpen} timeZone="Europe/Amsterdam" />
    </WebI18nProvider>,
  );
  return { onOpen, view };
}

describe('your homes in the Inbox', () => {
  it('shows each home as it says now, with the read time, and a home it is still reaching', () => {
    setup();
    const linden = screen.getByRole('article', { name: 'Linden Lane' });
    expect(within(linden).getByText('1.2 kW')).toBeTruthy();
    expect(within(linden).getByText('3 on')).toBeTruthy();
    expect(within(linden).getByText('Read at 19:42')).toBeTruthy();
    expect(
      within(linden)
        .getByRole('link', { name: /2 devices need a look/ })
        .getAttribute('href'),
    ).toBe(`/homebox/${LINDEN}/devices`);
    const beach = screen.getByRole('article', { name: 'Beach house' });
    expect(within(beach).getByRole('status').textContent).toBe('Reaching your home…');
  });

  it('opens each door at the home’s own page, carrying no reading in the address', () => {
    const { onOpen } = setup();
    const linden = screen.getByRole('article', { name: 'Linden Lane' });
    const doors = within(linden).getByRole('navigation');
    const hrefs = within(doors)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      `/homebox/${LINDEN}/rooms`,
      `/homebox/${LINDEN}/energy`,
      `/homebox/${LINDEN}/devices`,
      `/homebox/${LINDEN}/automations/new`,
      `/homebox/${LINDEN}/assistant`,
    ]);
    for (const href of hrefs) expect(href).not.toMatch(/[?#]|kW|1240/);
    // A screen reader hears the page and the home together.
    fireEvent.click(within(doors).getByRole('link', { name: /Energy.*Linden Lane/ }));
    expect(onOpen).toHaveBeenLastCalledWith(LINDEN, '/energy');
    fireEvent.click(within(linden).getByRole('link', { name: /Living room/ }));
    expect(onOpen).toHaveBeenLastCalledWith(LINDEN, '/rooms/living');
  });

  it('keeps a modified click for the browser (a new tab)', () => {
    const { onOpen } = setup();
    const linden = screen.getByRole('article', { name: 'Linden Lane' });
    fireEvent.click(within(linden).getByRole('link', { name: 'Linden Lane' }), { metaKey: true });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('draws nothing for a person without a home', () => {
    const { view } = setup([]);
    expect(view.container.innerHTML).toBe('');
  });
});

// The component that reads the hub draws nothing without one (no Home in this browser).
describe('without Home', () => {
  it('has no card', () => {
    const { container } = render(
      <WebI18nProvider>
        <HomesNow />
      </WebI18nProvider>,
    );
    expect(container.innerHTML).toBe('');
  });
});
