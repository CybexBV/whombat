/**
 * The box's page at its own address (own-address.md): the claim only with the link from
 * the box's screen, the setup's words only on a box set up there, and the hosted list and its link code.
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakePeerId } from '@whombat/client/fake';
import {
  type ApplianceSummary,
  boxSetupText,
  COMMUNITY_TEXT,
  COPY,
  createRegistry,
  ownAddressWords,
  pinnedRecord,
} from '@whombat/client/managed';
import { ConnectError } from '@whombat/client/session';
import { COMMUNITY_APPLIANCE } from '@whombat/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOME_TEXT } from '../i18n/clientWords/managed';
import type { BoxEnvironment } from './boxEnv';

const keys = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('./keys', async (original) => ({
  ...(await original<typeof import('./keys')>()),
  loadOrCreateEndpointKey: keys.load,
}));

// The box's passkey without a browser's WebAuthn: made at once, as a person's touch would.
const boxPasskey = vi.hoisted(() => ({ create: vi.fn(async () => ({ backups: 'saving' })) }));
vi.mock('@whombat/client/managed', async (original) => ({
  ...(await original<typeof import('@whombat/client/managed')>()),
  createBoxPasskey: boxPasskey.create,
}));

const { BoxRoot } = await import('./BoxRoot');
const { createFakeWorld, FAKE_OWN_CLAIM_LINK, FAKE_OWN_HOST } = await import('./fake/world');
const { HomeScreen } = await import('./Home');
const { LinkWhombatScreen } = await import('./LinkWhombat');

const T = ownAddressWords('en');

afterEach(() => {
  keys.load.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

async function ownBoxPage(path: string) {
  keys.load.mockResolvedValue({ peerId: fakePeerId('chrome-at-the-address'), identity: {} });
  const world = await createFakeWorld();
  world.faults.ownBox(true);
  window.history.replaceState(null, '', path);
  // The address is HTTPS: no plain-HTTP warning first.
  const env = { ...world.box(), secure: () => true } as unknown as BoxEnvironment;
  render(<BoxRoot env={env} />);
  return world;
}

describe('an unclaimed box at its own address', () => {
  it('claims only with the claim link from its screen', async () => {
    await ownBoxPage(`/c/${FAKE_OWN_CLAIM_LINK}`);
    expect(await screen.findByRole('heading', { name: T.claim.title })).toBeTruthy();
    // Claim, who you are, the passkey, Set up your AI: four steps at the address; no backups step.
    expect(screen.getByText(boxSetupText('en').stepLabel(0, 4))).toBeTruthy();
    expect(screen.getByText(boxSetupText('en').steps.passkey.t)).toBeTruthy();
    expect(screen.getByText(boxSetupText('en').steps.account.t)).toBeTruthy();
  });

  it('asks for the letters after /c/ when the page has no link, and claims with them', async () => {
    const user = userEvent.setup();
    await ownBoxPage('/');
    const field = await screen.findByLabelText(T.openOnScreen.label);
    expect(screen.queryByRole('heading', { name: T.claim.title })).toBeNull();
    // A wrong link is the box's to refuse: the page says so and asks again.
    await user.type(field, 'bbbbbb');
    await user.click(screen.getByRole('button', { name: T.openOnScreen.next }));
    expect(await screen.findByText(T.openOnScreen.wrong)).toBeTruthy();
    // The whole address pasted works too.
    await user.type(screen.getByLabelText(T.openOnScreen.label), `${FAKE_OWN_HOST}/c/${FAKE_OWN_CLAIM_LINK}`);
    await user.click(screen.getByRole('button', { name: T.openOnScreen.next }));
    expect(await screen.findByRole('heading', { name: T.claim.title })).toBeTruthy();
    expect(window.location.pathname).toBe(`/c/${FAKE_OWN_CLAIM_LINK}`);
  });

  it('from the link page: the name and email sent along claim it with the letters alone, its count goes on, and services’ sign-ins come back to it', async () => {
    const user = userEvent.setup();
    const world = await ownBoxPage(
      `/c/${FAKE_OWN_CLAIM_LINK}#name=Mara+Visser&email=mara%40burrowhq.example&from=link`,
    );
    expect(await screen.findByRole('heading', { name: T.claim.title })).toBeTruthy();
    expect(window.location.hash).toBe('');
    // Link your Whombat was the first step, on the account site; Who are you? isn't asked.
    expect(screen.getByText(boxSetupText('en').stepLabel(1, 4))).toBeTruthy();
    expect(screen.getByText(boxSetupText('en').steps.link.t)).toBeTruthy();
    expect(screen.queryByText(boxSetupText('en').steps.account.t)).toBeNull();
    expect(screen.queryByLabelText(COMMUNITY_TEXT.account.name)).toBeNull();
    await user.type(screen.getByLabelText(COMMUNITY_TEXT.claim.letters), world.faults.ownLetters() as string);
    await user.click(screen.getByRole('button', { name: COMMUNITY_TEXT.claim.next }));
    // On a box subdomain, step 3 hands off passkey setup to app.whombat.com instead of making a legacy subdomain key.
    expect(
      await screen.findByRole('button', { name: 'Open in app.whombat.com' }, { timeout: 5_000 }),
    ).toBeTruthy();
    expect(screen.getByText(boxSetupText('en').stepLabel(2, 4))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Later' }));
    await vi.waitFor(() => expect(window.location.pathname).toBe('/connect-ai'), { timeout: 5_000 });
    expect(boxPasskey.create).not.toHaveBeenCalled();

    // A service's sign-in comes back to the address: the code goes only to the box, out of the address at once, and
    // the page goes where the box says.
    const back = async (url: string) => {
      cleanup();
      window.history.replaceState(null, '', url);
      render(<BoxRoot env={{ ...world.box(), secure: () => true } as unknown as BoxEnvironment} />);
      expect(window.location.search).toBe('');
    };
    // It comes back to Settings' Connections tab, which moves on to the Connections page with the outcome kept: wait
    // for that, so no move is left running when the test ends.
    const connected = (name: string) =>
      vi.waitFor(
        () => {
          expect(window.location.search).toContain(`connected=${name}`);
          expect(window.location.pathname).toBe('/connections');
        },
        { timeout: 5_000 },
      );
    await back('/connect/cloudflare?code=abc123&state=oas_back&iss=https%3A%2F%2Fmcp.cloudflare.com');
    await connected('cloudflare');
    expect(world.faults.oauthFinishes('dev_4WNBX8QA')).toEqual([
      { code: 'abc123', state: 'oas_back', iss: 'https://mcp.cloudflare.com' },
    ]);
    await back(
      '/connect/google?state=oas_google&iss=https%3A%2F%2Faccounts.google.com&code=4%2F0google-code&scope=email',
    );
    await vi.waitFor(
      () =>
        expect(world.faults.googleFinishes('dev_4WNBX8QA')).toEqual([
          { code: '4/0google-code', state: 'oas_google', error: null },
        ]),
      { timeout: 5_000 },
    );
    expect(window.location.pathname).not.toBe('/connect/google');
    await back('/connect/microsoft?code=ms-code&state=oas_ms');
    await connected('microsoft');
    expect(world.faults.microsoftFinishes('dev_4WNBX8QA')).toEqual([
      { code: 'ms-code', state: 'oas_ms', error: null },
    ]);
    expect(screen.queryByRole('heading', { name: 'Nothing lives here' })).toBeNull();
  });

  it('from the link page without a name: the claim asks for the name beside the letters', async () => {
    await ownBoxPage(`/c/${FAKE_OWN_CLAIM_LINK}#email=mara%40burrowhq.example&from=link`);
    expect(await screen.findByRole('heading', { name: T.claim.title })).toBeTruthy();
    const name = screen.getByLabelText(COMMUNITY_TEXT.account.name) as HTMLInputElement;
    expect(name.value).toBe('');
    expect(screen.queryByLabelText(COMMUNITY_TEXT.account.email)).toBeNull();
    expect(
      (screen.getByRole('button', { name: COMMUNITY_TEXT.claim.next }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe('a box with the shared route at its own address (Home today, design §7.5)', () => {
  it('shows the calm app.whombat.com redirect interstitial by default and opens the direct sign-in on emergency bypass', async () => {
    keys.load.mockResolvedValue({ peerId: fakePeerId('chrome-at-home'), identity: {} });
    const home: BoxEnvironment = {
      identity: async () => ({ v: 1, appliance: fakePeerId('home'), edition: 'commercial', claimed: true }),
      connector: () => ({
        connect: () => new Promise(() => {}),
      }),
      secure: () => true,
      ownAddress: () => FAKE_OWN_HOST,
    };
    render(<BoxRoot env={home} />);
    expect(await screen.findByRole('link', { name: 'Open in app.whombat.com' })).toBeTruthy();
    await userEvent.click(screen.getByTestId('subdomain-emergency-direct'));
    expect(await screen.findByRole('button', { name: T.join.use })).toBeTruthy();
    expect(screen.queryByText(T.passkey.words, { exact: false })).toBeNull();
    expect(screen.queryByText(T.hosted.accountPasskeyWords, { exact: false })).toBeNull();
    // The recovery key is a way in too.
    await userEvent.click(screen.getByRole('button', { name: COPY.recover.entry }));
    expect(await screen.findByRole('heading', { name: COPY.recover.title })).toBeTruthy();
  });

  it('skips GET /v1/direct when the browser is already pinned and enrolled', async () => {
    window.history.replaceState(null, '', '/?direct=1');
    const peerId = COMMUNITY_APPLIANCE;
    createRegistry('box').put({
      ...pinnedRecord({ device: peerId, orgId: 'box', name: null, peerId, source: 'box' }),
      enrolled: true,
    });
    keys.load.mockResolvedValue({ peerId: COMMUNITY_APPLIANCE, fingerprint: 'AAAAA-BBBBB', identity: {} });
    const identity = vi.fn(async () => ({
      v: 1 as const,
      appliance: peerId,
      edition: 'commercial' as const,
      claimed: true,
    }));
    const connect = vi.fn(() => new Promise<never>(() => {}));
    const home: BoxEnvironment = {
      identity,
      connector: () => ({ connect }),
      secure: () => true,
      ownAddress: () => FAKE_OWN_HOST,
    };
    render(<BoxRoot env={home} />);
    await vi.waitFor(() => expect(connect).toHaveBeenCalled());
    expect(identity).not.toHaveBeenCalled();
  });

  it('loads the endpoint key in parallel with GET /v1/direct on a first visit', async () => {
    window.history.replaceState(null, '', '/?direct=1');
    const peerId = fakePeerId('home-first');
    let releaseIdentity!: () => void;
    const identityGate = new Promise<void>((r) => {
      releaseIdentity = r;
    });
    keys.load.mockResolvedValue({ peerId: fakePeerId('chrome-first'), identity: {} });
    const home: BoxEnvironment = {
      identity: async () => {
        await identityGate;
        return { v: 1, appliance: peerId, edition: 'commercial', claimed: true };
      },
      connector: () => ({ connect: () => new Promise(() => {}) }),
      secure: () => true,
      ownAddress: () => FAKE_OWN_HOST,
    };
    render(<BoxRoot env={home} />);
    // Key loading starts immediately without waiting for identity() to resolve.
    await vi.waitFor(() => expect(keys.load).toHaveBeenCalledTimes(1));
    releaseIdentity();
    expect(await screen.findByRole('button', { name: T.join.use })).toBeTruthy();
  });

  it('re-checks /v1/direct when Back is clicked on the identity stop screen after a fast-boot mismatch', async () => {
    window.history.replaceState(null, '', '/?direct=1');
    const user = userEvent.setup();
    const peerId = COMMUNITY_APPLIANCE;
    createRegistry('box').put({
      ...pinnedRecord({ device: peerId, orgId: 'box', name: 'Home', peerId, source: 'box' }),
      enrolled: true,
    });
    keys.load.mockResolvedValue({ peerId: COMMUNITY_APPLIANCE, fingerprint: 'AAAAA-BBBBB', identity: {} });
    const identity = vi.fn(async () => ({
      v: 1 as const,
      appliance: fakePeerId('swapped-box'),
      claimed: true,
      edition: 'commercial' as const,
    }));
    const home: BoxEnvironment = {
      identity,
      connector: () => ({
        connect: async () => {
          throw new ConnectError('identity_mismatch', 'This isn’t the appliance on the claim card.');
        },
      }),
      secure: () => true,
      ownAddress: () => FAKE_OWN_HOST,
    };
    render(<BoxRoot env={home} />);
    const back = await screen.findByRole('button', { name: COPY.connection.back });
    expect(identity).not.toHaveBeenCalled();
    await user.click(back);
    await vi.waitFor(() => expect(identity).toHaveBeenCalledTimes(1));
  });

  it('does not remount ApplianceApp or re-dial while /v1/direct is pending after not_enrolled', async () => {
    window.history.replaceState(null, '', '/?direct=1');
    const peerId = COMMUNITY_APPLIANCE;
    createRegistry('box').put({
      ...pinnedRecord({ device: peerId, orgId: 'box', name: 'Home', peerId, source: 'box' }),
      enrolled: true,
    });
    keys.load.mockResolvedValue({ peerId: COMMUNITY_APPLIANCE, fingerprint: 'AAAAA-BBBBB', identity: {} });
    let releaseIdentity!: () => void;
    const identityGate = new Promise<void>((r) => {
      releaseIdentity = r;
    });
    const identity = vi.fn(async () => {
      await identityGate;
      return { v: 1 as const, appliance: peerId, claimed: true, edition: 'commercial' as const };
    });
    let mounts = 0;
    const home: BoxEnvironment = {
      identity,
      connector: () => {
        mounts += 1;
        return {
          connect: async () => {
            throw new ConnectError('not_enrolled', 'Not enrolled.');
          },
        };
      },
      secure: () => true,
      ownAddress: () => FAKE_OWN_HOST,
    };
    render(<BoxRoot env={home} />);
    await vi.waitFor(() => expect(identity).toHaveBeenCalledTimes(1));
    // Must stay in loading phase without remounting ApplianceApp for a second setup while identity() is pending.
    expect(mounts).toBe(1);
    releaseIdentity();
  });
});

describe('the account’s list and its link code', () => {
  const whombat = (over: Partial<ApplianceSummary>): ApplianceSummary => ({
    device: 'dev_4WNBX8QA',
    orgId: 'org_burrowhq',
    name: 'Home',
    state: 'claimed',
    contentPeerId: fakePeerId('home'),
    lastSeenAt: Math.floor(Date.now() / 1000),
    revocationsPending: 0,
    ...over,
  });
  const session = {
    account: { accountId: 'acc_mara', email: 'mara@burrowhq.example', name: 'Mara' },
    orgs: [{ orgId: 'org_burrowhq', name: 'Burrow HQ' }],
  };

  it('shows a Whombat set up at its own address without its address, with nothing to open', () => {
    const noLink = {
      plan: {
        state: 'none' as const,
        trialEndsAt: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        trialAvailable: false,
        boxes: 0,
      },
      boxes: [],
    };
    render(
      <HomeScreen
        session={session}
        account={noLink}
        hosted={[whombat({ ownAddress: true }), whombat({ device: 'dev_7KQ2M4XD', name: 'Studio' })]}
        lastOpened={null}
        onRetry={vi.fn()}
        onOpen={vi.fn()}
        onRemove={vi.fn(async () => null)}
        onAdd={vi.fn()}
        onAccount={vi.fn()}
        onPhone={vi.fn()}
        onSignOut={vi.fn()}
      />,
    );
    const own = document.querySelector('[data-whombat="dev_4WNBX8QA"]') as HTMLElement;
    const other = document.querySelector('[data-whombat="dev_7KQ2M4XD"]') as HTMLElement;
    expect(within(own).queryByText(/whombat\.app/)).toBeNull();
    expect(within(own).queryByRole('button')).toBeNull();
    expect(
      within(other).getByRole('button', { name: HOME_TEXT.device('browser').letInName('Studio') }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: new RegExp(`^${HOME_TEXT.add}`) })).toBeTruthy();
  });

  it('shows the code once the terms are agreed, with its countdown and without retired account-passkey setup', async () => {
    const user = userEvent.setup();
    const createWhombatLink = vi.fn(async () => ({ code: 'ABCD-EFGH', expiresAt: '2026-11-18T12:10:00Z' }));
    render(
      <LinkWhombatScreen
        control={{ createWhombatLink, passkeyRegisterOptions: vi.fn(), passkeyRegisterVerify: vi.fn() }}
        orgId="org_burrowhq"
        platform={{ create: vi.fn() }}
        onBack={vi.fn()}
        now={() => Date.parse('2026-11-18T12:00:01Z')}
      />,
    );
    const make = screen.getByRole('button', { name: T.hosted.linkEntry });
    expect((make as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole('checkbox'));
    await user.click(make);
    expect((await screen.findByTestId('whombat-link-code')).textContent).toBe('ABCD-EFGH');
    expect(screen.getByText(T.hosted.left('9:59'))).toBeTruthy();
    expect(createWhombatLink).toHaveBeenCalledWith('org_burrowhq', { version: expect.any(String) });
    expect(document.querySelector('[data-account-passkey]')).toBeNull();
  });
});
