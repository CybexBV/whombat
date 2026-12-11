/**
 * A home's problems in All Whombats' Inbox on the phone: while the Inbox shows, each home is held over its session and
 * read, its rows draw with the home's name, a tap opens the home's page for it; when the Inbox goes, the session is let
 * go and nothing of the home stays.
 */

import type { HomeHealth } from '@whombat/client/box-health';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import type { HomeConnectionState } from '@whombat/client/home-box-app';
import { allWhombatsWords } from '@whombat/client/unified';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';

const health: { current: HomeHealth | null } = {
  current: {
    devices: { notResponding: 1, batteryLow: 1 },
    joinsWaiting: 2,
    paused: null,
  },
};
const read = vi.fn(async () => health.current);
const open = vi.fn();
const release = vi.fn();
const holds: string[] = [];

const ENTRY: HomeBoxEntry = {
  kind: 'homebox',
  box: 'hb_linden',
  fingerprint: 'fp',
  name: 'Linden Lane',
  state: 'ready',
  until: null,
  you: null,
  via: [],
  reach: [{ kind: 'own_link' } as never],
};

function openConnection() {
  const state: HomeConnectionState = {
    phase: 'open',
    you: { person: 'hp_1', name: 'Mara', role: 'owner' } as never,
    route: 'own_link' as never,
    api: { major: 2, minor: 8 } as never,
    reach: null,
  };
  return {
    state: () => state,
    subscribe: () => () => {},
    session: () => null,
    onLive: () => () => {},
    retry: vi.fn(),
  };
}

vi.mock('@whombat/client/unified', async (original) => {
  const real = await original<typeof import('@whombat/client/unified')>();
  return {
    ...real,
    watchHomeHealth: (...[connection, onHealth, options]: Parameters<typeof real.watchHomeHealth>) =>
      real.watchHomeHealth(connection, onHealth, { ...options, read }),
  };
});
const DEVICE = { id: 'phone' };
const ENTRIES = { entries: [ENTRY] };
vi.mock('../homeBoxApp/device', () => ({ useHomeDevice: () => DEVICE }));
vi.mock('../homeBoxApp/entries', () => ({ useHomeBoxes: () => ENTRIES }));
vi.mock('../homeBoxApp/scope', () => ({ connectHomeBox: vi.fn() }));
vi.mock('../homeBoxApp/over', () => ({ useOpenHomePages: () => open }));
vi.mock('../homeBoxApp/held', () => ({
  holdHomeBox: (box: string) => {
    holds.push(box);
    return { box, connection: openConnection(), release };
  },
}));

const { HomeInboxRowItem, useAllHomeRows } = await import('./homes');
const { homeInboxCounted } = await import('./homeCount');

function Rows({ showing }: { showing: boolean }) {
  const { rows } = useAllHomeRows(showing);
  return (
    <>
      {rows.map((row, i) => (
        <HomeInboxRowItem key={row.key} row={row} first={i === 0} />
      ))}
    </>
  );
}

const words = allWhombatsWords('en').homes;

describe('homes in All Whombats’ Inbox on the phone', () => {
  it('reads each home while the Inbox shows, opens the right page, and lets go when it goes', async () => {
    const phone = await renderOnPhone(<Rows showing />);
    await phone.settle();
    expect(holds).toEqual(['hb_linden']);
    expect(read).toHaveBeenCalledTimes(1);
    const texts = phone.texts();
    expect(texts).toContain('Linden Lane');
    expect(texts.some((t) => t.includes('2'))).toBe(true);
    // Devices and joins count for the Inbox; the house is never acted on from here.
    expect(homeInboxCounted.get()).toBe(2);
    const buttons = phone.buttons();
    expect(buttons).toHaveLength(2);
    expect(buttons.every((b) => b.label.includes('Linden Lane'))).toBe(true);

    const joins = buttons.find((b) => b.label.includes(words.joinsMany(2)));
    await joins?.press();
    expect(open).toHaveBeenLastCalledWith({ screen: 'box', box: 'hb_linden', page: 'people' });
    await buttons.find((b) => b !== joins)?.press();
    expect(open).toHaveBeenLastCalledWith({ screen: 'box', box: 'hb_linden' });

    await phone.rerender(<Rows showing={false} />);
    expect(release).toHaveBeenCalledTimes(1);
    expect(phone.buttons()).toHaveLength(0);
    expect(homeInboxCounted.get()).toBe(0);
  });

  it('draws nothing for a home that can’t say how it is', async () => {
    health.current = null;
    holds.length = 0;
    const phone = await renderOnPhone(<Rows showing />);
    await phone.settle();
    expect(holds).toEqual(['hb_linden']);
    expect(phone.buttons()).toHaveLength(0);
    await phone.unmount();
  });
});
