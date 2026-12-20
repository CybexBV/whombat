/** Phone messages from a Home box on the phone: the token handed over, the record kept, and which Home box a tap opens. */
import { memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { pushFromCode } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import type { NativePush } from '../managed/push';
import {
  canOpenHomeTap,
  type HomePhonePush,
  homePhoneTap,
  homePushRoute,
  homeSenderOfPhoneTap,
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
    expect(await homeSenderOfPhoneTap(push, from, async () => address)).toMatchObject({ box: home.box });
    expect(await homeSenderOfPhoneTap(push, from, async () => null)).toMatchObject({ box: home.box });
    expect(
      await homeSenderOfPhoneTap(push, pushFromCode(address, 'dev_whombat'), async () => address),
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

  it('refuses disabled, pending-removal and ambiguous Home registrations', async () => {
    const push = phone();
    const from = pushFromCode('phone-token', 'control-id');
    const address = async () => 'phone-token';
    await push.store.set('first', { device: 'control-id', off: true, pendingUnregister: true });
    expect(await homeSenderOfPhoneTap(push, from, address)).toBeNull();
    await push.store.set('first', { device: 'control-id' });
    await push.store.set('second', { device: 'control-id' });
    expect(await homeSenderOfPhoneTap(push, from, address)).toBeNull();
    await push.store.set('second', null);
    expect(await homeSenderOfPhoneTap(push, from, async () => 'rotated')).toBeNull();
    expect(await homeSenderOfPhoneTap(push, from, async () => null)).toBeNull();
    expect(await homeSenderOfPhoneTap(push, from, address)).toMatchObject({ box: 'first' });
  });

  it('uses the new native token on a cold tap and refuses a different person, a rejoin or Off before opening', async () => {
    const push = phone();
    const home = {
      box: '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL',
      name: 'Linden Lane',
      address: null,
      ownLink: true,
      handle: 'nhzrp4zb',
      fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
      joined: '2026-12-10T19:30:00+01:00',
    };
    const own = memoryOwnHomeBoxStore();
    const from = pushFromCode(await push.native.token(), 'control-id');
    const tap = { kind: 'run', ref: 'n'.repeat(22), from };
    const sender = { device: 'control-id', person: 'member' };
    await push.store.set(home.box, sender);
    expect(await homePhoneTap({ push, own }, tap, null)).toBeNull();
    own.put(home);
    const target = await homePhoneTap({ push, own }, tap, 'old-token');
    if (!target) throw Error('expected a match');
    expect(target).toMatchObject({ box: home.box, ref: tap.ref, joined: home.joined, person: 'member' });
    expect(await canOpenHomeTap({ push, own }, target, 'member')).toBe(true);
    expect(await canOpenHomeTap({ push, own }, target, 'someone-else')).toBe(false);
    for (const permission of ['denied', 'undetermined'] as const) {
      const blocked = { push: { ...push, native: phone(permission).native }, own };
      expect(await homePhoneTap(blocked, tap, null)).toBeNull();
      expect(await canOpenHomeTap(blocked, target, 'member')).toBe(false);
    }
    await push.store.set(home.box, { ...sender, off: true });
    expect(await canOpenHomeTap({ push, own }, target, 'member')).toBe(false);
    await push.store.set(home.box, sender);
    const checking = homePhoneTap({ push, own }, tap, null);
    own.put({ ...home, joined: '2026-12-12T19:30:00+01:00' });
    expect(await checking).toBeNull();
    expect(await canOpenHomeTap({ push, own }, target, 'member')).toBe(false);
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
