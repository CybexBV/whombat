import { createHash } from 'node:crypto';
import { PasskeyCheckError } from '@whombat/box-link/passkeys';
import {
  HOSTED_APP_ORIGIN,
  HOSTED_APP_RP_ID,
  PASSKEY_ANDROID_ORIGINS,
  PERSONAL_PASSKEY_IOS_ORIGIN,
  PERSONAL_PASSKEY_RP_ID,
  passkeyUserHandleBase64url,
} from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import {
  buildPasskeyRefusalEntry,
  classifyPasskeyErrorReason,
  classifyPasskeyKind,
  classifyPasskeyRoute,
  classifyPasskeySite,
  logPasskeyRefusal,
  markPasskeyRefusalLogged,
  wasPasskeyRefusalLogged,
} from './passkey-refusal-log';

const OWN_HOST = 'quiet-otter-lamp.whombat.app';
const LEAVING_HOST = 'amber-finch-leaf.whombat.app';
const OWN_HOSTS = [OWN_HOST, LEAVING_HOST];
const DEV_HOSTED = 'https://dev.whombat.example';
const HOSTED_ORIGINS = [HOSTED_APP_ORIGIN, DEV_HOSTED];
const PEER_ID = '12D3KooWBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBox11';

function fakeAuthResponse(input: { rpId: string; origin: string; userHandle?: string }) {
  const authData = Buffer.alloc(37);
  createHash('sha256').update(input.rpId, 'utf8').digest().copy(authData, 0);
  authData[32] = 0x05;
  const clientDataJSON = Buffer.from(
    JSON.stringify({ type: 'webauthn.get', challenge: 'abc', origin: input.origin }),
    'utf8',
  ).toString('base64url');
  return {
    response: {
      clientDataJSON,
      authenticatorData: authData.toString('base64url'),
      signature: 'AAAA',
      ...(input.userHandle ? { userHandle: input.userHandle } : {}),
    },
  };
}

