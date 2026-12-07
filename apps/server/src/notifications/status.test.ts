import { DEFAULT_NOTIFICATION_PREFERENCES, NotificationsStatusOutput } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { type EndpointFacts, type NotificationFacts, notificationsAnswer } from './status';

const NOW = new Date('2026-12-07T21:30:00Z');

const endpoint = (over: Partial<EndpointFacts>): EndpointFacts => ({
  label: 'Pixel',
  platform: 'android',
  createdAt: new Date('2026-11-01T10:00:00Z'),
  lastSeenAt: null,
  accountPush: false,
  boxToken: false,
  boxPush: false,
  ...over,
});

const facts = (over: Partial<NotificationFacts> = {}): NotificationFacts => ({
  now: NOW,
  timeZone: 'Europe/Amsterdam',
  prefs: DEFAULT_NOTIFICATION_PREFERENCES,
  endpoints: [],
  devices: [],
  chats: [],
  onScreen: [],
  olderAppOpen: false,
  linkOn: true,
  email: { available: false, link: null },
  ...over,
});

describe('notifications_status', () => {
  it('says an app gets no pushes while Whombat Link is off, though it signed up', () => {
    const out = notificationsAnswer(
      facts({
        linkOn: false,
        endpoints: [
          endpoint({ label: 'Pixel', boxToken: true, boxPush: true }),
          endpoint({ label: 'iPhone', platform: 'ios', accountPush: true }),
        ],
      }),
    );
    expect(out.devices.map((d) => [d.name, d.pushes])).toEqual([
      ['Pixel', false],
      ['iPhone', false],
    ]);
    expect(out.devices[0]?.via).toContain('Link is off');
  });

  it('lists devices that get pushes first, each with how, and never a token', () => {
    const out = notificationsAnswer(
      facts({
        endpoints: [
          endpoint({ label: 'Laptop', platform: 'web', lastSeenAt: new Date('2026-12-07T20:00:00Z') }),
          endpoint({ label: 'Pixel', boxToken: true, boxPush: true }),
          endpoint({ label: 'iPhone', platform: 'ios', accountPush: true }),
          endpoint({ label: 'Waiting', boxToken: true }),
        ],
        devices: [
          {
            name: null,
            platform: 'web',
            provider: 'webpush',
            createdAt: new Date('2026-10-01T10:00:00Z'),
            lastSeenAt: null,
          },
        ],
      }),
    );
    expect(NotificationsStatusOutput.parse(out)).toEqual(out);
    expect(out.devices.map((d) => [d.name, d.pushes])).toEqual([
      ['Pixel', true],
      ['iPhone', true],
      ['web browser', true],
      ['Laptop', false],
      ['Waiting', false],
    ]);
    expect(out.devices[0]?.via).toContain('Link');
    expect(out.devices[3]?.lastSeen).toMatch(/^2026-12-07T21:00/);
    expect(JSON.stringify(out)).not.toMatch(/token|handle/i);
    expect(out.note).not.toMatch(/No device/);
  });

  it('says when no device can get pushes', () => {
    expect(notificationsAnswer(facts({ endpoints: [endpoint({})] })).note).toMatch(/No device/);
  });

  it('says what holds pushes back now', () => {
    const out = notificationsAnswer(
      facts({
        prefs: {
          ...DEFAULT_NOTIFICATION_PREFERENCES,
          dndUntil: '2026-12-08T07:00:00.000Z',
          schedule: { enabled: true, start: '22:00', end: '08:00', days: ['mon'] },
          previews: false,
        },
        onScreen: [{ where: '#general', thread: true }],
        olderAppOpen: true,
      }),
    );
    expect(out.heldNow.doNotDisturbUntil).toMatch(/^2026-12-08T08:00/);
    // 22:30 on a Monday in Amsterdam: inside the quiet hours.
    expect(out.heldNow.quietHours).toBe(true);
    expect(out.heldNow.quietHoursSet).toEqual({ from: '22:00', to: '08:00', days: ['mon'] });
    expect(out.heldNow.onScreen).toEqual([{ where: '#general', thread: true }]);
    expect(out.heldNow.olderAppOpen).toBe(true);
    expect(out.previews).toBe(false);
  });

  it('leaves out what isn’t set', () => {
    const out = notificationsAnswer(
      facts({
        prefs: { ...DEFAULT_NOTIFICATION_PREFERENCES, dndUntil: '2026-12-07T08:00:00.000Z' },
        email: { available: true, link: { offline: true, notifications: false } },
      }),
    );
    expect(out.heldNow.doNotDisturbUntil).toBeUndefined();
    expect(out.heldNow.quietHoursSet).toBeUndefined();
    expect(out.heldNow.quietHours).toBe(false);
    expect(out.email).toEqual({
      available: true,
      digest: 'hourly',
      link: { offlineWarning: true, notifications: false },
    });
  });
});
