/** The screens for any KNX device, against the made-up home: its box reviews and keeps every change itself. */
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  type HomeConnection,
  type KnxButtonStart,
  knxDevicesWords,
  knxSetupWords,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import type { HomeBoxHere } from './context';
import { HomeKnxSetup } from './HomeKnxSetup';

const w = knxDevicesWords('en');
const button = (name: string | RegExp) => screen.getByRole('button', { name });

async function setup(
  options: Parameters<typeof createFakeHomeApp>[0] = {},
  locale = 'en',
  heard: KnxButtonStart | null = null,
) {
  let ahead = 0;
  const fake = createFakeHomeApp({ now: () => new Date(Date.now() + ahead), ...options });
  const start = fake.session.state();
  if (start.state !== 'open') throw new Error('Expected an open session');
  const { you, api, route } = start;
  const call = vi.fn((name: never, input: never) => fake.session.call(name, input));
  const session = { ...fake.session, box: 'linden', call };
  const open = { phase: 'open', you, api, route, reach: null };
  const connection = {
    box: 'linden',
    state: () => open,
    session: () => session,
    subscribe: () => () => {},
    onLive: () => () => {},
  } as unknown as HomeConnection;
  const openDevice = vi.fn();
  render(
    <WebI18nProvider initialLocale={locale}>
      <QueryClientProvider client={makeHomeBoxQueryClient()}>
        <HomeKnxSetup
          here={{ box: 'linden', connection, role: you.role, state: open } as unknown as HomeBoxHere}
          openDevice={openDevice}
          button={heard}
        />
      </QueryClientProvider>
    </WebI18nProvider>,
  );
  return {
    user: userEvent.setup(),
    openDevice,
    later: (ms: number) => {
      ahead += ms;
    },
    sent: (action: string) =>
      (call.mock.calls as unknown as [string, { action?: string }][]).filter(
        ([name, input]) => name === 'knx.devices' && input.action === action,
      ),
  };
}

it('shows only what a kind needs and explains each problem at its field', async () => {
  const h = await setup();
  await h.user.click(await screen.findByRole('button', { name: w.add }));
  expect(document.activeElement?.textContent).toBe(w.kinds);
  await h.user.click(button(new RegExp(w.kind.sensor)));
  expect(document.activeElement).toBe(screen.getByLabelText(w.form.name));
  await h.user.keyboard('Roof');
  await h.user.click(button(w.form.review));
  expect(document.activeElement).toBe(screen.getByRole('alert'));
  await h.user.click(button(w.point.wind));
  const wind = screen.getByRole('textbox', { name: `${w.point.wind} · ${w.form.feedback}` });
  expect(screen.queryByRole('textbox', { name: `${w.point.wind} · ${w.form.command}` })).toBeNull();
  await h.user.type(wind, '5-1');
  await h.user.click(button(w.form.review));
  expect(document.activeElement).toBe(wind);
  expect(wind.getAttribute('aria-describedby')).toBe(screen.getByText(w.issue.address).id);
  expect(h.sent('preview')).toHaveLength(0);
  await h.user.clear(wind);
  await h.user.type(wind, '5/1/9');
  expect(wind.getAttribute('aria-invalid')).toBeNull();
  await h.user.click(button(w.form.review));
  await h.user.click(button(w.review.confirmAdd(1)));
  const roof = within(await screen.findByRole('article', { name: 'Roof' }));
  // The device just added is open. It can never be set, so nothing asks for a check.
  expect(roof.getByText('5/1/9')).toBeTruthy();
  expect(roof.queryByText(w.prove.review)).toBeNull();
  expect(roof.getByText(w.state.read_only)).toBeTruthy();
});

it('turns control on only after the device was used, and says what a silent blind can’t tell', async () => {
  const h = await setup();
  await h.user.click(await screen.findByRole('button', { name: w.add }));
  await h.user.click(button(new RegExp(w.kind.blind)));
  await h.user.keyboard('Shutter');
  await h.user.type(screen.getByRole('textbox', { name: `${w.point.move} · ${w.form.command}` }), '2/0/7');
  await h.user.type(screen.getByRole('textbox', { name: `${w.point.stop} · ${w.form.command}` }), '2/5/7');
  await h.user.click(button(w.form.review));
  await h.user.click(button(w.review.confirmAdd(1)));
  const shutter = within(await screen.findByRole('article', { name: 'Shutter' }));
  expect(shutter.getByText(w.prove.wall)).toBeTruthy();
  expect(shutter.queryByRole('button', { name: w.prove.review })).toBeNull();
  h.later(1100);
  await h.user.click(shutter.getByRole('button', { name: w.prove.refresh }));
  await h.user.click(await shutter.findByRole('button', { name: w.prove.review }));
  expect(await screen.findByText(w.review.blindNote)).toBeTruthy();
  // Up/down and stop go together.
  await h.user.click(screen.getByRole('checkbox', { name: w.point.stop }));
  expect((button(w.review.confirmEnable) as HTMLButtonElement).disabled).toBe(true);
  await h.user.click(screen.getByRole('checkbox', { name: w.point.move }));
  await waitFor(() => expect((button(w.review.confirmEnable) as HTMLButtonElement).disabled).toBe(false));
  await h.user.click(button(w.review.confirmEnable));
  expect(await screen.findByText(w.notice.enabled)).toBeTruthy();
});

it('finds an address by keyboard and gives the focus back to the field’s button', async () => {
  const h = await setup();
  await h.user.click(await screen.findByRole('button', { name: w.add }));
  await h.user.click(button(new RegExp(w.kind.blind)));
  const find = button(`${w.find.open} · ${w.point.move} · ${w.form.command}`);
  find.focus();
  await h.user.keyboard('{Enter}');
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(w.find.move)).toBeTruthy();
  const heard = await dialog.findByRole('button', { name: /2\/0\/9/ }, { timeout: 3000 });
  heard.focus();
  await h.user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.activeElement).toBe(find);
  expect(screen.getByDisplayValue('2/0/9')).toBeTruthy();
  expect(h.sent('listen_stop')).toHaveLength(1);
});

it('opens on a wall button heard in the automation editor, ready for its name', async () => {
  const h = await setup({}, 'en', { address: '6/1/9', scene: null });
  expect(await screen.findByDisplayValue('6/1/9')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText(w.form.name));
  await h.user.click(button(w.cancel));
  expect(screen.queryByDisplayValue('6/1/9')).toBeNull();
  expect(button(w.add)).toBeTruthy();
});

it('lists brought-in devices by room in Dutch, finds one and opens its page', async () => {
  const nl = knxDevicesWords('nl');
  const h = await setup({}, 'nl');
  await h.user.type(await screen.findByRole('searchbox'), 'thermosta');
  const [first] = screen.getAllByRole('article');
  if (!first) throw new Error('Missing thermostat');
  await h.user.click(within(first).getByRole('button', { expanded: false }));
  expect(within(first).getByText(new RegExp(nl.source.imported))).toBeTruthy();
  await h.user.click(within(first).getByRole('button', { name: nl.openDevice }));
  expect(h.openDevice).toHaveBeenCalledWith(first.dataset.knxDevice);
});

it('keeps the screen for lights on a box before 2.53', async () => {
  await setup({ minor: 52 });
  expect(await screen.findByRole('button', { name: knxSetupWords('en').manual })).toBeTruthy();
  expect(screen.queryByRole('button', { name: w.add })).toBeNull();
});
