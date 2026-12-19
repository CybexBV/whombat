/**
 * Old address in Network and access on the web (Whombat own-address.md): turning it off asks first and says how many
 * could then no longer sign in; turning it on again asks nothing.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { reachText } from '@whombat/client/managed';
import type { ReachGetOutput } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { Reach } from './useReach';

const HOST = 'linden.whombat.app';
const here = vi.hoisted(() => ({ reach: null as null | Reach }));
vi.mock('../../app/providers', async (original) => ({
  ...(await original<typeof import('../../app/providers')>()),
  useAppServices: () => ({ session: {} }),
}));
vi.mock('./useReach', async (original) => ({
  ...(await original<typeof import('./useReach')>()),
  useReach: () => here.reach,
}));

const { ReachSection } = await import('./ReachSection');

function reachWith(closed: boolean, onlyHere: number): Reach {
  const reach = {
    link: { state: 'on', since: '2026-12-19T08:00:00Z' },
    ownAddress: {
      host: HOST,
      url: `https://${HOST}/`,
      state: 'ready',
      reachable: true,
      certificateEndsAt: null,
      watch: { lastCheckAt: null, missed: [], foreign: [] },
      closed,
      onlyHere,
    },
    tailscale: null,
  } as ReachGetOutput;
  return {
    reach,
    busy: null,
    error: null,
    turnOn: vi.fn(async () => {}),
    turnOff: vi.fn(async () => true),
    setMail: vi.fn(async () => true),
    setOpen: vi.fn(async () => true),
    openBusy: false,
    setClosed: vi.fn(async () => true),
    closedBusy: false,
    reload: vi.fn(),
  };
}

const t = reachText('en').old;

describe('Old address', () => {
  it('asks before it closes, with how many would be shut out', async () => {
    const user = userEvent.setup();
    here.reach = reachWith(false, 2);
    render(<ReachSection />);
    const row = document.querySelector('[data-row="old-address"]') as HTMLElement;
    expect(row.textContent).toContain(HOST);
    await user.click(within(row).getByRole('switch', { name: t.title }));
    const ask = await screen.findByRole('dialog');
    expect(within(ask).getByRole('heading').textContent).toContain(HOST);
    expect(ask.querySelector('[data-shut-out]')?.textContent).toBe(t.onlyHere(2));
    expect(here.reach.setClosed).not.toHaveBeenCalled();
    await user.click(within(ask).getByRole('button', { name: t.close }));
    expect(here.reach.setClosed).toHaveBeenCalledWith(true);
  });

  it('opens again without a question', async () => {
    const user = userEvent.setup();
    here.reach = reachWith(true, 0);
    render(<ReachSection />);
    const row = document.querySelector('[data-row="old-address"]') as HTMLElement;
    await user.click(within(row).getByRole('switch', { name: t.title }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(here.reach.setClosed).toHaveBeenCalledWith(false);
  });
});
