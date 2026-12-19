/**
 * Your passkey on a Whombat's own page (one-passkey.md): asked at once when the page was opened with `#passkey`, first
 * at sign-in with the address's own passkey beside it, and the setup's passkey step sets it up (the person's own passkey
 * first, a new one when they picked none).
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakePeerId } from '@whombat/client/fake';
import { COMMUNITY_TEXT, PasskeyCancelled, personalPasskeyWords } from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoxEnvironment } from './boxEnv';

const keys = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('./keys', async (original) => ({
  ...(await original<typeof import('./keys')>()),
  loadOrCreateEndpointKey: keys.load,
}));

// A browser with WebAuthn, whose ceremonies the person's touches stand in for.
vi.mock('./passkeyEnv', async (original) => ({
  ...(await original<typeof import('./passkeyEnv')>()),
  webAuthnExists: () => true,
}));
const touch = vi.hoisted(() => ({ personal: vi.fn(), own: vi.fn(), setUp: vi.fn() }));
vi.mock('@whombat/client/managed', async (original) => ({
  ...(await original<typeof import('@whombat/client/managed')>()),
  joinWithPersonalPasskey: touch.personal,
  joinWithBoxPasskey: touch.own,
  setUpPersonalPasskeyHere: touch.setUp,
}));
vi.mock('@whombat/client/managed/boot', async (original) => ({
  ...(await original<typeof import('@whombat/client/managed/boot')>()),
  joinWithPersonalPasskey: touch.personal,
  joinWithBoxPasskey: touch.own,
}));

const { BoxRoot } = await import('./BoxRoot');
const { createFakeWorld, FAKE_OWN_CLAIM_LINK, FAKE_OWN_HOST } = await import('./fake/world');

const P = personalPasskeyWords('en');

afterEach(() => {
  keys.load.mockReset();
  touch.personal.mockReset();
  touch.own.mockReset();
  touch.setUp.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

/** A claimed box at its own address that doesn't know this browser. */
function signInPage() {
  keys.load.mockResolvedValue({ peerId: fakePeerId('chrome-elsewhere'), identity: {} });
  const home: BoxEnvironment = {
    identity: async () => ({ v: 1, appliance: fakePeerId('home'), edition: 'commercial', claimed: true }),
    connector: () => ({ connect: () => new Promise(() => {}) }),
    secure: () => true,
    ownAddress: () => FAKE_OWN_HOST,
  };
  render(<BoxRoot env={home} />);
}

// The page reads `#passkey` once per load: this one goes first.
describe('a page opened with #passkey', () => {
  it('asks for your passkey at once in direct mode, only once, and takes the ask out of the address', async () => {
    window.history.replaceState(null, '', '/?direct=1#passkey');
    touch.personal.mockRejectedValue(new PasskeyCancelled());
    signInPage();
    await vi.waitFor(() => expect(touch.personal).toHaveBeenCalledTimes(1));
    expect(touch.personal.mock.calls[0]?.[0]).toMatchObject({
      appliance: fakePeerId('home'),
      fallback: false,
    });
    expect(window.location.hash).toBe('');
    // Dismissed: no second prompt by itself and no error, the button waits for the person.
    expect(await screen.findByRole('button', { name: P.signIn.use })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(touch.own).not.toHaveBeenCalled();
  });
});

describe('signing in at a Whombat’s own address', () => {
  it('offers your passkey first and the address’s own beside it in emergency direct mode', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/?direct=1');
    touch.personal.mockRejectedValue(new PasskeyCancelled());
    touch.own.mockRejectedValue(new PasskeyCancelled());
    signInPage();
    await user.click(await screen.findByRole('button', { name: P.signIn.use }));
    // Asked for by the person: the address's own passkey after a dismissed prompt is the client's to try.
    expect(touch.personal.mock.calls[0]?.[0]).toMatchObject({
      appliance: fakePeerId('home'),
      fallback: true,
    });
    await user.click(screen.getByRole('button', { name: P.signIn.addressOwn }));
    expect(touch.own).toHaveBeenCalledTimes(1);
  });
});

describe('the setup’s passkey step at the address', () => {
  it('hands off passkey creation to app.whombat.com instead of creating a legacy subdomain passkey', async () => {
    const user = userEvent.setup();
    keys.load.mockResolvedValue({ peerId: fakePeerId('chrome-at-the-address'), identity: {} });
    const world = await createFakeWorld();
    world.faults.ownBox(true);
    window.history.replaceState(
      null,
      '',
      `/c/${FAKE_OWN_CLAIM_LINK}#name=Mara+Visser&email=mara%40burrowhq.example&from=link`,
    );
    render(<BoxRoot env={{ ...world.box(), secure: () => true } as unknown as BoxEnvironment} />);
    await user.type(
      await screen.findByLabelText(COMMUNITY_TEXT.claim.letters),
      world.faults.ownLetters() as string,
    );
    await user.click(screen.getByRole('button', { name: COMMUNITY_TEXT.claim.next }));
    expect(
      await screen.findByRole('button', { name: 'Open in app.whombat.com' }, { timeout: 5_000 }),
    ).toBeTruthy();
    expect(touch.setUp).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: P.setup.later }));
    await vi.waitFor(() => expect(window.location.pathname).toBe('/connect-ai'), { timeout: 5_000 });
  });
});
