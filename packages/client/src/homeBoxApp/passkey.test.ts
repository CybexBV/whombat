/** Your passkey on a Home box in the apps: its ways listed under it, signing in at home, and keeping what it opened. */
import type { OwnWayIn, You } from '@whombat/home-api/v2';
import { CALL_EXAMPLES, HOME_BOX, KEYS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homePasskeyChallengeBase64url } from '../homeBox/v2/passkey';
import { PasskeyCancelled, PasskeyError, type PasskeyPlatform } from '../managed/passkeys';
import { memoryOwnHomeBoxStore } from './own';
import { homePasskeyMaker, missingHomeBoxes, ownHomeBoxFromPasskey } from './passkey';
import { youView } from './people';

const mara = CALL_EXAMPLES.me.output as unknown as You;
const passkey = mara.ways.find((w) => w.kind === 'passkey') as OwnWayIn;
const phone = (way: string, via?: string): OwnWayIn =>
  ({
    way,
    kind: 'phone',
    name: 'Pixel 9',
    key: KEYS.inesPhone,
    since: '2026-12-10T10:00:00+01:00',
    lastSeen: null,
    jobs: [],
    thisOne: false,
    ...(via && { via }),
  }) as OwnWayIn;

describe('a passkey’s devices on People', () => {
  it('shows each passkey once, the phones and browsers it signed in under it', () => {
    const you = {
      ...mara,
      ways: [
        ...mara.ways,
        phone('hw_pixelaaaaaaaaaaaa', passkey.way),
        phone('hw_gonepasskeyaaaaa', 'hw_nopasskeyaaaaaaa'),
      ],
    } as You;
    const view = youView(you, { locale: 'en' });
    expect(view.ways.map((w) => w.way)).toEqual([...mara.ways.map((w) => w.way), 'hw_gonepasskeyaaaaa']);
    const row = view.ways.find((w) => w.way === passkey.way);
    expect(row?.devices.map((d) => d.way)).toEqual(['hw_pixelaaaaaaaaaaaa']);
    expect(row?.devicesLine).toBe('Signed in 1 phone or browser');
    expect(view.ways.find((w) => w.kind === 'whombat')?.devices).toEqual([]);
  });
});

describe('signing in at home with your passkey', () => {
  const ctx = { homeBoxPeerId: HOME_BOX.key, appPeerId: KEYS.maraBrowser, nonce: 'EBESExQVFhcYGRobHB0eHw' };
  const assertion = {
    id: 'AbCdEf012345',
    rawId: 'AbCdEf012345',
    type: 'public-key',
    response: { clientDataJSON: 'e30', authenticatorData: 'AAAA', signature: 'AAAA' },
    clientExtensionResults: {},
  };
  const platform = (
    fail: Record<string, Error>,
  ): { platform: Pick<PasskeyPlatform, 'get'>; asked: unknown[] } => {
    const asked: unknown[] = [];
    return {
      asked,
      platform: {
        get: async (o) => {
          asked.push(o);
          const error = fail[o.rpId ?? ''];
          if (error) throw error;
          return assertion as never;
        },
      },
    };
  };

  it('answers the Home box’s own challenge, under the next RP ID only when there was none under the first', async () => {
    const { platform: p, asked } = platform({ 'app.whombat.com': new PasskeyError('none') });
    const maker = homePasskeyMaker(p);
    expect(await maker.make(ctx)).toMatchObject({ id: 'AbCdEf012345' });
    expect(asked).toMatchObject([
      {
        rpId: 'app.whombat.com',
        challenge: homePasskeyChallengeBase64url(ctx),
        userVerification: 'required',
      },
      { rpId: 'whombat.app' },
    ]);
  });

  it('stops at a dismissed prompt and says why it brought none', async () => {
    const { platform: p, asked } = platform({ 'app.whombat.com': new PasskeyCancelled() });
    const maker = homePasskeyMaker(p);
    expect(await maker.make(ctx)).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(maker.problem()).toBeInstanceOf(PasskeyCancelled);
  });
});

describe('keeping the Home boxes a passkey opens', () => {
  it('keeps a Home box it signed in at, by its own address, and lists the ones the list doesn’t name', () => {
    const own = memoryOwnHomeBoxStore();
    own.put(ownHomeBoxFromPasskey({ box: HOME_BOX.key, name: 'Linden Lane', host: 'linden.whombat.app' }));
    expect(own.list()[0]).toMatchObject({
      box: HOME_BOX.key,
      fingerprint: HOME_BOX.fingerprint,
      handle: HOME_BOX.handle,
      address: null,
      ownLink: true,
      host: 'linden.whombat.app',
    });
    const list = { record: { appliances: [] } } as never;
    expect(missingHomeBoxes([{ box: HOME_BOX.key, state: 'ready' }], list)).toEqual([HOME_BOX.key]);
    expect(missingHomeBoxes([{ box: HOME_BOX.key, state: 'waiting' }], list)).toEqual([]);
  });
});
