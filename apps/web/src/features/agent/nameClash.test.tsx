/**
 * The name clash notice (agent-looks.md): another of the owner's Whombats has an agent of the same name; “Keep both”
 * keeps it away while the name stays, “Pick a name” opens the agent's settings. The Whombats come from this browser's
 * registry, as the app remembers them.
 */
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRegistry, type KnownAppliance, type SyncStorage } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import { Providers } from '../../app/providers';
import type { ManagedContext } from '../../app/services';
import { registryAgents } from '../../managed/knownAgents';
import { fixtureServices } from '../../test/renderApp';
import { NameClashNotice } from './NameClashNotice';

/** The fixture world's agent is called Neo. */
const NAME = 'Neo';

function memoryStorage(): SyncStorage {
  const items = new Map<string, string>();
  return {
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => void items.set(k, v),
    removeItem: (k) => void items.delete(k),
  };
}

const box = (device: string, name: string, extra: Partial<KnownAppliance> = {}): KnownAppliance => ({
  device,
  orgId: '',
  name,
  peerId: `12D3KooW${device}`,
  pinSource: 'legacy',
  enrolled: true,
  kitPending: false,
  ...extra,
});

function setup(others: KnownAppliance[], here: Partial<KnownAppliance> = {}, managed = true) {
  const registry = createRegistry('acc_mara', memoryStorage());
  registry.put(box('wb-work', 'Work', { assistantName: NAME, ...here }));
  for (const other of others) registry.put(other);
  const agents = registryAgents(registry);
  const services = fixtureServices();
  if (managed) services.managed = { applianceId: 'wb-work', agents } as unknown as ManagedContext;
  const root = createRootRoute();
  const inbox = createRoute({
    getParentRoute: () => root,
    path: '/inbox',
    component: () => <NameClashNotice burrow="burrow-hq" />,
  });
  const settings = createRoute({ getParentRoute: () => root, path: '/settings', component: () => null });
  const history = createMemoryHistory({ initialEntries: ['/inbox'] });
  const router = createRouter({ routeTree: root.addChildren([inbox, settings]), history });
  render(
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>,
  );
  /** Once the Whombat's agent was read: the notice has decided by then. */
  const agentRead = () =>
    waitFor(() =>
      expect(
        services.queryClient
          .getQueryCache()
          .findAll({ queryKey: ['whombat', 'conversations.bootstrap'] })
          .some((q) => q.state.status === 'success'),
      ).toBe(true),
    );
  return { registry, history, agentRead };
}

const notice = () => screen.findByRole('region', { name: `Two assistants called ${NAME}` });

describe('two Whombats’ agents with one name', () => {
  it('says which other Whombat has one too, and keeps both when asked, for good while the name stays', async () => {
    const user = userEvent.setup();
    const { registry } = setup([box('wb-home', 'Home', { assistantName: 'neo', assistantLook: 'dusty' })]);
    const shown = await notice();
    expect(shown.textContent).toContain(`Home has a ${NAME} too.`);
    await user.click(screen.getByRole('button', { name: 'Keep both' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /Two assistants/ })).toBeNull());
    expect(registry.get('wb-work')?.keptAgentName).toBe(NAME);
  });

  it('opens the agent’s name and look in Settings from Pick a name', async () => {
    const user = userEvent.setup();
    const { history } = setup([box('wb-home', 'Home', { assistantName: NAME })]);
    await notice();
    await user.click(screen.getByRole('button', { name: 'Pick a name' }));
    expect(`${history.location.pathname}${history.location.search}`).toBe('/settings?tab=assistant');
  });

  it.each([
    ['the name was kept', [box('wb-home', 'Home', { assistantName: NAME })], { keptAgentName: NAME }, true],
    ['no other agent has it', [box('wb-home', 'Home', { assistantName: 'Penny' })], {}, true],
    ['outside the hosted app', [box('wb-home', 'Home', { assistantName: NAME })], {}, false],
  ] as const)('stays away when %s', async (_, others, here, managed) => {
    const { agentRead } = setup([...others], here, managed);
    await agentRead();
    expect(screen.queryByRole('region', { name: /Two assistants/ })).toBeNull();
  });
});
