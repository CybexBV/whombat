/**
 * Your passkey in the Whombat Home app: the touch names the phone's Home key, only homes are asked (no Whombat is ever
 * enrolled at), the whole signed list is kept, and `whombat.app` is tried once only when `app.whombat.com` has none.
 */
import {
  PasskeyCancelled,
  PasskeyError,
  type PersonalSignIn,
  type PersonalSignInOutcome,
} from '@whombat/client/managed';
import { HOSTED_APP_RP_ID, PERSONAL_PASSKEY_RP_ID } from '@whombat/protocol/session';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { signInMock, homeSignInMock } = vi.hoisted(() => ({ signInMock: vi.fn(), homeSignInMock: vi.fn() }));

vi.mock('@whombat/client/managed', async (orig) => ({
  ...(await orig<typeof import('@whombat/client/managed')>()),
  signInWithPersonalPasskey: signInMock,
}));

vi.mock('../homeBoxApp/personalSignIn', () => ({ phoneHomeSignIn: homeSignInMock }));

import {
  type HomePasskeySignInInput,
  homeOutcomeRows,
  homeSignInNeedsResult,
  homeSignInSummary,
  homeToOpen,
  refreshWhombatNames,
  signInHomesWithPasskey,
} from './yourPasskeyHome';

const HOME_KEY = '12D3KooWHomeKeyOfThisPhone';
const LIST = { record: { appliances: ['12D3KooWWork', '12D3KooWHome1'] }, places: [] };

const outcome = (
  appliance: string,
  kind: PersonalSignInOutcome['kind'],
  homeBox?: boolean,
): PersonalSignInOutcome =>
  ({
    appliance,
    host: `${appliance}.example.com`,
    kind,
    ...(homeBox && { homeBox }),
  }) as PersonalSignInOutcome;

function input(put = vi.fn()): HomePasskeySignInInput {
  return {
    control: {} as HomePasskeySignInInput['control'],
    device: {
      identity: { get: async () => ({ peerId: HOME_KEY }) },
      phoneName: () => 'Mara’s phone',
      passkeys: { platform: { kind: 'native' }, list: { put } },
    } as unknown as HomePasskeySignInInput['device'],
    platform: 'ios',
    locale: 'en',
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  homeSignInMock.mockResolvedValue({ open: vi.fn() });
});

