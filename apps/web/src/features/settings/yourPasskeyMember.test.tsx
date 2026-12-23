/**
 * A member's passkey rows in Sign-in and security on app.whombat.com: the browser may be the
 * Whombat's person's too, so the rows never read, bind or clear the account's passkey hint at control.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast';
import { PASSKEY_COPY, PERSONAL_PASSKEY_TEXT } from '../../i18n/clientWords';

const ME = 'acct_member';

const removing = vi.hoisted(() => ({
  removePasskeyHere: vi.fn(async () => ({ removed: true, addFrom: null as string | null })),
}));
vi.mock('../../managed/removePasskey', () => removing);
const ops = vi.hoisted(() => ({
  // Never answers: the section's own rows stay out of these tests.
  passkeysList: vi.fn(() => new Promise<never>(() => {})),
}));
const services = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));
vi.mock('../../app/providers', async (original) => ({
  ...(await original<typeof import('../../app/providers')>()),
  useAppServices: () => services.value,
}));
vi.mock('@whombat/client/session', async (original) => {
  const real = await original<typeof import('@whombat/client/session')>();
  return { ...real, sessionOps: { ...real.sessionOps, ...ops } };
});
const setup = vi.hoisted(() => ({ input: null as null | Record<string, unknown> }));
vi.mock('../../managed/personalPasskey', async (original) => ({
  ...(await original<typeof import('../../managed/personalPasskey')>()),
  usePersonalPasskeySetup: (input: Record<string, unknown>) => {
    setup.input = input;
    return {
      way: 'make',
      busy: false,
      prompt: null,
      problem: null,
      run: vi.fn(),
      again: vi.fn(),
      makeNew: vi.fn(),
    };
  },
}));
const everywhere = vi.hoisted(() => ({ input: null as null | Record<string, unknown> }));
vi.mock('../../managed/webLinkEverywhere', () => ({
  useWebLinkEverywhere: (input: Record<string, unknown>) => {
    everywhere.input = input;
    return {
      missing: [],
      homes: [],
      busy: false,
      prompt: null,
      said: null,
      run: vi.fn(),
    };
  },
}));

const { PasskeyRows, YourPasskeySection } = await import('./YourPasskeySection');

const session = {
  state: () => ({ status: 'open', info: { account: { id: ME } } }),
} as never;

/** The person's account, signed in at control in this browser. */
function personsControl() {
  return {
    yourKey: vi.fn(async () => ({ credentialId: 'cred_member', appliancesCount: 1 })),
    clearYourKey: vi.fn(async () => {}),
    session: vi.fn(),
    setYourKey: vi.fn(),
  };
}

function rows(control: ReturnType<typeof personsControl>, accountTheirs = false, over: object = {}) {
  const list = {
    passkeys: [
      {
        id: 'cred_member',
        name: 'Chrome',
        accountId: ME,
        personName: 'Ilse',
        createdAt: '2026-12-01T10:00:00Z',
        lastUsedAt: null,
        synced: true,
        current: true,
        rpId: HOSTED_APP_RP_ID,
      },
    ],
    ...over,
  };
  return render(
    <ToastProvider>
      <PasskeyRows
        here={{
          session,
          appliance: 'peer_home',
          name: 'Home',
          endpoint: 'peer_browser',
          control: control as never,
          personalPasskeys: null,
          hub: null,
          pageRpId: HOSTED_APP_RP_ID,
        }}
        list={list as never}
        onChanged={() => {}}
        member
        accountTheirs={accountTheirs}
      />
    </ToastProvider>,
  );
}

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  setup.input = null;
  everywhere.input = null;
  services.value = null;
});

describe('a member’s passkey rows', () => {
  it('set up and remove their passkey without the account’s passkey hint at control', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const control = personsControl();
    rows(control);
    expect(setup.input).toMatchObject({ member: true });
    expect(setup.input?.control).toBeUndefined();
    expect(setup.input?.credentialId).toBeUndefined();

    await userEvent.click(screen.getByRole('button', { name: new RegExp(PASSKEY_COPY.remove) }));
    const here = { session, appliance: 'peer_home', endpoint: 'peer_browser', id: 'cred_member' };
    await waitFor(() =>
      expect(removing.removePasskeyHere).toHaveBeenCalledWith(expect.objectContaining(here)),
    );
    expect(control.yourKey).not.toHaveBeenCalled();
    expect(control.clearYourKey).not.toHaveBeenCalled();
  });

  it('keep the passkey and its hint when the person decides not to remove it without a touch', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    removing.removePasskeyHere.mockResolvedValueOnce({ removed: false, addFrom: null });
    const control = personsControl();
    rows(control, true);
    await userEvent.click(screen.getByRole('button', { name: new RegExp(PASSKEY_COPY.remove) }));
    await waitFor(() => expect(removing.removePasskeyHere).toHaveBeenCalled());
    expect(control.clearYourKey).not.toHaveBeenCalled();
    expect(screen.queryByText(PERSONAL_PASSKEY_TEXT.settings.removed)).toBeNull();
  });

  it('say from when a new one can be set up, and offer nothing until then', () => {
    const addFrom = '2026-12-24T13:05:00.000Z';
    rows(personsControl(), false, { passkeys: [], addFrom });
    expect(screen.getByText(PASSKEY_COPY.waitUntil(addFrom))).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('never link their passkey onto the other Whombats in this browser', () => {
    rows(personsControl());
    expect(everywhere.input).toMatchObject({ linkedHere: false, control: null, hub: null });
  });

  it('keep their rows here rather than the account signed in at control', () => {
    services.value = { session, managed: { control: personsControl(), page: null } };
    render(
      <ToastProvider>
        <YourPasskeySection member />
      </ToastProvider>,
    );
    expect(ops.passkeysList).toHaveBeenCalledWith(session);
  });

  it('on the account page, where the account is theirs, keep its passkey hint and every Whombat', async () => {
    const control = personsControl();
    rows(control, true);
    await waitFor(() => expect(control.yourKey).toHaveBeenCalled());
    expect(setup.input).toMatchObject({ armBackups: false, control });
    expect(everywhere.input).toMatchObject({ linkedHere: true, owner: false, replaceList: true });
  });
});
