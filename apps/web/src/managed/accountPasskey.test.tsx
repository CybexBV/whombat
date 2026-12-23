/**
 * Your passkey on the account page (docs/decisions/multi-box.md): the page opens one of the person's Whombats for it,
 * and says plainly when it can't, or when this browser has no box to set it up on.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ApplianceRegistry, ControlApi, KnownAppliance } from '@whombat/client/managed';
import { accountPageWords } from '@whombat/client/managed';
import type { ApplianceSession, ConnectionState, PasskeysList } from '@whombat/client/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PERSONAL_PASSKEY_TEXT } from '../i18n/clientWords';
import { AccountPasskeySection } from './AccountPasskey';
import type { ManagedEnvironment } from './connect';
import type { EndpointKey } from './keys';

// A Whombat that answers at once, where a test sets one; the real secure session otherwise.
const answering = vi.hoisted(() => ({
  session: null as ApplianceSession | null,
  list: null as PasskeysList | null,
  removed: [] as string[],
}));
vi.mock('@whombat/client/session', async (importOriginal) => {
  const real = await importOriginal<typeof import('@whombat/client/session')>();
  return {
    ...real,
    createSecureSession: (options: Parameters<typeof real.createSecureSession>[0]) =>
      answering.session ?? real.createSecureSession(options),
    sessionOps: {
      ...real.sessionOps,
      passkeysList: async () => answering.list ?? { passkeys: [], policy: { deviceBoundOnly: false } },
    },
  };
});
vi.mock('./removePasskey', () => ({
  removePasskeyHere: async ({ id }: { id: string }) => {
    answering.removed.push(id);
    return { removed: true, addFrom: null };
  },
}));
// Who the person is there stays unknown: the rows then show what a member sees, their own passkey included.
vi.mock('@whombat/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@whombat/client')>()),
  createClient: () => ({ me: { get: () => Promise.reject(new Error('not asked here')) } }),
}));

afterEach(() => {
  cleanup();
  answering.session = null;
  answering.list = null;
  answering.removed = [];
  vi.restoreAllMocks();
});

const A = accountPageWords('en').passkey;
const key = { peerId: '12D3KooWBrowser' } as unknown as EndpointKey;
const known: KnownAppliance = {
  device: 'dev_burrow',
  orgId: '',
  name: 'Burrow HQ',
  peerId: `12D3KooW${'B'.repeat(44)}`,
  pinSource: 'claim',
  enrolled: true,
  kitPending: false,
};
const registry = (list: KnownAppliance[]) =>
  ({ list: () => list, lastUsed: () => null, get: () => undefined }) as unknown as ApplianceRegistry;

describe('your passkey on the account page', () => {
  it('says to open a box first when this browser has none', () => {
    const env = { control: {} as ControlApi, connector: vi.fn() } as unknown as ManagedEnvironment;
    render(<AccountPasskeySection env={env} keyPair={key} registry={registry([])} navigate={() => {}} />);
    expect(screen.getByText(A.nothingHere)).toBeTruthy();
    expect(env.connector).not.toHaveBeenCalled();
  });

  it('reaches the Whombat used last for it, naming it', () => {
    const connector = vi.fn(() => ({ connect: () => new Promise(() => {}) }));
    const env = { control: {} as ControlApi, connector } as unknown as ManagedEnvironment;
    render(
      <AccountPasskeySection env={env} keyPair={key} registry={registry([known])} navigate={() => {}} />,
    );
    expect(screen.getByText(A.reaching('Burrow HQ'))).toBeTruthy();
    expect(connector).toHaveBeenCalledWith(expect.objectContaining({ device: 'dev_burrow', channel: 'app' }));
  });
});

/** A session to the Whombat that opens as soon as it is asked to, as Mara. */
function openingSession(): ApplianceSession {
  let state: ConnectionState = { status: 'idle' } as ConnectionState;
  const listeners = new Set<(s: ConnectionState) => void>();
  return {
    state: () => state,
    onState: (listener: (s: ConnectionState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connect: () => {
      state = { status: 'open', info: { account: { id: 'acc_mara' } } } as unknown as ConnectionState;
      for (const listener of listeners) listener(state);
    },
    close: () => {},
  } as unknown as ApplianceSession;
}

describe('the account page once a Whombat answers', () => {
  it('shows your passkey there, and says in a toast when it is removed', async () => {
    answering.session = openingSession();
    answering.list = {
      passkeys: [
        {
          id: 'cred_mara',
          name: 'Mara’s passkey',
          accountId: 'acc_mara',
          personName: 'Mara Okafor',
          createdAt: '2026-12-01T10:00:00.000Z',
          lastUsedAt: null,
          synced: true,
          current: true,
          rpId: 'app.whombat.com',
        },
      ],
      policy: { deviceBoundOnly: false },
    } as unknown as PasskeysList;
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const connector = vi.fn(() => ({}));
    const env = { control: {} as ControlApi, connector } as unknown as ManagedEnvironment;
    const registry = {
      list: () => [known],
      lastUsed: () => known.device,
      get: () => known,
    } as unknown as ApplianceRegistry;
    // As `/account` draws it: no Whombat's app around it, so nothing else gives it toasts.
    render(<AccountPasskeySection env={env} keyPair={key} registry={registry} navigate={() => {}} />);
    const remove = await screen.findByRole('button', { name: A.removeFrom('Burrow HQ') });
    expect(connector).toHaveBeenCalledWith(expect.objectContaining({ device: 'dev_burrow' }));
    fireEvent.click(remove);
    expect(await screen.findByText(PERSONAL_PASSKEY_TEXT.settings.removed)).toBeTruthy();
    expect(answering.removed).toEqual(['cred_mara']);
  });
});
