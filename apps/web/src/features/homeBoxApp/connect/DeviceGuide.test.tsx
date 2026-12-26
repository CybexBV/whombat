import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { HomeBoxHere } from '../context';
import { DeviceGuide } from './DeviceGuide';

it('walks from the secondary route to the writer without sending a command', async () => {
  const call = vi.fn(async (name: string, { device }: { device: string }) => {
    switch (name) {
      case 'devices.guide':
        return device === 'bridge'
          ? {
              device,
              protocol: 'hue',
              controls: [],
              matches: [
                { name: 'Desk', device: 'direct', protocol: 'zigbee', writes: true, evidence: 'radio' },
              ],
            }
          : {
              device,
              protocol: 'zigbee',
              controls: [{ action: 'power', value: 'direct.on' }],
              matches: [],
              light: 'direct.on',
            };
      case 'device':
        return { device: { id: device, name: 'Light', kind: 'light' } };
      case 'overview':
        return { floors: [] };
      default:
        return {};
    }
  });
  const here = {
    box: 'linden',
    role: 'owner',
    app: { call },
    state: { phase: 'open', route: 'home_network', api: { major: 2, minor: 67 }, you: { role: 'owner' } },
  } as unknown as HomeBoxHere;
  const view = render(<DeviceGuide here={here} device="bridge" locale="en" auto />);
  const choice = await screen.findByRole('button', { name: /Desk.*Zigbee/ });
  expect(screen.queryByRole('button', { name: /19:00/ })).toBeNull();
  fireEvent.click(choice);
  expect(await screen.findByRole('button', { name: /19:00/ })).toBeTruthy();
  expect(
    call.mock.calls.every(([name]) => ['device', 'devices.guide', 'overview', 'pause'].includes(name)),
  ).toBe(true);
  view.rerender(<DeviceGuide here={{ ...here, role: 'member' }} device="bridge" locale="en" auto />);
  expect(screen.queryByRole('button')).toBeNull();
});
it('waits for a tap after losing a reply and drops its retry on disconnect', async () => {
  const call = vi.fn(async () => {
    throw Error('unreachable');
  });
  const here = {
    box: 'linden',
    role: 'owner',
    app: { call },
    state: { phase: 'open', route: 'home_network', api: { major: 2, minor: 67 }, you: { role: 'owner' } },
  } as unknown as HomeBoxHere;
  const view = render(<DeviceGuide here={here} device="bridge" auto />);
  const retry = await screen.findByRole('button', { name: 'Check again' });
  expect(call).toHaveBeenCalledTimes(4);
  fireEvent.click(retry);
  await screen.findByRole('button', { name: 'Check again' });
  expect(call).toHaveBeenCalledTimes(8);
  view.rerender(<DeviceGuide here={{ ...here, state: { phase: 'connecting' } }} device="bridge" auto />);
  expect(screen.queryByRole('button')).toBeNull();
});
