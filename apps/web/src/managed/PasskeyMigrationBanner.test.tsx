/**
 * The move to one passkey in the shell's notice slot, as the person meets it: on a Whombat's older own address and
 * inside app.whombat.com, for its person and for an invited member (their own passkey only), and the smaller passkey
 * prompts waiting while it shows.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ACCOUNT_SITE_URL, personalPasskeyWords } from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedContext } from '../app/services';

const ME = 'acct_me';
const PEER = '12D3KooWExampleHomePeer';

const ops = vi.hoisted(() => ({
  passkeysList: vi.fn(),
  backupStatus: vi.fn(),
  endpointsList: vi.fn(),
  linkCreate: vi.fn(),
}));
vi.mock('@whombat/client/session', async (original) => {
  const real = await original<typeof import('@whombat/client/session')>();
  return { ...real, sessionOps: { ...real.sessionOps, ...ops } };
});

const services = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../app/providers', () => ({ useAppServices: () => services.current }));

// A browser that can make the one passkey here; the setup only records what it was asked.
const setup = vi.hoisted(() => ({
  input: null as null | {
    member?: boolean;
    armBackups?: boolean;
    appliance?: string;
    control?: unknown;
    onDone?: () => void;
  },
  way: 'link' as 'link' | 'make',
  run: vi.fn(async () => true),
  again: vi.fn(),
  makeNew: vi.fn(),
}));
vi.mock('./personalPasskey', () => ({
  canCreatePersonalPasskeyHere: () => true,
  usePersonalPasskeySetup: (input: typeof setup.input) => {
    setup.input = input;
    return {
      way: setup.way,
      busy: false,
      problem: null,
      prompt: null,
      run: setup.run,
      again: setup.again,
      makeNew: setup.makeNew,
    };
  },
}));
vi.mock('./backupPasskey', () => ({ useBackupPasskeyTap: () => null, useDeliverBackupKey: () => {} }));

const { PasskeyNotices } = await import('./PasskeyNotices');
const { openInAppTarget, passkeyBannerMode } = await import('./PasskeyMigrationBanner');

const B = unifiedWords('en').passkeyBanner;
const S = personalPasskeyWords('en').setup;

const session = {
  state: () => ({ status: 'open', info: { account: { id: ME }, protocol: { minor: 200 } } }),
} as never;

/** A passkey on this Whombat: the unified one, an older per-Whombat one, or an older shared `whombat.app` one. */
function key(id: string, rpId: string | null, accountId = ME) {
  return {
    id,
    name: id,
    accountId,
    personName: 'Mara',
    createdAt: '2026-11-01T10:00:00Z',
    lastUsedAt: null,
    rpId,
  };
}
const UNIFIED = key('cred_uni', 'app.whombat.com');
const OLD_BOX = key('cred_old_box', 'home.whombat.app');
const NO_BACKUP = { status: null, summary: {} };

function control(opts: { yourKey?: unknown; passkeys?: unknown[] } = {}) {
  return {
    yourKey: vi.fn(async () => opts.yourKey ?? null),
    passkeys: vi.fn(async () => opts.passkeys ?? []),
    kitEnvelopes: vi.fn(async () => []),
  };
}

function managedAt(place: 'legacy' | 'unified', extra: Partial<ManagedContext> = {}): ManagedContext {
  return {
    applianceId: 'dev_home',
    applianceName: 'Home',
    deviceFingerprint: 'fp',
    appliancePeerId: PEER,
    applianceFingerprint: 'afp',
    kitPending: false,
    devicePeerId: '12D3KooWExampleBrowser',
    signOut: vi.fn(),
    switchAppliance: vi.fn(),
    ...(place === 'legacy' && {
      page: { kind: 'box' as const, secure: true, atAddress: true, host: 'home.whombat.app' },
    }),
    ...extra,
  };
}

