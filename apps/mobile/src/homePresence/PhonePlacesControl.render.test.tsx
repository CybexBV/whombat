import { HOME_PLACES_MINOR, writeGeofenceTargets } from '@whombat/client/home-box-app';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type HomeDevice, HomeDeviceContext } from '../homeBoxApp/device';
import type { HomeBoxHere } from '../homeBoxApp/here';
import { PHONE_PLACES_EN as words } from '../i18n/messages/phonePlaces';
import { renderOnPhone } from '../test/render';
import { HOME_GEOFENCE_FILE } from './file';
import { PhonePlacesControl } from './PhonePlacesControl';

const phone = vi.hoisted(() => ({
  files: new Map<string, string>(),
  nav: { isFocused: () => true },
  ask: vi.fn(async () => 'while_using'),
  source: 'none',
  settings: { sharing: false, device: false, history: false } as Record<string, boolean>,
  engine: {
    targets: vi.fn(async (): Promise<unknown[]> => []),
    startPlaces: vi.fn(async (_box: string, _plan: { arrival?: boolean }) => {}),
    stop: vi.fn(async () => {}),
    overflow: vi.fn(async () => 0),
  },
  app: {
    reviewSession: () => () => true,
    call: vi.fn(async (name: string) =>
      name === 'presence'
        ? { places: true, sharing: false }
        : {
            places: [{ id: 'home', name: 'Home', icon: 'home', radiusM: 150, latitude: 52, longitude: 5 }],
            source: phone.source,
            settings: phone.settings,
            revision: 1,
            people: [],
            visits: [],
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
vi.mock('./phone', () => ({ askHomeLocation: phone.ask, homeLocationAccess: async () => 'always' }));
vi.mock('./runtime', () => ({ homeGeofence: () => phone.engine }));

const device = {
  demo: null,
  own: { list: () => [{ box: 'box_birch', joined: '2026-01-01' }] },
} as unknown as HomeDevice;
async function draw(minor = HOME_PLACES_MINOR) {
  const screen = await renderOnPhone(control({ minor, setup: true }), { locale: 'en' });
  await screen.settle();
  return screen;
}
function control({
  minor = HOME_PLACES_MINOR,
  ...props
}: {
  minor?: number;
  setup?: boolean;
  arrival?: boolean;
}) {
  const here = {
    box: 'box_birch',
    name: 'Birch',
    state: { phase: 'open', api: { major: 2, minor }, you: { person: 'me' } },
    app: phone.app,
  } as unknown as HomeBoxHere;
  return (
    <HomeDeviceContext.Provider value={device}>
      <PhonePlacesControl {...props} here={here} />
    </HomeDeviceContext.Provider>
  );
}

beforeEach(() => {
  phone.files.clear();
  phone.ask.mockClear();
  phone.app.call.mockClear();
  phone.source = 'none';
  phone.settings = { sharing: false, device: false, history: false };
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

describe('almost home on the phone that shares the place', () => {
  it('reaches the watch as soon as the switch in the sheet changes, and says what is sent', async () => {
    const circle = { id: 'home', latitude: 52, longitude: 5, radiusM: 150 };
    const target = {
      box: 'box_birch',
      centre: { latitude: 52, longitude: 5 },
      radiusM: 150,
      seen: null,
      sent: null,
      places: {
        person: 'me',
        joined: '2026-01-01',
        revision: 1,
        circles: [circle],
        seen: null,
        sent: null,
      },
    };
    const body = (key: 'phonePlaces.body' | 'phonePlaces.bodyArrival') =>
      words[key].replaceAll('{home}', 'Birch');
    phone.files.set(HOME_GEOFENCE_FILE, writeGeofenceTargets([target]));
    phone.engine.targets.mockResolvedValue([target]);
    phone.source = 'this';
    phone.settings = { sharing: true, device: false, history: false, arrival: false };
    const page = await renderOnPhone(control({ arrival: false }), { locale: 'en' });
    await page.settle();
    expect(phone.engine.startPlaces).not.toHaveBeenCalled();
    expect(page.texts()).toContain(body('phonePlaces.body'));
    phone.settings = { ...phone.settings, arrival: true };
    await page.rerender(control({ arrival: true }));
    await vi.waitFor(() => expect(phone.engine.startPlaces).toHaveBeenCalledTimes(1));
    expect(phone.engine.startPlaces.mock.lastCall?.[1].arrival).toBe(true);
    await page.settle();
    expect(page.texts()).toContain(body('phonePlaces.bodyArrival'));
    expect(phone.engine.stop).not.toHaveBeenCalled();
    await page.unmount();
  });
});
