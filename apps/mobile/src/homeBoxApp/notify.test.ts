/** Phone messages from a Home box on the phone: the token handed over, the record kept, and which Home box a tap opens. */
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { pushFromCode } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import type { NativePush } from '../managed/push';
import {
  type HomePhonePush,
  homeBoxOfPhoneTap,
  homePushRoute,
  registerHomePhonePush,
  secretHomePhonePushStore,
} from './notify';

function memory() {
  const map = new Map<string, string>();
  return {
    get: async (k: string) => map.get(k) ?? null,
    set: async (k: string, v: string) => void map.set(k, v),
    remove: async (k: string) => void map.delete(k),
  };
}

function phone(permission: 'granted' | 'denied' | 'undetermined' = 'granted'): HomePhonePush {
  const native: NativePush = {
    platform: 'fcm',
    appId: 'com.whombat.mobile',
    permission: async () => permission,
    token: async () => 'fcm-token-0123456789',
  };
  return {
    native,
    start: async () => 'register',
    onToken: () => () => {},
    openSettings: () => {},
    store: secretHomePhonePushStore(memory()),
  };
}

describe('phone messages from a Home box on the phone', () => {
  it('hands the token over and keeps the id control knows the Home box by', async () => {
    const home = createFakeHomeApp({ as: 'owner' });
    const push = phone();
    expect(await registerHomePhonePush({ push, app: home.session, box: home.box, ask: 'look' })).toEqual({
      status: 'on',
      registered: false,
    });
    expect(await push.store.senders()).toEqual([]);

    await home.session.call('ownLink.set', { on: true });
    expect(await registerHomePhonePush({ push, app: home.session, box: home.box, ask: 'look' })).toEqual({
      status: 'on',
      registered: true,
    });
    const [sender] = await push.store.senders();
    expect(sender?.box).toBe(home.box);

    const address = 'fcm-token-0123456789';
    const from = pushFromCode(address, sender?.device ?? '');
    expect(await homeBoxOfPhoneTap(push, from, async () => address)).toBe(home.box);
    expect(
      await homeBoxOfPhoneTap(push, pushFromCode(address, 'dev_whombat'), async () => address),
    ).toBeNull();
  });

  it('asks nothing of a phone that said no', async () => {
    const home = createFakeHomeApp({ as: 'member' });
    const denied = await registerHomePhonePush({
      push: phone('denied'),
      app: home.session,
      box: home.box,
      ask: 'look',
    });
    expect(denied).toEqual({ status: 'denied' });
    expect((await home.session.call('notify.devices', {})).devices).toEqual([]);
  });

  it('opens a tap on the page it is about', () => {
    expect(homePushRoute('box', { to: 'rule', rule: 'hr_a' })).toEqual({
      name: 'HomeRule',
      params: { rule: 'hr_a', homeBox: 'box' },
    });
    expect(homePushRoute('box', { to: 'devices' })).toEqual({
      name: 'HomeBox',
      params: { box: 'box', tab: 'devices' },
    });
    expect(homePushRoute('box', { to: 'home' })).toBeNull();
  });
});
