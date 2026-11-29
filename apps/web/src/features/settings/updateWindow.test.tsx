/**
 * This Whombat → Updates, “When to update” (Whombat update-window.md): shown only where the box's manager keeps hours,
 * any time or the hours chosen, saved at once, and Update now for an update waiting for them. Words come from the
 * shared text, so rewording doesn't mean editing these.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { updateText } from '@whombat/client/managed';
import { type ApplianceStatus, sessionOps } from '@whombat/client/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { fixtureServices, renderApp } from '../../test/renderApp';

const W = updateText();
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const anyTime = { anyTime: true, start: '03:00', end: '06:00', timeZone: zone };

const statusWith = (update: Record<string, unknown>) =>
  ({
    backup: { state: 'protected', lastSuccessAt: null, lastFailure: null, coverage: [], unprotected: [] },
    recovery: { kitVerified: true, rotationPending: false },
    update: {
      state: 'Healthy',
      current: 'pve-20261128.1',
      candidate: null,
      lastCheckedAt: null,
      deferredReason: null,
      failure: null,
      askFirst: false,
      ...update,
    },
    policy: {},
  }) as unknown as ApplianceStatus;

const managed = (): AppServices => ({
  ...fixtureServices({}),
  managed: {} as NonNullable<AppServices['managed']>,
});

const row = () =>
  waitFor(() => {
    const found = document.querySelector('[data-row="update-window"]');
    if (!found) throw new Error('no row yet');
    return found as HTMLElement;
  });

afterEach(() => vi.restoreAllMocks());

describe('When to update', () => {
  it('turns hours on with the box’s suggestion, then saves a changed hour', async () => {
    const user = userEvent.setup();
    vi.spyOn(sessionOps, 'applianceStatus').mockResolvedValue(statusWith({ window: anyTime }));
    const save = vi
      .spyOn(sessionOps, 'applianceUpdateWindow')
      .mockImplementation(async (_s, input) => ({ window: { ...input, timeZone: zone } }));
    renderApp('/settings?tab=updates', managed());
    const r = await row();
    expect(r.textContent).toContain(W.window);
    expect(within(r).queryByRole('combobox')).toBeNull();
    await user.click(within(r).getByRole('radio', { name: W.windowHours }));
    expect(save).toHaveBeenLastCalledWith(expect.anything(), {
      anyTime: false,
      start: '03:00',
      end: '06:00',
    });
    await user.selectOptions(await within(r).findByRole('combobox', { name: W.windowEnd }), '05:00');
    expect(save).toHaveBeenLastCalledWith(expect.anything(), {
      anyTime: false,
      start: '03:00',
      end: '05:00',
    });
    // The same hour twice isn't sent.
    await user.selectOptions(within(r).getByRole('combobox', { name: W.windowStart }), '05:00');
    expect(save).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(W.windowSameHour)).toBeTruthy();
  });

  it('isn’t offered by a box whose manager doesn’t keep hours', async () => {
    vi.spyOn(sessionOps, 'applianceStatus').mockResolvedValue(statusWith({}));
    renderApp('/settings?tab=updates', managed());
    await screen.findByText(W.ask);
    expect(document.querySelector('[data-row="update-window"]')).toBeNull();
  });

  it('an update waiting for the hours says when, and Update now installs it', async () => {
    const user = userEvent.setup();
    const until = new Date(Date.now() + 3 * 3600_000).toISOString();
    vi.spyOn(sessionOps, 'applianceStatus').mockResolvedValue(
      statusWith({
        state: 'Staged',
        candidate: 'pve-20261129.1',
        window: { ...anyTime, anyTime: false },
        waiting: { reason: 'window', since: new Date().toISOString(), blockers: [], until },
      }),
    );
    const install = vi
      .spyOn(sessionOps, 'applianceUpdateInstall')
      .mockResolvedValue({ release: 'pve-20261129.1' });
    renderApp('/settings?tab=updates', managed());
    await user.click(await screen.findByRole('button', { name: W.install }));
    expect(install).toHaveBeenCalledWith(expect.anything(), 'pve-20261129.1');
  });
});
