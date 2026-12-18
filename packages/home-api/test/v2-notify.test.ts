/** Home API 2.8: per-person push registration and notification settings (`notify.ts`), checked against Whombat's `NativePushToken`. */
import { NativePushToken, nativePushTokenComplete, PushTokenSetInput } from '@whombat/protocol';
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, NOTIFY_STATES, NOTIFY_TOKENS, PEOPLE_2_8_LIVE } from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  HOME_API,
  HOME_CALLS,
  HOME_NOTIFY_APP_MINOR,
  HOME_NOTIFY_MINOR,
  HOME_REMOTE_HELP_MINOR,
  HomeLiveMessage,
  HomePushToken,
  homePushTokenComplete,
  liveForMinor,
  NotifyDevicesOutput,
  NotifyRegisterOutput,
  NotifySettings,
  readCall,
} from '../src/v2/index.js';

const NOTIFY_CALLS = [
  'notify.devices',
  'notify.register',
  'notify.unregister',
  'notify.settings',
  'notify.settings.set',
] as const;

const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;

describe('Home API 2.8: per-person phone notifications', () => {
  it('is 2.8, and its five calls are for every person in their own sealed session', () => {
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_NOTIFY_MINOR);
    expect(HOME_NOTIFY_MINOR).toBe(HOME_REMOTE_HELP_MINOR + 1);
    for (const name of NOTIFY_CALLS) {
      expect(HOME_CALLS[name].since, name).toBe(HOME_NOTIFY_MINOR);
      expect(HOME_CALLS[name].answeredBy, name).toBe('home_box');
      expect(HOME_CALLS[name].screens || HOME_CALLS[name].agents, name).toBe(false);
      expect(askerRefusal(name, person('member')), name).toBeNull();
      expect(askerRefusal(name, person('admin')), name).toBeNull();
      expect(askerRefusal(name, person('owner')), name).toBeNull();
      expect(askerRefusal(name, { who: 'screen', jobs: ['screens'] })?.code, name).toBe('not_allowed');
      expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: ['agents'] })?.code, name).toBe(
        'not_allowed',
      );
    }
    expect(NOTIFY_CALLS.filter((n) => HOME_CALLS[n].changes !== 'nothing')).toEqual([
      'notify.register',
      'notify.unregister',
      'notify.settings.set',
    ]);
  });

  it('is unknown to an asker or a Home box below 2.8', () => {
    const older = HOME_NOTIFY_MINOR - 1;
    for (const name of NOTIFY_CALLS) {
      const input = CALL_EXAMPLES[name].input;
      expect(readCall('home_box', name, input, older, HOME_NOTIFY_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, input, HOME_NOTIFY_MINOR, older).ok, name).toBe(false);
      expect(readCall('home_box', name, input, HOME_NOTIFY_MINOR, HOME_NOTIFY_MINOR).ok, name).toBe(true);
    }
  });

  it('mirrors Whombat’s NativePushToken exactly for APNs, FCM and Web Push', () => {
    for (const [label, token] of Object.entries(NOTIFY_TOKENS)) {
      expect(HomePushToken.parse(token), label).toEqual(token);
      expect(NativePushToken.parse(token), label).toEqual(token);
      expect(PushTokenSetInput.parse({ token }), label).toEqual({ token });
      expect(homePushTokenComplete(token), label).toBe(true);
      expect(nativePushTokenComplete(token), label).toBe(true);
    }
    const invalidTokens = [
      { ...NOTIFY_TOKENS.webpush, webPush: undefined },
      { ...NOTIFY_TOKENS.webpush, token: 'http://push.example.com/sub/123456' },
      { ...NOTIFY_TOKENS.apns, webPush: NOTIFY_TOKENS.webpush.webPush },
      { ...NOTIFY_TOKENS.fcm, token: 'short' },
    ];
    for (const bad of invalidTokens) {
      expect(HomePushToken.safeParse(bad).success).toBe(false);
    }
  });

  it('names the receiving app from 2.44 and still reads devices from an older box', () => {
    const old = NotifyDevicesOutput.parse(CALL_EXAMPLES['notify.devices'].output);
    expect(old.devices[0]).not.toHaveProperty('app');
    for (const app of ['home', 'whombat', 'browser']) {
      const current = NotifyDevicesOutput.parse({ ...old, devices: [{ ...old.devices[0], app }] });
      expect(current.devices[0]?.app).toBe(app);
      expect(answerForMinor('notify.devices', current, HOME_NOTIFY_APP_MINOR - 1)).toEqual(old);
      expect(answerForMinor('notify.devices', current, HOME_NOTIFY_APP_MINOR)).toEqual(current);
    }
    expect(
      NotifyDevicesOutput.safeParse({ ...old, devices: [{ ...old.devices[0], app: 'unknown' }] }).success,
    ).toBe(false);
  });

  it('says when the box’s own Link is off (token kept locally, no pushes sent)', () => {
    expect(NotifyRegisterOutput.parse(NOTIFY_STATES.registeredLinkOff)).toEqual({
      way: NOTIFY_STATES.registeredLinkOff.way,
      registered: false,
      link: false,
    });
    expect(NotifyDevicesOutput.parse(NOTIFY_STATES.devicesLinkOff).link).toBe(false);
    expect(NotifySettings.parse(NOTIFY_STATES.settingsLinkOff).link).toBe(false);
    // Unregistering with no `way` clears the current session's device.
    expect(readCall('home_box', 'notify.unregister', {}, HOME_NOTIFY_MINOR, HOME_NOTIFY_MINOR)).toEqual({
      ok: true,
      call: 'notify.unregister',
      input: {},
    });
  });

  it('strips notify from changed live messages for askers below 2.8', () => {
    const msg = HomeLiveMessage.parse(PEOPLE_2_8_LIVE.notify);
    expect(liveForMinor(msg, HOME_NOTIFY_MINOR)).toEqual(msg);
    expect(liveForMinor(msg, HOME_NOTIFY_MINOR - 1)).toBeNull();
    const mixed = HomeLiveMessage.parse({ kind: 'changed', what: ['notify', 'you'] });
    expect(liveForMinor(mixed, HOME_NOTIFY_MINOR - 1)).toEqual({ kind: 'changed', what: ['you'] });
  });
});
