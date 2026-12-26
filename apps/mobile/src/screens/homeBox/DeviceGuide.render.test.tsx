import { expect, it, vi } from 'vitest';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { DeviceGuide } from './DeviceGuide';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));

it('offers the suggested room on a local phone and waits for its owner to tap', async () => {
  const call = vi.fn(async (name: string) => {
    switch (name) {
      case 'devices.guide':
        return {
          device: 'lamp',
          room: 'den',
          protocol: 'matter',
          controls: [{ action: 'power', value: 'lamp.on' }],
          matches: [],
          light: 'lamp.on',
        };
      case 'device':
        return { device: { id: 'lamp', name: 'Den', kind: 'light' } };
      case 'overview':
        return { floors: [{ rooms: [{ id: 'den', name: 'Werkkamer' }] }] };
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
  const screen = await renderOnPhone(<DeviceGuide here={here} device="lamp" locale="nl" auto />);
  try {
    await screen.settle();
    expect(screen.texts().join(' ')).toContain('Aan en uit');
    expect(call).not.toHaveBeenCalledWith('devices.update', expect.anything());
    const choice = screen.buttons().find((b) => b.label.includes('Werkkamer'));
    expect(choice?.label).toContain('Voorgesteld');
    await choice?.press();
    expect(call).toHaveBeenCalledWith('devices.update', { device: 'lamp', room: 'den' });
  } finally {
    await screen.unmount();
  }
});
