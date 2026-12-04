import { houseSwitchOffWords } from '@whombat/client/house-switch-off';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HaNeedsSourceRow, HouseHaNeedsPage } from './HouseSwitchOffScreens';

const BURROW = 'thuis';
const SOURCE = 'hsr_ha_thuis';
const w = houseSwitchOffWords('en');

let unmount: (() => Promise<void> | void) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

async function page() {
  const onToast = vi.fn();
  const onRemoved = vi.fn();
  const screen = await renderOnPhone(
    <HouseHaNeedsPage burrow={BURROW} sourceId={SOURCE} onToast={onToast} onRemoved={onRemoved} />,
  );
  unmount = screen.unmount;
  await screen.settle();
  return { screen, onToast, onRemoved };
}

describe('what still needs Home Assistant on the phone', () => {
  it('says how much still needs it on the source’s row', async () => {
    const onOpen = vi.fn();
    const screen = await renderOnPhone(
      <HaNeedsSourceRow burrow={BURROW} sourceId={SOURCE} onOpen={onOpen} />,
    );
    unmount = screen.unmount;
    await screen.settle();
    expect(screen.texts()).toContain(w.still(8));
    await screen
      .buttons()
      .find((b) => b.label === `${w.open}: ${w.title}`)
      ?.press();
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('names each thing with what to do, and leaving one behind takes it off the list', async () => {
    const { screen } = await page();
    const texts = screen.texts();
    for (const name of ['Hanglamp eettafel', 'Tuinverlichting bij zonsondergang', 'Film kijken']) {
      expect(texts).toContain(name);
    }
    // Something Whombat itself uses is changed where it lives: no Leave behind for it.
    const labels = screen.buttons().map((b) => b.label);
    expect(labels).toContain(`${w.leaveBehind}: Spots keuken`);
    expect(labels).not.toContain(`${w.leaveBehind}: Tuinverlichting bij zonsondergang`);

    await screen
      .buttons()
      .find((b) => b.label === `${w.leaveBehind}: Spots keuken`)
      ?.press();
    await screen.settle();
    expect(screen.texts()).not.toContain('Spots keuken');
  });

  it('pauses with the switch, and keeps Remove shut while something needs it', async () => {
    const { screen } = await page();
    const remove = screen.buttons().find((b) => b.label === w.remove.button);
    expect(remove?.disabled).toBe(true);

    const [sw] = screen.all('Switch');
    expect(sw?.props.value).toBe(false);
    await act(async () => {
      sw?.props.onValueChange(true);
    });
    await screen.settle();
    expect(screen.all('Switch')[0]?.props.value).toBe(true);
    expect(screen.texts()).toContain(w.paused);
  });
});
