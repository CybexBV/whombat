import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeConnectionApi, localSpeechAllowed } from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { afterEach, expect, it, vi } from 'vitest';
import { EN_HOME_SETTINGS as W } from '../../i18n/en-home-settings';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { HomeSpeechLan } from './HomeSpeechLan';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function form() {
  const local = createFakeHomeApp({ route: 'home_network', as: 'member' });
  const remote = createFakeHomeApp({ route: 'own_link', as: 'member' });
  const close = vi.spyOn(local.connection, 'close');
  const connectLocal = vi.fn(async () => local.connection);
  const here = {
    hub: { connectLocal, subscribe: () => () => {}, entries: () => [remote.entry()] },
    box: remote.box,
    connection: remote.connection,
    state: remote.connection.state(),
    entry: remote.entry(),
    app: homeConnectionApi(remote.connection),
  } as unknown as HomeBoxHere;
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('Worker', class {});
  const onLocal = vi.fn<(local: HomeBoxHere | null) => void>();
  const user = userEvent.setup();
  const ui = render(<HomeSpeechLan here={here} onLocal={onLocal} />);
  await user.click(screen.getByRole('button', { name: W['homeLan.title'] }));
  const input = screen.getByRole('textbox', { name: W['homeLan.address'] });
  const submit = screen.getByRole('button', { name: W['homeLan.connect'] });
  return { local, remote, onLocal, user, ui, input, submit, close, connectLocal };
}

it('opens only by explicit request with a private address and browser permission', async ({
  onTestFinished,
}) => {
  const { input, submit, user, connectLocal } = await form();
  await user.type(input, 'example.com');
  await user.click(submit);
  await screen.findByText(W['homeLan.invalid']);
  await user.clear(input);
  await user.type(input, '10.100.0.4');
  vi.stubGlobal('isSecureContext', false);
  await user.click(submit);
  await screen.findByText(W['homeLan.unsupported']);
  vi.stubGlobal('isSecureContext', true);
  const query = vi.fn().mockResolvedValue({ state: 'denied' });
  Object.defineProperty(navigator, 'permissions', { value: { query }, configurable: true });
  onTestFinished(() => {
    Reflect.deleteProperty(navigator, 'permissions');
  });
  await user.click(submit);
  await screen.findByText(W['homeLan.denied']);
  expect(connectLocal).not.toHaveBeenCalled();
});

it.each(['local', 'source', 'unmount'])(
  'immediately clears the direct speech session on %s loss',
  async (loss) => {
    const { local, remote, onLocal, user, ui, input, submit, close, connectLocal } = await form();
    await user.type(input, '10.100.0.4');
    await user.click(submit);
    await screen.findByText(W['homeLan.connected']);
    expect(connectLocal).toHaveBeenCalledWith(remote.box, '10.100.0.4', 'speech', expect.any(AbortSignal));
    const supplied = onLocal.mock.calls[0]?.[0];
    if (!supplied) throw new Error('No local connection');
    expect(localSpeechAllowed(supplied.state)).toBe(true);
    expect(supplied.connection).toBe(local.connection);
    const current = supplied.app.reviewSession?.();
    expect(current?.()).toBe(true);
    if (loss === 'unmount') ui.unmount();
    else act(() => (loss === 'source' ? remote : local).setReachable(false));
    expect(onLocal).toHaveBeenLastCalledWith(null);
    expect(close).toHaveBeenCalledOnce();
    expect(current?.()).toBe(false);
    expect(connectLocal).toHaveBeenCalledOnce();
  },
);