describe('signing in to your homes', () => {
  it('refreshes only the current passkey, with no enrolment or Home session', async () => {
    const config = input();
    const store = config.device.passkeys?.list;
    if (!store) throw new Error('need the passkey fixture');
    const record = { ...LIST.record, credentialId: 'key', userHandle: 'owner', revision: 1 };
    const fresh = { record, places: [], names: [{ appliance: record.appliances[0], name: 'Office' }] };
    const get = vi
      .fn()
      .mockReturnValueOnce({ record })
      .mockReturnValueOnce({ record })
      .mockReturnValue(fresh);
    Object.assign(store, { get });
    signInMock.mockResolvedValueOnce({ list: fresh });
    await refreshWhombatNames(config, new AbortController().signal);
    expect(signInMock).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { app: 'home', only: [] } }),
      expect.objectContaining({ allowCredentialIds: ['key'] }),
    );
    expect(homeSignInMock).not.toHaveBeenCalled();
    expect(store.put).toHaveBeenCalledWith(fresh);
    signInMock.mockResolvedValueOnce({ list: { ...fresh, record: { ...record, userHandle: 'different' } } });
    await expect(refreshWhombatNames(config, new AbortController().signal)).rejects.toMatchObject({
      code: 'options_mismatch',
    });
    expect(store.put).toHaveBeenCalledOnce();
  });

  it('names the Home key, asks only homes and no Whombat, keeps the whole list and shows only homes', async () => {
    const result = {
      list: LIST,
      outcomes: [outcome('12D3KooWWork', 'open'), outcome('12D3KooWHome1', 'open', true)],
    } as unknown as PersonalSignIn;
    signInMock.mockResolvedValueOnce(result);
    const put = vi.fn();
    const { result: got, rpId } = await signInHomesWithPasskey(input(put));

    expect(rpId).toBe(HOSTED_APP_RP_ID);
    const [deps, options] = signInMock.mock.calls[0] as [Record<string, unknown>, unknown];
    expect(options).toEqual({ rpId: HOSTED_APP_RP_ID });
    expect(deps.scope).toEqual({ app: 'home' });
    expect(deps.endpoint).toMatchObject({ peerId: HOME_KEY, platform: 'ios' });
    expect(deps.home).toBe(await homeSignInMock.mock.results[0]?.value);
    expect(homeSignInMock.mock.calls[0]?.[1]).toEqual({ peerId: HOME_KEY });
    // An enrolment at a Whombat is refused before it starts.
    await expect((deps.openEnroll as () => Promise<unknown>)()).rejects.toMatchObject({
      code: 'unsupported',
    });

    expect(put).toHaveBeenCalledWith(LIST);
    expect(got.outcomes.map((o) => o.appliance)).toEqual(['12D3KooWHome1']);
  });

  it('tries whombat.app once only when app.whombat.com has no passkey', async () => {
    signInMock
      .mockRejectedValueOnce(new PasskeyError('none'))
      .mockResolvedValueOnce({ list: LIST, outcomes: [] } as unknown as PersonalSignIn);
    const { rpId } = await signInHomesWithPasskey(input());
    expect(rpId).toBe(PERSONAL_PASSKEY_RP_ID);
    expect(signInMock.mock.calls.map((c) => c[1])).toEqual([
      { rpId: HOSTED_APP_RP_ID },
      { rpId: PERSONAL_PASSKEY_RP_ID },
    ]);

    signInMock.mockReset();
    signInMock.mockRejectedValueOnce(new PasskeyError('unreachable'));
    await expect(signInHomesWithPasskey(input())).rejects.toMatchObject({ code: 'unreachable' });
    expect(signInMock).toHaveBeenCalledTimes(1);
  });

  it('keeps a dismissed prompt a dismissal', async () => {
    signInMock.mockRejectedValueOnce(new PasskeyCancelled()).mockRejectedValueOnce(new PasskeyError('none'));
    await expect(signInHomesWithPasskey(input())).rejects.toBeInstanceOf(PasskeyCancelled);
  });

  it('refuses on a phone without passkeys, before any touch', async () => {
    const bare = input();
    (bare.device as { passkeys?: unknown }).passkeys = undefined;
    await expect(signInHomesWithPasskey(bare)).rejects.toMatchObject({ code: 'unsupported' });
    expect(signInMock).not.toHaveBeenCalled();
  });
});

describe('after the sign-in', () => {
  it('opens the first home that let the phone in, and says how it went', () => {
    const opened = [outcome('h1', 'offline', true), outcome('h2', 'open', true)];
    expect(homeToOpen(opened)).toBe('h2');
    expect(homeToOpen([outcome('h1', 'offline', true)])).toBeNull();
    expect(homeSignInNeedsResult(opened)).toBe(true);
    expect(homeSignInNeedsResult([outcome('h2', 'open', true)])).toBe(false);
    expect(homeSignInNeedsResult([])).toBe(true);
    expect(homeSignInSummary(opened, 'en').opened).toBe(1);
    expect(homeSignInSummary([], 'en').title).not.toBe(homeSignInSummary(opened, 'en').title);
    expect(homeSignInSummary([outcome('h1', 'offline', true)], 'en').opened).toBe(0);
  });

  it('names a home by what the phone keeps, and never by its key', () => {
    const rows = homeOutcomeRows([outcome('h1', 'open', true), outcome('h2', 'open', true)], (box) =>
      box === 'h1' ? 'Linden Lane' : null,
    );
    expect(rows[0]?.name).toBe('Linden Lane');
    expect(rows[1]?.name).not.toContain('h2');
  });
});
