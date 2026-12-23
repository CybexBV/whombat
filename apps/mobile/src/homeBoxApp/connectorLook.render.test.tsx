/** What a connector looks like at large text, and that its page's top stays readable in every maker's colour. */
import { connectorLogo } from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { contrastRatio, MIN_TEXT_CONTRAST, nativeThemes } from '@whombat/tokens';
import { afterEach, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { mixColor } from '../ui/HomeMark';
import { StepBar, WASH } from './connectorLook';

const text = vi.hoisted(() => ({ large: false }));
vi.mock('../ui/largeText', () => ({ useLargeText: () => text.large }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
afterEach(() => {
  text.large = false;
});

const steps = [{ label: 'Find it' }, { label: 'Make a key' }, { label: 'Choose cameras' }];

it('names every step, and with large text only the one the person is at', async () => {
  const small = await renderOnPhone(<StepBar steps={steps} at={1} />);
  expect(small.texts()).toEqual(['1. Find it', '2. Make a key', '3. Choose cameras']);
  await small.unmount();
  text.large = true;
  const large = await renderOnPhone(<StepBar steps={steps} at={1} />);
  expect(large.texts()).toEqual(['Step 2 of 3: Make a key']);
  await large.unmount();
});

it.each(['light', 'dark'] as const)(
  'reads on the strongest part of every maker’s colour (%s)',
  async (name) => {
    const { ink, ink2, sf, brand, warnText } = nativeThemes[name].colors as never as Record<string, string>;
    const { families } = await createFakeHomeApp({ as: 'owner' }).session.call('connectors.directory', {});
    expect(families.length).toBeGreaterThan(20);
    for (const family of families) {
      const wash = mixColor(connectorLogo(family).color ?? (brand as string), sf as string, WASH);
      expect(contrastRatio(ink2 as string, wash), family.id).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    }
    const chip = mixColor(ink as string, sf as string, 0.07);
    for (const color of [ink2, warnText])
      expect(contrastRatio(color as string, chip)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  },
);
