import { QueryClientProvider } from '@tanstack/react-query';
import { homeBoxStatus, homePowers, homeSessionApi } from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient, useHomeUpdatesChannelSet } from '@whombat/client/home-box-app/react';
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { noteHomeChannel } from '../managed/appChannel';
import { HomeAppChannel } from './HomeAppChannel';

vi.mock('../product', () => ({ IS_HOME: true, PRODUCT: 'home' }));
vi.mock('../managed/appChannel', () => ({ noteHomeChannel: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('only reads settings with access and follows a confirmed change without reopening the home', async () => {
  const home = createFakeHomeApp({ as: 'owner' });
  const api = homeSessionApi({
    app: home.session,
    status: () => homeBoxStatus(home.entry(), home.connection.state(), { openedAt: null }),
  });
  const read = vi.spyOn(api, 'call');
  const qc = makeHomeBoxQueryClient();
  let set!: ReturnType<typeof useHomeUpdatesChannelSet>;
  function Listener({ role }: { role: 'owner' | 'member' }) {
    set = useHomeUpdatesChannelSet(home.session);
    return (
      <HomeAppChannel
        here={{ box: home.box, api, state: home.connection.state(), powers: homePowers(role) }}
      />
    );
  }
  const screen = (role: 'owner' | 'member') => (
    <QueryClientProvider client={qc}>
      <Listener role={role} />
    </QueryClientProvider>
  );
  let root!: ReturnType<typeof create>;
  await act(async () => {
    root = create(screen('member'));
  });
  try {
    expect(read).not.toHaveBeenCalled();
    await act(async () => root.update(screen('owner')));
    await vi.waitFor(() => expect(noteHomeChannel).toHaveBeenCalledWith(home.box, 'stable'));
    await act(async () => {
      await set.mutateAsync({ channel: 'beta' });
    });
    await vi.waitFor(() => expect(noteHomeChannel).toHaveBeenLastCalledWith(home.box, 'beta'));
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    qc.clear();
  }
});