describe('passkey refusal classification', () => {
  it('classifies session transport routes into the closed set', () => {
    expect(classifyPasskeyRoute({ via: 'relay' })).toBe('relay');
    expect(classifyPasskeyRoute({ via: 'direct', network: 'door', tls: true, page: null })).toBe('door');
    expect(
      classifyPasskeyRoute({ via: 'direct', network: 'door', tls: false, page: null, door: 'open' }),
    ).toBe('open');
    expect(classifyPasskeyRoute({ via: 'direct', network: 'tailscale', tls: true, page: null })).toBe(
      'tailscale',
    );
    expect(classifyPasskeyRoute({ via: 'direct', network: 'lan', tls: false, page: null })).toBe('lan');
    expect(classifyPasskeyRoute({ via: 'direct', network: 'loopback', tls: false, page: null })).toBe('lan');
    expect(classifyPasskeyRoute(undefined)).toBe('unknown');
  });

  it('classifies site across hosted, own address, local, native app, and unknown', () => {
    expect(
      classifyPasskeySite({
        transport: {
          via: 'direct',
          network: 'door',
          tls: true,
          page: { origin: HOSTED_APP_ORIGIN, secureContext: true },
        },
        ownHosts: OWN_HOSTS,
        hostedOrigins: HOSTED_ORIGINS,
      }),
    ).toBe('hosted');

    expect(
      classifyPasskeySite({
        transport: {
          via: 'direct',
          network: 'door',
          tls: true,
          page: { origin: DEV_HOSTED, secureContext: true },
        },
        ownHosts: OWN_HOSTS,
        hostedOrigins: HOSTED_ORIGINS,
      }),
    ).toBe('hosted');

    expect(
      classifyPasskeySite({
        transport: {
          via: 'direct',
          network: 'door',
          tls: true,
          page: { origin: `https://${OWN_HOST}`, secureContext: true },
          host: OWN_HOST,
        },
        ownHosts: OWN_HOSTS,
      }),
    ).toBe('own_address');

    expect(
      classifyPasskeySite({
        transport: {
          via: 'direct',
          network: 'lan',
          tls: false,
          page: { origin: 'http://10.100.0.5:4480', secureContext: false },
        },
      }),
    ).toBe('local');

    expect(
      classifyPasskeySite({
        transport: {
          via: 'direct',
          network: 'tailscale',
          tls: true,
          page: { origin: 'https://box.tailnet.ts.net', secureContext: true },
        },
      }),
    ).toBe('local');

    // Direct native app (page === null) is always 'app'.
    expect(
      classifyPasskeySite({
        transport: { via: 'direct', network: 'door', tls: true, page: null },
      }),
    ).toBe('app');

    // Relay native app inferred from Android origin, iOS whombat.app origin, or mobile platform.
    expect(
      classifyPasskeySite({
        transport: { via: 'relay' },
        response: fakeAuthResponse({
          rpId: HOSTED_APP_RP_ID,
          origin: PASSKEY_ANDROID_ORIGINS[0] ?? 'android:apk-key-hash:test',
        }),
      }),
    ).toBe('app');

    expect(
      classifyPasskeySite({
        transport: { via: 'relay' },
        response: fakeAuthResponse({
          rpId: PERSONAL_PASSKEY_RP_ID,
          origin: PERSONAL_PASSKEY_IOS_ORIGIN,
        }),
      }),
    ).toBe('app');

    expect(
      classifyPasskeySite({
        transport: { via: 'relay' },
        response: fakeAuthResponse({ rpId: HOSTED_APP_RP_ID, origin: HOSTED_APP_ORIGIN }),
        platform: 'ios',
      }),
    ).toBe('app');

    // Relay browser session inferred from hosted clientDataJSON origin.
    expect(
      classifyPasskeySite({
        transport: { via: 'relay' },
        response: fakeAuthResponse({ rpId: HOSTED_APP_RP_ID, origin: HOSTED_APP_ORIGIN }),
        platform: 'web',
      }),
    ).toBe('hosted');

    // Unknown origin on relay yields 'unknown'.
    expect(
      classifyPasskeySite({
        transport: { via: 'relay' },
        response: fakeAuthResponse({ rpId: HOSTED_APP_RP_ID, origin: 'https://evil.example.com' }),
      }),
    ).toBe('unknown');
  });

  it('classifies passkeyKind from stored rows and from authenticatorData rpIdHash when credential is unknown', () => {
    expect(classifyPasskeyKind({ row: { rpId: HOSTED_APP_RP_ID, ownerHandle: 'wo1:x' } })).toBe(
      'personal_hosted',
    );
    expect(classifyPasskeyKind({ row: { rpId: PERSONAL_PASSKEY_RP_ID, ownerHandle: 'wo1:x' } })).toBe(
      'personal_legacy',
    );
    expect(classifyPasskeyKind({ row: { rpId: OWN_HOST, ownerHandle: null } })).toBe('box');
    expect(classifyPasskeyKind({ row: { rpId: null, ownerHandle: 'wo1:x' } })).toBe('shared');
    expect(classifyPasskeyKind({ row: { rpId: null, ownerHandle: null } })).toBe('hosted_legacy');

    // Unknown credential (no DB row): still identifies RP ID from authenticatorData rpIdHash.
    expect(
      classifyPasskeyKind({
        row: null,
        response: fakeAuthResponse({ rpId: HOSTED_APP_RP_ID, origin: HOSTED_APP_ORIGIN }),
        ownHosts: OWN_HOSTS,
      }),
    ).toBe('personal_hosted');

    expect(
      classifyPasskeyKind({
        row: null,
        response: fakeAuthResponse({
          rpId: HOSTED_APP_RP_ID,
          origin: HOSTED_APP_ORIGIN,
          userHandle: passkeyUserHandleBase64url(PEER_ID),
        }),
        ownHosts: OWN_HOSTS,
      }),
    ).toBe('hosted_legacy');

    expect(
      classifyPasskeyKind({
        row: null,
        response: fakeAuthResponse({ rpId: PERSONAL_PASSKEY_RP_ID, origin: `https://${OWN_HOST}` }),
        ownHosts: OWN_HOSTS,
      }),
    ).toBe('personal_legacy');

    expect(
      classifyPasskeyKind({
        row: null,
        response: fakeAuthResponse({ rpId: OWN_HOST, origin: `https://${OWN_HOST}` }),
        ownHosts: OWN_HOSTS,
      }),
    ).toBe('box');

    // Another box's host does not match ownHosts and does not blindly fall back to expectedRpId.
    expect(
      classifyPasskeyKind({
        row: null,
        response: fakeAuthResponse({
          rpId: 'other-box.whombat.app',
          origin: 'https://other-box.whombat.app',
        }),
        expectedRpId: OWN_HOST,
        ownHosts: OWN_HOSTS,
      }),
    ).toBe('unknown');

    // Without a response (e.g. begin refusal), expectedRpId classifies the kind.
    expect(classifyPasskeyKind({ expectedRpId: HOSTED_APP_RP_ID, ownHosts: OWN_HOSTS })).toBe(
      'personal_hosted',
    );
    expect(classifyPasskeyKind({ expectedRpId: PERSONAL_PASSKEY_RP_ID, ownHosts: OWN_HOSTS })).toBe(
      'personal_legacy',
    );
    expect(classifyPasskeyKind({ expectedRpId: OWN_HOST, ownHosts: OWN_HOSTS })).toBe('box');
  });

  it('maps WebAuthn and PasskeyCheckError failures to stable reason codes', () => {
    expect(classifyPasskeyErrorReason(new PasskeyCheckError('id and rawId differ', 'id_mismatch'))).toBe(
      'id_mismatch',
    );
    expect(
      classifyPasskeyErrorReason(
        new Error(
          'Unexpected authentication response origin "https://secret-box.whombat.app", expected "https://app.whombat.com"',
        ),
      ),
    ).toBe('origin_mismatch');
    expect(classifyPasskeyErrorReason(new Error('Unexpected RP ID hash'))).toBe('rp_id_mismatch');
    expect(classifyPasskeyErrorReason(new Error('User verification required'))).toBe(
      'user_verification_failed',
    );
    expect(classifyPasskeyErrorReason(new Error('Response counter value 1 was lower than expected 2'))).toBe(
      'counter_replay',
    );
  });

  it('emits one structured log line with zero PII, hosts, origins, IPs, or IDs', () => {
    const info = vi.fn();
    const sensitiveHost = 'john-secret-label.whombat.app';
    const sensitiveOrigin = `https://${sensitiveHost}`;
    const sensitiveHandle = Buffer.from('wo1:secret-owner-handle-xyz', 'utf8').toString('base64url');

    const entry = logPasskeyRefusal(
      { info },
      {
        op: 'boxPasskey.enroll',
        reason: 'unknown_credential',
        transport: {
          via: 'direct',
          network: 'door',
          tls: true,
          page: { origin: sensitiveOrigin, secureContext: true },
          host: sensitiveHost,
        },
        response: fakeAuthResponse({
          rpId: sensitiveHost,
          origin: sensitiveOrigin,
          userHandle: sensitiveHandle,
        }),
        ownHosts: [sensitiveHost],
      },
    );

    expect(entry).toEqual({
      op: 'boxPasskey.enroll',
      site: 'own_address',
      passkeyKind: 'box',
      route: 'door',
      reason: 'unknown_credential',
    });
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(entry, 'passkey ceremony refused');

    const serialized = JSON.stringify(info.mock.calls[0]);
    expect(serialized).not.toContain(sensitiveHost);
    expect(serialized).not.toContain('john-secret-label');
    expect(serialized).not.toContain('https://');
    expect(serialized).not.toContain(sensitiveHandle);
    expect(Object.keys(entry).sort()).toEqual(['op', 'passkeyKind', 'reason', 'route', 'site']);
  });

  it('tracks logged errors without leaking state across distinct instances', () => {
    const first = new Error('one');
    const second = new Error('two');
    expect(wasPasskeyRefusalLogged(first)).toBe(false);
    markPasskeyRefusalLogged(first);
    expect(wasPasskeyRefusalLogged(first)).toBe(true);
    expect(wasPasskeyRefusalLogged(second)).toBe(false);
    expect(
      buildPasskeyRefusalEntry({
        op: 'enroll.passkey',
        reason: 'browser_page_must_use_box_passkey',
        transport: {
          via: 'direct',
          network: 'door',
          tls: true,
          page: { origin: `https://${OWN_HOST}`, secureContext: true },
        },
        row: { rpId: PERSONAL_PASSKEY_RP_ID, ownerHandle: 'wo1:x' },
        ownHosts: OWN_HOSTS,
      }),
    ).toEqual({
      op: 'enroll.passkey',
      site: 'own_address',
      passkeyKind: 'personal_legacy',
      route: 'door',
      reason: 'browser_page_must_use_box_passkey',
    });
  });
});
