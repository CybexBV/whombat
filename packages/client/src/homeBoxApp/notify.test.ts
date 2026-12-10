/** Phone messages from a Home box (Home API 2.8): registering, where a tap opens, and the made-up Home box's answers. */
import type { HomeCallName } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { pushFromCode } from '../managed/push';
import type { HomeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import { FAKE_HOME_NOTIFY_DEVICE } from './fakeNotify';
import {
  homeBoxOfPushFrom,
  homeNotifyHereView,
  homeNotifyLinkLine,
  homeNotifySpoken,
  homePushRest,
  homeWebPushToken,
  registerHomeNotify,
  resolveHomePush,
  unregisterHomeNotify,
} from './notify';
import { homeNotifyWords } from './words';

const SUB = {
  endpoint: 'https://push.example.com/send/abcdefghijklmnop',
  expirationTime: null,
  keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
};
const PHONE = { platform: 'fcm', token: 'fcm-token-0123456789', appId: 'com.whombat.mobile' } as const;

/** A Home box that answers some calls with what a test gives, and refuses the rest. */
function stub(answers: Partial<Record<HomeCallName, unknown>>): HomeAppApi {
  return {
    async call(call) {
      if (!(call in answers)) throw new Error(`no ${call}`);
      return answers[call] as never;
    },
  };
}

const ran = (rule: string, at: string) => ({ rule, lastRun: { at } });

describe('phone messages from a Home box', () => {
  it('shows only for a Home box at 2.8', () => {
    expect(homeNotifySpoken({ major: 2, minor: 8 })).toBe(true);
    expect(homeNotifySpoken({ major: 2, minor: 7 })).toBe(false);
    expect(homeNotifySpoken(null)).toBe(false);
  });

  it('hands a browser subscription over in the Home box’s shape, and nothing without its keys', () => {
    expect(homeWebPushToken(SUB)).toMatchObject({
      platform: 'webpush',
      appId: 'webpush',
      token: SUB.endpoint,
      webPush: { auth: SUB.keys.auth, expirationTime: null },
    });
    expect(homeWebPushToken({ endpoint: SUB.endpoint, keys: {} })).toBeNull();
  });

  it('opens a tap by what it is about', async () => {
    const now = () => Date.parse('2026-12-10T12:00:00Z');
    const rules = stub({
      rules: {
        rules: [
          ran('hr_a', '2026-12-10T11:00:00Z'),
          ran('hr_b', '2026-12-10T11:59:00Z'),
          { rule: 'hr_c', lastRun: null },
        ],
      },
    });
    expect(await resolveHomePush(rules, 'run', now)).toEqual({ to: 'rule', rule: 'hr_b' });
    const old = stub({ rules: { rules: [ran('hr_a', '2026-12-01T11:00:00Z')] } });
    expect(await resolveHomePush(old, 'run', now)).toEqual({ to: 'automations' });

    const one = stub({ health: { rows: [{ device: 'hd_door' }] } });
    expect(await resolveHomePush(one, 'generic')).toEqual({ to: 'device', device: 'hd_door' });
    const two = stub({ health: { rows: [{ device: 'hd_a' }, { device: 'hd_b' }] } });
    expect(await resolveHomePush(two, 'generic')).toEqual({ to: 'devices' });
    expect(await resolveHomePush(stub({}), 'generic')).toEqual({ to: 'devices' });

    expect(await resolveHomePush(stub({}), 'backup')).toEqual({ to: 'settings' });
    expect(await resolveHomePush(stub({}), 'approval')).toEqual({ to: 'home' });
    expect(homePushRest({ to: 'rule', rule: 'hr_b' })).toBe('/automations/hr_b');
    expect(homePushRest({ to: 'home' })).toBe('');
  });

  it('knows which Home box a tap came from', () => {
    const address = SUB.endpoint;
    const from = pushFromCode(address, 'dev_home_b');
    const senders = [
      { box: 'box-a', device: 'dev_home_a' },
      { box: 'box-b', device: 'dev_home_b' },
    ];
    expect(homeBoxOfPushFrom(address, from, senders)).toBe('box-b');
    expect(homeBoxOfPushFrom(address, pushFromCode(address, 'dev_whombat'), senders)).toBeNull();
    expect(homeBoxOfPushFrom(null, from, senders)).toBeNull();
  });

  it('says plainly when the Home box’s own Link is off', () => {
    const words = homeNotifyWords('en');
    expect(homeNotifyLinkLine(true, { home: 'Linden', owner: true }, words)).toBeNull();
    expect(homeNotifyLinkLine(false, { home: 'Linden', owner: true }, words)).toContain('Linden');
    const waiting = homeNotifyHereView(
      { status: 'on', registered: false },
      { device: 'phone', home: 'Linden' },
      words,
    );
    expect(waiting.on).toBe(true);
    expect(waiting.line).not.toBe(
      homeNotifyHereView({ status: 'on', registered: true }, { device: 'phone', home: 'Linden' }, words).line,
    );
    expect(homeNotifyHereView({ status: 'denied' }, { device: 'phone', home: 'L' }, words).openSettings).toBe(
      true,
    );
  });
});

describe('the made-up Home box’s phone messages', () => {
  it('keeps a phone while its own Link is off, and registers it once it is on', async () => {
    const home = createFakeHomeApp({ as: 'owner' });
    const app: HomeAppApi = home.session;
    const off = await registerHomeNotify(app, PHONE);
    expect(off).toMatchObject({ registered: false, link: false });
    expect(off.device).toBeUndefined();
    const listed = await app.call('notify.devices', {});
    expect(listed.link).toBe(false);
    expect(listed.devices).toEqual([
      expect.objectContaining({ way: off.way, platform: 'fcm', thisOne: true, registered: false }),
    ]);

    await app.call('ownLink.set', { on: true });
    const on = await registerHomeNotify(app, PHONE);
    expect(on).toMatchObject({ registered: true, link: true, device: FAKE_HOME_NOTIFY_DEVICE });
    expect((await app.call('notify.devices', {})).devices).toHaveLength(1);

    expect(await unregisterHomeNotify(app)).toBe(true);
    expect((await app.call('notify.devices', {})).devices).toEqual([]);
    expect(await unregisterHomeNotify(app)).toBe(false);
  });

  it('keeps the person’s own settings', async () => {
    const app = createFakeHomeApp({ as: 'member' }).session;
    expect(await app.call('notify.settings', {})).toMatchObject({ rules: true, urgent: true, link: false });
    const set = await app.call('notify.settings.set', { urgent: false });
    expect(set).toMatchObject({ rules: true, urgent: false });
    expect((await app.call('notify.settings', {})).urgent).toBe(false);
  });
});
