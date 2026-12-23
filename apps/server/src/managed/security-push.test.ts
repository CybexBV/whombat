import { describe, expect, it } from 'vitest';
import { appPageTarget, noticeHandleGroups, SECURITY_NOTICES, SecurityPushes } from './security-push';

const refOf = (what: string) => `ref(${what})`;

describe('security pushes', () => {
  it('sends one generic notice to a shared phone when either account turned previews off', () => {
    const recipients = [
      { handle: 'shared', locale: 'nl', previews: true },
      { handle: 'shared', locale: 'en', previews: false },
      { handle: 'private', locale: 'nl', previews: true },
    ];
    for (const order of [recipients, recipients.toReversed()]) {
      const grouped = noticeHandleGroups(order);
      expect(grouped.size).toBe(2);
      expect(grouped.get(null)).toEqual(['shared']);
      expect(grouped.get('nl')).toEqual(['private']);
    }
  });

  it('open the page a push is about, only for the accounts it went to and while it lives', () => {
    const sent = new SecurityPushes(1000);
    sent.remember('passkey-enrolled:ep_1', ['acc_mara'], SECURITY_NOTICES.passkeyEnrolled.path, 0);
    const ref = refOf('passkey-enrolled:ep_1');
    expect(sent.resolve(ref, 'acc_mara', 500, refOf)?.path).toContain('section=devices');
    expect(sent.resolve(ref, 'acc_joris', 500, refOf)).toBeNull();
    expect(sent.resolve('ref(other)', 'acc_mara', 500, refOf)).toBeNull();
    expect(sent.resolve(ref, 'acc_mara', 1500, refOf)).toBeNull();
  });

  it('every notice fits a push preview and names a Settings page', () => {
    for (const notice of Object.values(SECURITY_NOTICES)) {
      expect([...notice.title].length).toBeLessThanOrEqual(80);
      expect([...notice.body].length).toBeLessThanOrEqual(160);
      expect(notice.path).toMatch(/^\/settings\?tab=(?:appliance|security)/);
    }
    expect(SECURITY_NOTICES.passkeyRegistered.path).toBe('/settings?tab=appliance&section=devices');
    expect(SECURITY_NOTICES.connectionsShared.path).toBe('/settings?tab=security&part=audit');
    expect(appPageTarget('hq', 'https://app.test/', '/settings?tab=appliance')).toEqual({
      burrow: 'hq',
      link: { type: 'external', url: 'https://app.test/settings?tab=appliance' },
    });
    expect(
      appPageTarget(
        'hq',
        'https://app.test/',
        '/settings?tab=appliance&section=about#remote-help',
        '12D3KooWBox',
      ),
    ).toEqual({
      burrow: 'hq',
      link: {
        type: 'external',
        url: 'https://app.test/settings?tab=appliance&section=about&box=12D3KooWBox#remote-help',
      },
    });
  });
});
