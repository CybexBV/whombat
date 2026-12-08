import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import type { Widget } from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import { Providers } from '../../app/providers';
import { LOCALE_OVERRIDE_KEY } from '../../app/theme/noFlash';
import { fixtureServices } from '../../test/renderApp';
import { WidgetCard } from './WidgetCard';

const emptyWidget: Widget = {
  id: 'wid_solar',
  title: 'Solar power',
  kind: 'line',
  series: [{ key: 'gen', label: 'Generated', unit: 'W', color: 1 }],
  latest: [{ key: 'gen', value: null, unit: 'W' }],
  points: [],
  refreshSec: 300,
  updatedAt: null,
  fromConversationId: 'conv_solar',
};

function renderWidget(widget: Widget) {
  const services = fixtureServices();
  const root = createRootRoute({ component: () => <Outlet /> });
  const index = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: () => (
      <WidgetCard
        burrow="burrow-hq"
        widget={widget}
        index={0}
        count={1}
        timeZone="Europe/Amsterdam"
        now={Date.parse('2026-10-25T10:00:00Z')}
      />
    ),
  });
  const chat = createRoute({
    getParentRoute: () => root,
    path: '/chats/$id',
    component: () => <div />,
  });
  const router = createRouter({
    routeTree: root.addChildren([index, chat]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  return render(
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>,
  );
}

afterEach(() => {
  sessionStorage.removeItem(LOCALE_OVERRIDE_KEY);
});

describe('WidgetCard localization', () => {
  it('renders English labels identically to the baseline', async () => {
    renderWidget(emptyWidget);
    const link = await screen.findByRole('link', { name: 'Open the conversation about Solar power' });
    expect(link.textContent).toBe('Open');
    expect(screen.getByText('No readings yet. The first come within 5 minutes.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More for Solar power' })).toBeTruthy();
  });

  it('localizes Open, empty readings text, and aria labels in Dutch', async () => {
    sessionStorage.setItem(LOCALE_OVERRIDE_KEY, 'nl-NL');
    renderWidget(emptyWidget);
    const link = await screen.findByRole('link', { name: 'Het gesprek over Solar power openen' });
    expect(link.textContent).toBe('Openen');
    expect(screen.getByText('Nog geen metingen. De eerste komen binnen 5 minuten.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Meer voor Solar power' })).toBeTruthy();
  });
});
