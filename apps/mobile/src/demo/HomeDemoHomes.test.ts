/**
 * Whombat Home's demo phone has both demo homes and opens each the way the app's pages do: Linden Lane, the made-up home
 * the demo's own connection answers, and Birch Row, the home nobody has set up yet, which the phone claims and keeps in
 * its own list and reaches on the made-up home network. Its first screen lists them, the made-up one first.
 */
import { homeBoxEntries } from '@whombat/client/home-box/v2';
import { type HomeConnectionState, homeAppApi, memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, FAKE_HOME_OWN_HOST } from '@whombat/client/home-box-app/fake';
import { describe, expect, it, vi } from 'vitest';
import { DEMO_FRESH_HOME_NAME, demoFreshHome, demoHomeDevice } from '../fixtures/homeBoxApp';
import type { HomeDevice } from '../homeBoxApp/device';
import { connectHomeBox } from '../homeBoxApp/scope';
import { homeDemoKept } from './HomeDemoHomes';

// The pages' navigation isn't drawn here: only their connection to each home is asked for.
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => ({ navigate: () => {} }) }));

/** The demo phone with Birch Row as a demo build with `EXPO_PUBLIC_WHOMBAT_HOME=new` has it. */
async function phoneWithBothHomes(): Promise<HomeDevice> {
  const linden = demoHomeDevice();
  const own = memoryOwnHomeBoxStore();
  const phone: HomeDevice = { ...linden, own };
  const fresh = demoFreshHome(phone);
  await fresh.claimed;
  return { ...phone, webSocket: fresh.webSocket };
}

/** The connection's first answer: open, or why not. */
function settled(connection: ReturnType<typeof connectHomeBox>): Promise<HomeConnectionState> {
  return new Promise((resolve) => {
    const check = () => {
      const now = connection.state();
      if (now.phase !== 'connecting') resolve(now);
    };
    connection.subscribe(check);
    check();
  });
}

describe('the Home demo’s homes', () => {
  it('lists the made-up home on its own, reached at its own Link’s made-up address', () => {
    const kept = homeDemoKept(demoHomeDevice(), []);
    expect(kept.map((k) => [k.box, k.name, k.handle, k.host])).toEqual([
      [FAKE_HOME_BOX.key, FAKE_HOME_BOX.name, FAKE_HOME_BOX.handle, FAKE_HOME_OWN_HOST],
    ]);
  });

  it('lists Birch Row after the made-up home once the phone claimed it, each once', async () => {
    const phone = await phoneWithBothHomes();
    const kept = homeDemoKept(phone, phone.own.list());
    expect(kept.map((k) => k.name)).toEqual([FAKE_HOME_BOX.name, DEMO_FRESH_HOME_NAME]);
    // A list that has the made-up home already keeps it once.
    expect(homeDemoKept(phone, kept).map((k) => k.box)).toEqual(kept.map((k) => k.box));
    // Without a made-up home only the phone's own are listed.
    expect(homeDemoKept({ demo: null }, phone.own.list()).map((k) => k.name)).toEqual([DEMO_FRESH_HOME_NAME]);
  });

  it('opens both homes the way the app’s pages do, each with its own household', async () => {
    const phone = await phoneWithBothHomes();
    const linden = phone.demo?.app;
    if (!linden) throw new Error('no made-up home');
    const birch = phone.own.list()[0];
    if (!birch) throw new Error('Birch Row was not claimed');
    const entries = homeBoxEntries({ own: phone.own.list(), app: 'phone' });
    const latest = (box: string) => ({
      current: { entry: entries.find((e) => e.box === box) ?? null, locale: 'en' },
    });

    // Linden Lane is the demo's own connection, never a dial.
    expect(connectHomeBox(linden.box, phone, latest(linden.box))).toBe(linden.connection);

    const connection = connectHomeBox(birch.box, phone, latest(birch.box));
    try {
      expect(await settled(connection)).toMatchObject({
        phase: 'open',
        route: 'home_network',
        you: { role: 'owner' },
      });
      const lights = (await homeAppApi(() => connection.session()).call('overview', {})).tiles.lights;
      const lindenLights = (await homeAppApi(() => linden.connection.session()).call('overview', {})).tiles
        .lights;
      // Birch Row has no lamp yet; Linden Lane has its own.
      expect(lights.of).toBe(0);
      expect(lindenLights.of).toBeGreaterThan(0);
    } finally {
      connection.close();
    }
  });
});
