import { act, render, screen, within } from '@testing-library/react';
import { createRegistry } from '@whombat/client/managed';
import type { Bootstrap } from '@whombat/core';
import { expect, it, vi } from 'vitest';
import { fixtureServices } from '../test/renderApp';
import { ApplianceApp } from './ApplianceApp';
import type { EndpointKey } from './keys';
import { registryAgents } from './knownAgents';

it('keeps the saved organization name on opening and follows a rename in the active session', async () => {
  const registry = createRegistry('org-rename', window.sessionStorage);
  const box = {
    orgId: 'org',
    device: 'lab',
    peerId: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH',
    name: 'Studio',
    enrolled: true,
    pinSource: 'legacy' as const,
    kitPending: false,
  };
  registry.put(box);
  registry.put({ ...box, device: 'other', peerId: '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur' });
  const { session } = fixtureServices();
  const rename = vi.fn((name: string) => registry.put({ ...box, name }));
  window.history.replaceState(null, '', '/pr/482?approval=12');
  const { unmount } = render(
    <ApplianceApp
      env={{ connector: vi.fn() }}
      orgId={box.orgId}
      orgName={null}
      appliance={box}
      keyPair={{ peerId: 'browser' } as EndpointKey}
      takePrepared={() => ({ session, timing: { mark() {} } })}
      hasOthers
      whombats={{ known: registry.get, list: async () => [], open() {}, claim() {} }}
      agents={registryAgents(registry)}
      onNameChanged={rename}
      onSignOut={vi.fn()}
      onSwitch={vi.fn()}
      onNotEnrolled={vi.fn()}
      onSetUpAgain={vi.fn()}
      onForget={vi.fn()}
      onGone={vi.fn()}
      onAccount={vi.fn()}
    />,
  );
  try {
    const dialog = await screen.findByRole('dialog', { name: /UWY56 · Studio/ });
    expect(rename).not.toHaveBeenCalled();
    act(() => {
      window.__WHOMBAT__?.services.queryClient.setQueriesData<Bootstrap>(
        { queryKey: ['whombat', 'conversations.bootstrap'] },
        (old) => old && { ...old, burrow: { ...old.burrow, name: 'Workshop' } },
      );
    });
    expect(rename).toHaveBeenCalledWith('Workshop');
    expect(await within(dialog).findByText('Workshop')).toBeTruthy();
    expect(document.querySelector('aside[aria-label="Sidebar"]')?.textContent).toContain('Workshop');
  } finally {
    unmount();
    registry.clear();
    window.history.replaceState(null, '', '/');
  }
});
