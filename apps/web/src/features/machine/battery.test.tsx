/**
 * The battery on the web (Whombat battery-care.md): Voice and devices' BATTERY — the level the battery stops charging
 * at, picked and kept, the note when it is fuller than that now — and nothing on a machine without a battery.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BatteryApi } from '@whombat/client';
import type { HostPower } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const nbsp = '\u00a0';
const checked = (el: HTMLElement) => (el as HTMLInputElement).checked;
const text = (el: Element | null) => (el?.textContent ?? '').replaceAll(nbsp, ' ');

function battery(power: HostPower | null) {
  let choice = power?.chargeControl?.choice ?? 80;
  const api = {
    power: vi.fn(async () => power && { ...power, chargeControl: { takes: 'level' as const, choice } }),
    set: vi.fn(async (n: number) => {
      choice = n;
      return n;
    }),
  } satisfies BatteryApi;
  return api;
}

const plugged: HostPower = {
  source: 'ac',
  percent: 99,
  charging: false,
  minutesLeft: null,
  chargeLimit: 80,
  since: null,
  chargeControl: { takes: 'level', choice: 80 },
};

describe('BATTERY (battery-care.md)', () => {
  it('keeps the level picked, and says the battery is fuller than it now', async () => {
    const user = userEvent.setup();
    const api = battery(plugged);
    renderApp('/settings?tab=hardware', { ...fixtureServices({ machine: false }), battery: api });
    const heading = await screen.findByRole('heading', { level: 2, name: 'BATTERY' }, { timeout: 5000 });
    const s = heading.closest('section') as HTMLElement;
    const levels = within(s).getByRole('radiogroup', { name: 'Stop charging at' });
    expect(checked(within(levels).getByRole('radio', { name: `80${nbsp}%` }))).toBe(true);
    expect(text(s.querySelector('[data-battery-note]'))).toContain('99 %');
    await user.click(within(levels).getByRole('radio', { name: `60${nbsp}%` }));
    await waitFor(() => expect(api.set).toHaveBeenCalledWith(60));
    await waitFor(() =>
      expect(checked(within(levels).getByRole('radio', { name: `60${nbsp}%` }))).toBe(true),
    );
  });

  it('isn’t there on a machine without a battery', async () => {
    const api = battery(null);
    renderApp('/settings?tab=hardware', { ...fixtureServices({ machine: false }), battery: api });
    await waitFor(() => expect(api.power).toHaveBeenCalled(), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('heading', { level: 2, name: 'BATTERY' })).toBeNull();
  });
});
