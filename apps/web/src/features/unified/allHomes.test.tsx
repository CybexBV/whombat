import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { WebI18nProvider } from '../../i18n/provider';
import { HomeHubProvider } from '../homeBoxApp/homeHubContext';
import type { HomeBoxHub } from '../homeBoxApp/hub';
import type { LazyHomeBoxHub } from '../homeBoxApp/lazyHub';
import { HomeInboxRowView, useAllHomeInboxCount, useAllHomeRows } from './allHomes';

function Harness() {
  const rows = useAllHomeRows();
  const count = useAllHomeInboxCount();
  return (
    <div>
      <output data-count={count}>{count}</output>
      {rows.map((row) => (
        <HomeInboxRowView key={row.key} row={row} />
      ))}
    </div>
  );
}

function wrapLazyHub(target: HomeBoxHub, options: { empty?: boolean } = {}) {
  let real: HomeBoxHub | null = null;
  let resolveReady!: (hub: HomeBoxHub) => void;
  const pending = new Promise<HomeBoxHub>((resolve) => {
    resolveReady = resolve;
  });
  const listeners = new Set<() => void>();
  const ensureReady = vi.fn(() => (real ? Promise.resolve(real) : pending));
  const peekEntries = options.empty ? [] : target.entries();
  const hub: LazyHomeBoxHub = {
    ...target,
    ensureReady,
    getReady: () => real,
    subscribe(listener) {
      listeners.add(listener);
      const off = target.subscribe(listener);
      return () => {
        listeners.delete(listener);
        off();
      };
    },
    entries: () => (real ? real.entries() : peekEntries),
    connection: (box) => (real ? real.connection(box) : null),
  };
  return {
    hub,
    ensureReady,
    finish() {
      real = target;
      for (const fn of [...listeners]) fn();
      resolveReady(target);
    },
  };
}

describe('useAllHomeRows with LazyHomeBoxHub', () => {
  it('waits for a lazy hub to load when peeked homes exist, then shows device and join rows', async () => {
    const target = fixtureHomeBoxHub({
      as: 'owner',
      whombatName: 'Office',
      open: vi.fn(),
      openWhombat: vi.fn(),
      health: 'attention',
    });
    const lazy = wrapLazyHub(target);
    const { container, unmount } = render(
      <WebI18nProvider>
        <HomeHubProvider value={lazy.hub}>
          <Harness />
        </HomeHubProvider>
      </WebI18nProvider>,
    );

    expect(lazy.ensureReady).toHaveBeenCalled();
    expect(container.querySelectorAll('[data-home-inbox-row]')).toHaveLength(0);

    await act(async () => lazy.finish());

    await waitFor(() => {
      expect(
        container.querySelector(`[data-home-inbox-row="devices"][data-homebox="${target.app.box}"]`),
      ).toBeTruthy();
      expect(
        container.querySelector(`[data-home-inbox-row="joins"][data-homebox="${target.app.box}"]`),
      ).toBeTruthy();
    });
    expect(Number(screen.getByRole('status').getAttribute('data-count'))).toBeGreaterThanOrEqual(2);

    unmount();
  });

  it('does not trigger ensureReady on Work-only browsers with no stored Home boxes', () => {
    const target = fixtureHomeBoxHub({
      as: 'owner',
      whombatName: 'Office',
      open: vi.fn(),
      openWhombat: vi.fn(),
    });
    const lazy = wrapLazyHub(target, { empty: true });
    render(
      <WebI18nProvider>
        <HomeHubProvider value={lazy.hub}>
          <Harness />
        </HomeHubProvider>
      </WebI18nProvider>,
    );

    expect(lazy.ensureReady).not.toHaveBeenCalled();
    expect(screen.getByRole('status').getAttribute('data-count')).toBe('0');
  });
});