function show(
  managed: ManagedContext,
  { member = false, mine = [] as unknown[], backup = NO_BACKUP as unknown } = {},
) {
  ops.passkeysList.mockResolvedValue({ passkeys: mine });
  ops.backupStatus.mockResolvedValue(backup);
  ops.endpointsList.mockResolvedValue({ endpoints: [] });
  services.current = { session, managed };
  return render(<PasskeyNotices onSettings={false} member={member} />);
}

/** Lets every read the notices started settle. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

afterEach(() => {
  vi.clearAllMocks();
  setup.way = 'link';
  setup.input = null;
  sessionStorage.clear();
  localStorage.clear();
});

describe('on a Whombat’s older own address', () => {
  it('sends its person with older passkeys to the switch at app.whombat.com, and holds the smaller prompt', async () => {
    show(managedAt('legacy'), { mine: [OLD_BOX] });
    const banner = await screen.findByTestId('passkey-migration-banner');
    expect(banner.dataset.mode).toBe('legacyMigrate');
    expect(banner.textContent).toContain('home.whombat.app');
    const cta = screen.getByRole('link', { name: B.legacyAction });
    expect(cta.getAttribute('href')).toBe(`${ACCOUNT_SITE_URL}/migrate`);
    await settle();
    expect(screen.queryByTestId('personal-passkey-nudge')).toBeNull();
  });

  it('offers this Whombat in app.whombat.com once its person switched, and to a member with a passkey there', async () => {
    const { unmount } = show(managedAt('legacy'), { mine: [UNIFIED] });
    expect((await screen.findByTestId('passkey-migration-banner')).dataset.mode).toBe('legacyMove');
    expect(screen.getByRole('button', { name: B.moveAction })).toBeTruthy();
    unmount();
    ops.backupStatus.mockClear();

    show(managedAt('legacy'), { member: true, mine: [OLD_BOX, UNIFIED] });
    expect((await screen.findByTestId('passkey-migration-banner')).dataset.mode).toBe('legacyMove');
    // Backups are the person's: a member's line never reads them.
    expect(ops.backupStatus).not.toHaveBeenCalled();
  });

  it('sends a member whose passkeys are older ones to app.whombat.com to make theirs', async () => {
    show(managedAt('legacy'), { member: true, mine: [OLD_BOX] });
    const banner = await screen.findByTestId('passkey-migration-banner');
    expect(banner.dataset.mode).toBe('memberMove');
    expect(banner.textContent).toContain('home.whombat.app');
    expect(screen.getByRole('button', { name: B.memberMoveAction })).toBeTruthy();
    expect(screen.queryByRole('link', { name: B.legacyAction })).toBeNull();
    expect(ops.backupStatus).not.toHaveBeenCalled();
  });

  it('opens app.whombat.com at this Whombat when the box makes no device link', async () => {
    ops.linkCreate.mockRejectedValue(new Error('refused'));
    await expect(openInAppTarget(session, 'home.whombat.app', PEER)).resolves.toBe(
      `${ACCOUNT_SITE_URL}/?open=home.whombat.app#peer=${PEER}`,
    );
  });
});

describe('inside app.whombat.com', () => {
  it('asks its person with older passkeys to switch, the button opens the switch, and the prompts wait', async () => {
    const onMigrate = vi.fn();
    show(managedAt('unified', { control: control() as never, onMigrate }), { mine: [OLD_BOX] });
    const banner = await screen.findByTestId('passkey-migration-banner');
    expect(banner.dataset.mode).toBe('switch');
    expect(banner.textContent).toContain(B.switchTitle);
    await userEvent.click(screen.getByRole('button', { name: B.switchAction }));
    expect(onMigrate).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('personal-passkey-nudge')).toBeNull();
  });

  it('welcomes a person with no passkey anywhere yet instead of speaking of older ones', async () => {
    show(managedAt('unified', { control: control() as never, onMigrate: vi.fn() }));
    const banner = await screen.findByTestId('passkey-migration-banner');
    expect(banner.dataset.mode).toBe('setup');
    expect(banner.textContent).toContain(B.setupBody);
    expect(banner.textContent).not.toContain(B.switchTitle);
    expect(screen.getByRole('button', { name: B.setupAction })).toBeTruthy();
  });

  it('asks to finish when the one passkey is here but its backups aren’t checked with it yet', async () => {
    const yourKey = { credentialId: UNIFIED.id, rpId: 'app.whombat.com', createdAt: '2026-11-01T10:00:00Z' };
    const backup = {
      status: { destination: { configured: true, kind: 's3' } },
      summary: { bringBack: { state: 'ready', setup: 'verified', verifiedCredentialIds: ['cred_older'] } },
    };
    show(managedAt('unified', { control: control({ yourKey }) as never, onMigrate: vi.fn() }), {
      mine: [UNIFIED],
      backup,
    });
    expect((await screen.findByTestId('passkey-migration-banner')).dataset.mode).toBe('finish');
    expect(screen.getByRole('button', { name: B.finishAction })).toBeTruthy();
  });

  it('shows nothing once everything is on one passkey', async () => {
    const yourKey = { credentialId: UNIFIED.id, rpId: 'app.whombat.com', createdAt: '2026-11-01T10:00:00Z' };
    const c = control({ yourKey, passkeys: [{ id: UNIFIED.id, name: 'Your Whombats' }] });
    show(managedAt('unified', { control: c as never }), { mine: [UNIFIED] });
    await waitFor(() => expect(c.kitEnvelopes).toHaveBeenCalled());
    await settle();
    expect(screen.queryByTestId('passkey-migration-banner')).toBeNull();
  });

  it('shows nothing to an invited member without passkeys, whose own passkey prompt stays', async () => {
    const c = control();
    show(managedAt('unified', { control: c as never }), { member: true });
    expect(await screen.findByTestId('personal-passkey-nudge')).toBeTruthy();
    expect(screen.queryByTestId('passkey-migration-banner')).toBeNull();
    // Their own passkey only: the account signed in at control in this browser may be the person's.
    expect(setup.input).toMatchObject({ member: true, appliance: PEER });
    expect(setup.input?.control).toBeUndefined();
    expect(c.yourKey).not.toHaveBeenCalled();
  });

  it('makes a member’s own passkey here when theirs are older ones, arming nothing, and goes once made', async () => {
    setup.way = 'make';
    const c = control();
    show(managedAt('unified', { control: c as never, onMigrate: vi.fn() }), {
      member: true,
      mine: [OLD_BOX],
    });
    const banner = await screen.findByTestId('passkey-migration-banner');
    expect(banner.dataset.mode).toBe('memberSetup');
    expect(screen.queryByTestId('personal-passkey-nudge')).toBeNull();
    // Nothing of the person's is read for it: no backups, nothing of the account at control.
    expect(ops.backupStatus).not.toHaveBeenCalled();
    expect(c.yourKey).not.toHaveBeenCalled();
    expect(c.kitEnvelopes).not.toHaveBeenCalled();
    // Their own passkey only: no backups armed, and nothing written to an account at control.
    expect(setup.input).toMatchObject({ member: true, appliance: PEER });
    expect(setup.input?.control).toBeUndefined();
    // One they made on another Whombat or device can be picked instead of making a second.
    await userEvent.click(screen.getByRole('button', { name: S.again }));
    expect(setup.again).toHaveBeenCalledOnce();

    setup.run.mockImplementationOnce(async () => {
      ops.passkeysList.mockResolvedValue({ passkeys: [OLD_BOX, UNIFIED] });
      setup.input?.onDone?.();
      return true;
    });
    await userEvent.click(screen.getByRole('button', { name: B.memberSetupAction }));
    expect(setup.run).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByTestId('passkey-migration-banner')).toBeNull());
  });

  it('hides for this browser session after Later, keeps older nudges quiet, and applies across Whombats on app.whombat.com', async () => {
    const managedA = managedAt('unified', {
      applianceId: 'dev_home',
      control: control() as never,
      onMigrate: vi.fn(),
    });
    const { unmount } = show(managedA, { mine: [OLD_BOX] });
    await screen.findByTestId('passkey-migration-banner');
    await userEvent.click(screen.getByRole('button', { name: B.later }));
    expect(screen.queryByTestId('passkey-migration-banner')).toBeNull();
    // Clicking Later must NOT fall back to mounting the older passkey nudge.
    await settle();
    expect(screen.queryByTestId('personal-passkey-nudge')).toBeNull();
    unmount();

    // Switching to another Whombat inside app.whombat.com keeps the account-wide dismissal for this session.
    const managedB = managedAt('unified', {
      applianceId: 'dev_work',
      control: control() as never,
      onMigrate: vi.fn(),
    });
    show(managedB, { mine: [OLD_BOX] });
    await settle();
    expect(screen.queryByTestId('passkey-migration-banner')).toBeNull();
    expect(screen.queryByTestId('personal-passkey-nudge')).toBeNull();
    // Only for the session: a new session asks again.
    expect(sessionStorage.length).toBe(1);
  });

  it('never flashes PersonalPasskeyNudge when returning from Settings or switching Whombats while Control loads', async () => {
    let resolveControl: (() => void) | null = null;
    const delayedControl = {
      yourKey: vi.fn(
        () =>
          new Promise<null>((resolve) => {
            resolveControl = () => resolve(null);
          }),
      ),
      passkeys: vi.fn(async () => []),
      kitEnvelopes: vi.fn(async () => []),
    };
    const managed = managedAt('unified', { control: delayedControl as never, onMigrate: vi.fn() });
    ops.passkeysList.mockResolvedValue({ passkeys: [OLD_BOX] });
    ops.backupStatus.mockResolvedValue(NO_BACKUP);
    ops.endpointsList.mockResolvedValue({ endpoints: [] });
    services.current = { session, managed };

    // Start on Settings (`onSettings={true}`), then return to Chat (`onSettings={false}`) while Control is slow.
    const view = render(<PasskeyNotices onSettings={true} member={false} />);
    await settle();
    view.rerender(<PasskeyNotices onSettings={false} member={false} />);
    await settle();
    // Control hasn't resolved yet, yet `PersonalPasskeyNudge` MUST NOT mount during the pending fetch!
    expect(screen.queryByTestId('personal-passkey-nudge')).toBeNull();
    expect(screen.queryByTestId('passkey-migration-banner')).toBeNull();

    // Once Control finishes, the migration banner renders and the older nudge still stays absent.
    await act(async () => {
      resolveControl?.();
    });
    expect(await screen.findByTestId('passkey-migration-banner')).toBeTruthy();
    expect(screen.queryByTestId('personal-passkey-nudge')).toBeNull();

    // Switch from Whombat A (session) to Whombat B (sessionB) with a fresh delayed Control fetch.
    const sessionB = {
      state: () => ({ status: 'open', info: { account: { id: ME }, protocol: { minor: 200 } } }),
    } as never;
    const delayedB = {
      yourKey: vi.fn(
        () =>
          new Promise<null>((resolve) => {
            resolveControl = () => resolve(null);
          }),
      ),
      passkeys: vi.fn(async () => []),
      kitEnvelopes: vi.fn(async () => []),
    };
    services.current = {
      session: sessionB,
      managed: managedAt('unified', {
        applianceId: 'dev_work',
        control: delayedB as never,
        onMigrate: vi.fn(),
      }),
    };
    view.rerender(<PasskeyNotices onSettings={false} member={false} />);
    await settle();
    expect(screen.queryByTestId('personal-passkey-nudge')).toBeNull();
    expect(screen.queryByTestId('passkey-migration-banner')).toBeNull();
    await act(async () => {
      resolveControl?.();
    });
    expect(await screen.findByTestId('passkey-migration-banner')).toBeTruthy();
    expect(screen.queryByTestId('personal-passkey-nudge')).toBeNull();
  });
});

describe('which line it shows', () => {
  it('leaves the account’s older keys out when the account couldn’t be asked', () => {
    expect(
      passkeyBannerMode({ place: 'unified', member: false, mine: [UNIFIED as never], backup: null }),
    ).toBeNull();
  });
});
