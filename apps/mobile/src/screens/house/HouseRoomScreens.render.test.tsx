/**
 * A room screen's doors, whole-house scenes and calendar in House settings on the phone: picked with chips that are
 * real buttons, saved with the screen, and said in its row.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HouseRoomScreenPage, HouseRoomScreensSection } from './HouseRoomScreens';

const BURROW = 'thuis';

let unmount: (() => Promise<void> | void) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

describe('a room screen’s picks on the phone', () => {
  it('puts a gate, a whole-house scene and a calendar on the Keuken screen, and its row says so', async () => {
    const onDone = vi.fn();
    const onToast = vi.fn();
    const screen = await renderOnPhone(
      <HouseRoomScreenPage
        burrow={BURROW}
        locale="en"
        page={{ kind: 'change', screenId: 'hrs_fixture_keuken' }}
        rooms={[]}
        onDone={onDone}
        onToast={onToast}
      />,
      { house: 'seeded', open: true },
    );
    unmount = screen.unmount;
    await screen.settle();

    const button = (label: string) => {
      const found = screen.buttons().find((b) => b.label === label);
      if (!found)
        throw new Error(
          `no button ${label}: ${screen
            .buttons()
            .map((b) => b.label)
            .join(', ')}`,
        );
      return found;
    };
    expect(screen.texts()).toContain('Doors and gates');
    await button('Show Poort on this screen').press();
    await button('Show Goedenavond on this screen').press();
    await screen.settle();
    await button('Family · sam@example.com').press();
    await button('Save').press();
    await screen.settle();
    expect(onToast).toHaveBeenCalledWith('Keuken is saved.');
    expect(onDone).toHaveBeenCalled();

    await screen.rerender(<HouseRoomScreensSection burrow={BURROW} locale="en" onOpen={() => {}} />);
    await screen.settle();
    expect(screen.texts().some((t) => t.includes('1 door') && t.includes('Family calendar'))).toBe(true);
  });

  it('says every chip in Dutch, as a labelled button that can be pressed', async () => {
    const screen = await renderOnPhone(
      <HouseRoomScreenPage
        burrow={BURROW}
        locale="nl"
        page={{ kind: 'change', screenId: 'hrs_fixture_keuken' }}
        rooms={[]}
        onDone={() => {}}
        onToast={() => {}}
      />,
      { house: 'seeded', open: true },
    );
    unmount = screen.unmount;
    await screen.settle();
    const chips = screen.buttons().filter((b) => b.label.endsWith('op dit scherm laten zien'));
    expect(chips.length).toBeGreaterThan(0);
    expect(chips.every((b) => !b.disabled)).toBe(true);
    expect(screen.texts()).toContain('Deuren en poorten');
  });
});
