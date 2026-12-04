import { houseEnergyPicksWords } from '@whombat/client/house-history';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { EnergyPicksSettingsRow, HouseEnergyPicksPage } from './HouseEnergyPicksScreens';
import { type HeaderSave, SettingsPageContext } from './settingsGuard';

const BURROW = 'thuis';
const words = houseEnergyPicksWords('en');

let unmount: (() => Promise<void> | void) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

async function flush(screen: Awaited<ReturnType<typeof renderOnPhone>>, pred: () => boolean) {
  for (let i = 0; i < 40; i++) {
    if (pred()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`Condition not reached; texts:\n${screen.texts().join('\n')}`);
}

describe('Energy meters picker on the phone', () => {
  it('renders the House settings row with the seeded meter count', async () => {
    const onOpen = vi.fn();
    const screen = await renderOnPhone(<EnergyPicksSettingsRow burrow={BURROW} onOpen={onOpen} />);
    unmount = screen.unmount;
    await flush(screen, () => screen.texts().some((t) => t.includes('From Home Assistant')));
    expect(screen.texts().join('\n')).toContain(words.title);
    const changeBtn = screen.buttons().find((b) => b.label.includes(words.row.change));
    expect(changeBtn).toBeDefined();
    await changeBtn?.press();
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('picks a meter, saves through the header action, and resets to suggestions', async () => {
    const onToast = vi.fn();
    const headerSave: { current: HeaderSave | null } = { current: null };
    const frame = {
      unsaved: { current: false },
      setHeaderSave: (next: HeaderSave | null) => {
        headerSave.current = next;
      },
    };
    const screen = await renderOnPhone(
      <SettingsPageContext.Provider value={frame}>
        <HouseEnergyPicksPage burrow={BURROW} onToast={onToast} />
      </SettingsPageContext.Provider>,
    );
    unmount = screen.unmount;

    await flush(screen, () => screen.texts().includes(words.source.ha_seed.title));
    await flush(screen, () => screen.texts().some((t) => t.includes('Slimme meter')));

    // Switch to Devices role.
    const devicesBtn = screen.buttons().find((b) => b.label.startsWith(words.roles.device.label));
    expect(devicesBtn).toBeDefined();
    await devicesBtn?.press();

    // Toggle Vaatwasser on.
    const switches = screen.all('Switch');
    const dishwasherSwitch = switches.find((s) =>
      String(s.props.accessibilityLabel ?? '').includes('Vaatwasser'),
    );
    expect(dishwasherSwitch).toBeDefined();
    expect(dishwasherSwitch?.props.value).toBe(false);
    await act(async () => {
      dishwasherSwitch?.props.onValueChange(true);
    });
    expect(frame.unsaved.current).toBe(true);
    expect(headerSave.current).not.toBeNull();
    expect(headerSave.current?.disabled).toBe(false);

    // Save via header action.
    await act(async () => {
      headerSave.current?.onPress();
    });
    await flush(screen, () => screen.texts().includes(words.source.owner.title));
    expect(onToast).toHaveBeenCalledWith(words.saved);

    // Reset to suggestions.
    const resetBtn = screen.buttons().find((b) => b.label === words.reset);
    expect(resetBtn).toBeDefined();
    await resetBtn?.press();
    await flush(screen, () => screen.texts().includes(words.source.ha_seed.title));
    expect(onToast).toHaveBeenCalledWith(words.resetDoneHa);
  });
});
