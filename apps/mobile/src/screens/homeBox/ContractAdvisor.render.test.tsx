import { contractAdvisorWords } from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { useHomeEnergyContract } from '@whombat/client/home-box-app/react';
import { expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { EnergyContractSettings } from './EnergyContractSettings';

vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
it('lets a Dutch admin explore extra battery and EV assumptions and leave without saving', async () => {
  const { session } = createFakeHomeApp({ now: () => new Date('2026-12-21T11:00:00Z'), as: 'admin' });
  const w = contractAdvisorWords('nl');
  const read = vi.spyOn(session, 'call');
  function Settings() {
    const state = useHomeEnergyContract(session, {
      box: 'a',
      version: { major: 2, minor: 67 },
      connected: true,
      role: 'admin',
      locale: 'nl',
      today: '2026-12-21',
    });
    return (
      <EnergyContractSettings
        state={state}
        o={{ locale: 'nl', timeZone: 'Europe/Amsterdam' }}
        openFixed={() => {}}
      />
    );
  }
  const phone = await renderOnPhone(<Settings />, { locale: 'nl' });
  const press = async (label: string) => {
    const button = phone.buttons().find((b) => b.label === label);
    if (!button) throw new Error(label);
    await button.press();
  };
  try {
    await phone.settle();
    await press(w.title);
    await press(w.battery);
    await press(w.ev);
    expect(phone.texts().join(' ')).toContain(w.efficiency);
    expect(phone.texts().join(' ')).toContain(w.daily);
    await press(w.close);
    expect(phone.texts()).not.toContain(w.question);
    expect(read.mock.calls.every(([call]) => !call.endsWith('.set') && call !== 'energy.advisor')).toBe(true);
  } finally {
    await phone.unmount();
  }
});
