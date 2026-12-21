import { HOME_PLACES_MINOR } from '@whombat/client/home-box-app';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type HomeDevice, HomeDeviceContext } from '../homeBoxApp/device';
import type { HomeBoxHere } from '../homeBoxApp/here';
import { PHONE_PLACES_EN as words } from '../i18n/messages/phonePlaces';
import { renderOnPhone } from '../test/render';
import { PhonePlacesControl } from './PhonePlacesControl';

const phone = vi.hoisted(() => ({
  files: new Map<string, string>(),
  nav: { isFocused: () => true },
  ask: vi.fn(async () => 'while_using'),
  app: {
    reviewSession: () => () => true,
    call: vi.fn(async (name: string) =>
      name === 'presence'
        ? { places: true, sharing: false }
        : {
            places: [{ id: 'home', name: 'Home', icon: 'home', radiusM: 150, latitude: 52, longitude: 5 }],
            source: 'none',
            settings: { sharing: false, device: false, history: false },
            revision: 1,
          },
    ),
  },
}));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => phone.nav }));
vi.mock('../homeBoxApp/appSensorsHere', () => ({ useAppInFront: () => true }));
vi.mock('../managed/expoStores', () => ({
  documentTextFile: (file: string) => ({
    read: () => phone.files.get(file) ?? null,
    write: (value: string) => phone.files.set(file, value),
  }),
}));
vi.mock('./phone', () => ({ askHomeLocation: phone.ask }));
vi.mock('./runtime', () => ({ homeGeofence: () => ({}) }));

const device = {
  demo: null,
  own: { list: () => [{ box: 'box_birch', joined: '2026-01-01' }] },
} as unknown as HomeDevice;
async function draw(minor = HOME_PLACES_MINOR) {
  const here = {
    box: 'box_birch',
    name: 'Birch',
    state: { phase: 'open', api: { major: 2, minor }, you: { person: 'me' } },
    app: phone.app,
  } as unknown as HomeBoxHere;
  const screen = await renderOnPhone(
    <HomeDeviceContext.Provider value={device}>
      <PhonePlacesControl setup here={here} />
    </HomeDeviceContext.Provider>,
    { locale: 'en' },
  );
  await screen.settle();
  return screen;
}

beforeEach(() => {
  phone.files.clear();
  phone.ask.mockClear();
  phone.app.call.mockClear();
});
describe('the recommended phone setup', () => {
  it('leaves older boxes alone', async () => {
    const page = await draw(HOME_PLACES_MINOR - 1);
    expect(phone.app.call).not.toHaveBeenCalled();
    await page.unmount();
  });
  it('does not ask for permission before Continue and remembers Not now', async () => {
    const page = await draw();
    const skip = page.buttons().find((b) => b.label === words['phonePlaces.skip']);
    expect(skip).toBeDefined();
    await skip?.press();
    await page.unmount();
    const again = await draw();
    expect(again.texts()).not.toContain(words['phonePlaces.choice']);
    expect(phone.ask).not.toHaveBeenCalled();
    expect(phone.files.get('whombat-home-places-box_birch.txt')).toBe('2026-01-01');
    await again.unmount();
  });
  it('explains background access and leaves sharing off after denial', async () => {
    const page = await draw();
    await page
      .buttons()
      .find((b) => b.label === words['phonePlaces.next'])
      ?.press();
    await vi.waitFor(() => expect(phone.ask).toHaveBeenCalledTimes(1));
    await page.settle();
    expect(page.texts()).toContain(words['phonePlaces.denied']);
    expect(
      phone.app.call.mock.calls.every(([name]) => name === 'presence' || name === 'presence.places'),
    ).toBe(true);
    await page.unmount();
  });
});
