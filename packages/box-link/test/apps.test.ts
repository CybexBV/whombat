/**
 * Both apps, Whombat and Whombat Home, use the same passkeys: the hosted app's association files name both, and every
 * box checks both apps' answers. An iPhone app's answer carries `https://<RP ID>` whichever app made it, so only the
 * Android origin, the signing key's hash, can tell the apps apart; both are signed with the release key.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  HOSTED_APP_RP_ID,
  HOSTED_APPLE_APP_SITE_ASSOCIATION,
  HOSTED_ASSET_LINKS,
  PERSONAL_PASSKEY_RP_ID,
  ZONE_ASSET_LINKS,
} from '@whombat/protocol';
import { describe, expect, it } from 'vitest';
import { boxPasskeyOrigins, homePasskeyOrigins, personalPasskeyOriginsFor } from '../src/passkeys/origins';

const WELL_KNOWN = join(import.meta.dirname, '../../../apps/web/public/.well-known');
const OWN_HOST = 'maple-otter-river.whombat.app';

const androidOrigin = (fingerprint: string) =>
  `android:apk-key-hash:${Buffer.from(fingerprint.replaceAll(':', ''), 'hex').toString('base64url')}`;

describe('both apps’ web credentials', () => {
  it('are what the hosted app serves', () => {
    const read = (file: string) => JSON.parse(readFileSync(join(WELL_KNOWN, file), 'utf8'));
    expect(read('assetlinks.json')).toEqual(JSON.parse(JSON.stringify(HOSTED_ASSET_LINKS)));
    expect(read('apple-app-site-association')).toEqual(
      JSON.parse(JSON.stringify(HOSTED_APPLE_APP_SITE_ASSOCIATION)),
    );
  });

  it('let Whombat and Home boxes accept either Android app, under both RP IDs and at a box’s own address', () => {
    const statements = [...HOSTED_ASSET_LINKS, ...ZONE_ASSET_LINKS];
    expect(new Set(statements.map((s) => s.target.package_name))).toEqual(
      new Set(['com.whombat.mobile', 'com.whombat.home']),
    );
    const verifiers = [
      boxPasskeyOrigins(OWN_HOST),
      personalPasskeyOriginsFor({ rpId: HOSTED_APP_RP_ID, hosts: [OWN_HOST], appsOnly: true }),
      personalPasskeyOriginsFor({ rpId: PERSONAL_PASSKEY_RP_ID, hosts: [OWN_HOST], appsOnly: true }),
      homePasskeyOrigins({ rpId: HOSTED_APP_RP_ID, appsOnly: true }),
      homePasskeyOrigins({ rpId: PERSONAL_PASSKEY_RP_ID, appsOnly: true }),
    ];
    for (const s of statements) {
      for (const fingerprint of s.target.sha256_cert_fingerprints) {
        for (const origins of verifiers)
          expect(origins, s.target.package_name).toContain(androidOrigin(fingerprint));
      }
    }
  });
});
