/** A portable recovery kit for one Home. Only the encrypted file crosses devices. */
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { fromBase64url, openKitWithKey, sealKitWithKey, toBase64url } from '@whombat/core/backup';
import {
  type HomeCallOutput,
  Name,
  PeerIdString,
  PersonalPasskeyRpId,
  RecoveryCode,
  shortFingerprint,
} from '@whombat/home-api/v2';
import { fingerprint } from '@whombat/secure-channel';
import { z } from 'zod';
import type { PasskeyPlatform } from '../managed/passkeys';
import type { HomeAppApi } from './api';

export const HOME_KIT_MAX_BYTES = 4096;
export const HOME_CODE_TTL_MS = 120_000;
const KIND = 'whombat.home-recovery/1';
const PRF_DOMAIN = 'whombat home recovery PRF 1';
const KEY_DOMAIN = utf8ToBytes('whombat home recovery key 1');

function canonical(value: string) {
  const bytes = fromBase64url(value);
  return !!bytes?.length && toBase64url(bytes) === value;
}

const Credential = z.string().max(1364).refine(canonical);
const Kit = z.strictObject({
  kind: z.literal(KIND),
  box: PeerIdString,
  rpId: PersonalPasskeyRpId,
  credentialId: Credential,
  envelope: z
    .string()
    .regex(/^wbkit1\.[A-Za-z0-9_-]{32}\.[A-Za-z0-9_-]+$/)
    .refine((value) => canonical(value.split('.')[2] ?? '')),
});
const Contents = z.strictObject({ name: Name, recoveryCode: RecoveryCode });
type Kit = z.infer<typeof Kit>;
type RpId = Kit['rpId'];
type Platform = Pick<PasskeyPlatform, 'prf'> | null;
export type HomeBackupIdentity = { box: string; name: string };
export type HomeBackup = HomeCallOutput<'backup.list'>['backups'][number];

export class HomeKitError extends Error {
  constructor(readonly problem: 'code' | 'passkey' | 'unsupported' | 'invalid' | 'expired') {
    super(problem);
  }
}

/** Reject oversized files and unknown formats before requesting any credential. */
export function readHomeKit(text: string): Kit {
  if (text.length <= HOME_KIT_MAX_BYTES) {
    try {
      return Kit.parse(JSON.parse(text));
    } catch {
      // A file or a parser error may contain a secret. Never pass either to the UI.
    }
  }
  throw new HomeKitError('invalid');
}

/** Names can come from shared storage. Keep them on one line and out of the key's text direction. */
export function backupDisplayName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Z}]+/gu, ' ').trim();
}

export function homeBackupLabel(home: HomeBackupIdentity): string {
  const key = shortFingerprint(fingerprint(home.box));
  const name = backupDisplayName(home.name);
  return !name || name === key ? key : `${name} · ${key}`;
}

/** Keep the code between two deliberate taps out of the view model and mutation cache. */
function pendingCode(code: string) {
  const bytes = utf8ToBytes(RecoveryCode.parse(code));
  const expires = Date.now() + HOME_CODE_TTL_MS;
  const forget = () => bytes.fill(0);
  return {
    forget,
    take() {
      // Backgrounded phones and tabs can delay timers until after the next tap.
      if (Date.now() >= expires) forget();
      if (!bytes[0]) throw new HomeKitError('expired');
      const value = String.fromCharCode(...bytes);
      forget();
      return value;
    },
  };
}

/**
 * The authenticator input is specific to Home recovery and this source box. The fixed-order header is
 * both the HKDF context and the authenticated data. The file cannot choose an arbitrary PRF salt or RP.
 */
async function withHomeKey<T>(
  platform: Platform,
  box: string,
  rpId: RpId,
  credentialIds: readonly string[],
  use: (credentialId: string, key: Uint8Array, context: string) => T,
): Promise<T> {
  if (!platform?.prf) throw new HomeKitError('unsupported');
  const salt = sha256(utf8ToBytes(`${PRF_DOMAIN}:${box}`));
  const got = await platform.prf({ rpId, credentialIds, salt });
  try {
    if (got?.output?.length !== 32) throw new HomeKitError('unsupported');
    if (!credentialIds.includes(got.credentialId)) throw new HomeKitError('invalid');
    const context = JSON.stringify([KIND, box, rpId, got.credentialId]);
    const key = hkdf(sha256, got.output, KEY_DOMAIN, utf8ToBytes(context), 32);
    try {
      return use(got.credentialId, key, context);
    } finally {
      key.fill(0);
    }
  } finally {
    got?.output?.fill(0);
  }
}

/** Check the current key on the source Home. Only its owner's linked Whombat passkeys may lock the file. */
export async function prepareHomeKit(
  app: HomeAppApi,
  source: HomeBackupIdentity,
  recoveryCode: string,
  rp: string,
) {
  const { box, name } = source;
  const rpId = PersonalPasskeyRpId.parse(rp);
  if (!RecoveryCode.safeParse(recoveryCode).success) throw new HomeKitError('code');
  const begin = await app.call('personalPasskey.begin', { rpId });
  const ids = begin.excludeCredentialIds.filter((id) => Credential.safeParse(id).success);
  if (begin.appliance !== box || begin.rpId !== rpId || !ids.length) throw new HomeKitError('passkey');
  const checked = await app.call('backup.recovery.check', { recoveryCode });
  if (!checked.valid) throw new HomeKitError('code');
  const pending = pendingCode(recoveryCode);
  return {
    forget: pending.forget,
    // Start the authenticator in the button's own gesture, after the network round trips.
    lock: (platform: Platform) =>
      withHomeKey(platform, box, rpId, ids, (credentialId, key, context) => {
        const contents = Contents.parse({ name, recoveryCode: pending.take() });
        const envelope = sealKitWithKey(JSON.stringify(contents), key, context);
        return JSON.stringify(Kit.parse({ kind: KIND, box, rpId, credentialId, envelope }));
      }),
  };
}

/**
 * A replacement Home has a different current key. Only the original passkey opens the old code locally.
 * Show the authenticated origin and the intended destination before sending anything to the destination.
 */
export async function reviewHomeRestore(
  app: HomeAppApi,
  destination: HomeBackupIdentity,
  backup: HomeBackup,
  method: { kit: Kit; platform: Platform } | { recoveryCode: string },
) {
  const { name } = backup;
  let source: HomeBackupIdentity | null = null;
  let pending: ReturnType<typeof pendingCode>;
  if ('kit' in method) {
    const { box, rpId, credentialId, envelope } = method.kit;
    const opened = await withHomeKey(method.platform, box, rpId, [credentialId], (_, key, context) => {
      const plain = openKitWithKey(envelope, key, context);
      if (!plain) throw new HomeKitError('invalid');
      try {
        return Contents.parse(JSON.parse(plain));
      } catch {
        throw new HomeKitError('invalid');
      }
    });
    source = { box, name: opened.name };
    pending = pendingCode(opened.recoveryCode);
  } else {
    pending = pendingCode(method.recoveryCode);
  }
  return {
    source: source && homeBackupLabel(source),
    destination: homeBackupLabel(destination),
    moving: !!source && source.box !== destination.box,
    forget: pending.forget,
    // The chosen file, session and code are fixed at review. Never retry an uncertain restore.
    confirm: () => app.call('backup.restore', { name, recoveryCode: pending.take() }),
  };
}
