/**
 * Your passkey on the phone's Account screen inside a home's pages: with no Whombat open it is set up over the home's
 * own session; once the kept list names the home, one row says what it opens; a phone without passkeys that opens
 * nothing shows nothing.
 */
import { homeBoxName, memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import {
  accountPageWords,
  type PasskeyPlatform,
  type PersonalPasskeyListStore,
  personalPasskeyWords,
} from '@whombat/client/managed';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { HomeAccountPasskeyCard } from './AccountPasskeyPart';
import { type HomeDevice, HomeDeviceContext } from './device';
import { memoryHomeIdentityStore } from './stores';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
// The home's pages bring the phone's navigation and widgets, which a test doesn't load: the session is the fake's.
vi.mock('./scope', () => ({
  connectHomeBox: (_box: string, device: HomeDevice) => device.demo?.app.connection,
}));
// The settings rows bring native parts a test doesn't load: drawn as their words.
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  const words = (...lines: (string | null | undefined)[]) =>
    lines.filter(Boolean).map((line) => createElement(Text, { key: line }, line));
  return {
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, ...words(label), children),
    Row: (p: { title: string; body?: string | null; meta?: string | null; children?: ReactNode }) =>
      createElement(View, null, ...words(p.title, p.body, p.meta), p.children),
  };
});
// The phone keeps the fake's home.
vi.mock('./entries', async () => {
  const { useHomeDevice } = await import('./device');
  return {
    useHomeBoxes: () => {
      const app = useHomeDevice()?.demo?.app;
      return { entries: app ? [app.entry()] : [], refresh: () => {} };
    },
  };
});

const A = accountPageWords('en').passkey;
const P = personalPasskeyWords('en');

/** A phone that keeps one home (the fake's), with passkeys whose kept list names `boxes`, or none at all. */
function phone(boxes: string[] | null) {
  const app = createFakeHomeApp({ as: 'owner' });
  const passkeys =
    boxes === null
      ? null
      : {
          platform: {
            isAvailable: async () => true,
            supportsConditional: async () => false,
            create: vi.fn(),
            get: vi.fn(),
            prf: vi.fn(),
          } as unknown as PasskeyPlatform,
          list: {
            get: () => (boxes.length > 0 ? { record: { appliances: boxes }, places: [] } : null),
            put: vi.fn(),
            unlinked: () => [],
            clear: () => {},
          } as unknown as PersonalPasskeyListStore,
        };
  const device: HomeDevice = {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    appVersion: 'test',
    phoneName: () => 'Phone',
    demo: { app, whombat: { device: 'home-whombat', name: 'Home Whombat' } },
    passkeys,
  };
  return { app, device };
}

let drawn: Awaited<ReturnType<typeof renderOnPhone>> | null = null;
// The home's session is held while the card shows: each test lets go of its own, as leaving the screen does.
afterEach(async () => {
  await drawn?.unmount();
  drawn = null;
});

async function draw(device: HomeDevice, credentialId: string | null = 'cred-1') {
  const control = { yourKey: vi.fn(async () => (credentialId ? { credentialId } : null)) } as never;
  drawn = await renderOnPhone(
    <HomeDeviceContext.Provider value={device}>
      <HomeAccountPasskeyCard control={control} />
    </HomeDeviceContext.Provider>,
  );
  return drawn;
}

describe('your passkey on the Account screen inside a home', () => {
  it('sets it up over the home’s own session when the passkey doesn’t open the home yet', async () => {
    const { device } = phone([]);
    const screen = await draw(device);
    await screen.settle();
    expect(screen.texts()).toContain(A.section);
    expect(screen.texts()).toContain(A.noneHomesPhone);
    const setUp = screen.buttons().find((b) => b.label === P.settings.setUp);
    expect(setUp?.disabled).toBe(false);
  });

  it('offers to make one when the account has none', async () => {
    const { device } = phone([]);
    const screen = await draw(device, null);
    await screen.settle();
    expect(screen.buttons().some((b) => b.label === P.here.make)).toBe(true);
  });

  it('says what it opens once the kept list names the home', async () => {
    const { app, device } = phone([]);
    device.passkeys = phone([app.box]).device.passkeys;
    const screen = await draw(device);
    await screen.settle();
    expect(screen.texts()).toContain(A.opens({ whombats: 0, homes: 1 }));
    expect(screen.buttons().some((b) => b.label === P.settings.setUp)).toBe(false);
  });

  it('says the home doesn’t answer, and can’t set it up then', async () => {
    const { app, device } = phone([]);
    const screen = await draw(device);
    await screen.settle();
    await act(async () => app.setReachable(false));
    await screen.settle();
    expect(screen.texts()).toContain(A.noHome(homeBoxName(app.entry())));
    expect(screen.buttons().find((b) => b.label === P.settings.setUp)?.disabled).toBe(true);
  });

  it('shows nothing on a phone without passkeys that opens no home with one', async () => {
    const { device } = phone(null);
    const screen = await draw(device);
    await screen.settle();
    expect(screen.texts()).not.toContain(A.section);
  });
});
