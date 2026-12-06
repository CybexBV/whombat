/**
 * Single-file persistence for a paired Whombat Home box (docs/decisions/home.md).
 *
 * Whombat stores nothing about Home in Postgres, backups or reserved names: all pairing state
 * (the Home box's pinned Ed25519 key and address, who paired it and when, and Whombat's own
 * dedicated link key) lives in one mode-0600 JSON file under `WHOMBAT_HOME`. Unpairing deletes
 * the file completely so no data remains behind.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type BoxHandle,
  Fingerprint,
  HomeApiVersion,
  Name,
  PeerIdString,
  Timestamp,
  Version,
} from '@whombat/home-api';
import { deserializeIdentity, fingerprint, type Identity, serializeIdentity } from '@whombat/secure-channel';
import { z } from 'zod';

export const DEFAULT_HOME_BOX_PORT = 4790;
export const HOME_BOX_PAIRING_FILENAME = 'home-box-pairing.json';

export const HomeBoxPairingRecord = z.strictObject({
  schemaVersion: z.literal(1),
  /** Whombat's dedicated Ed25519 link identity for this pairing, serialized as base64. */
  whombatLinkKeyBase64: z.string().min(1),
  /** The paired Home box's pinned Ed25519 PeerId (`12D3KooW...`). */
  homeBoxKey: PeerIdString,
  /** Derived 125-bit fingerprint, checked against `homeBoxKey` on load. */
  homeBoxFingerprint: Fingerprint,
  /** Last known LAN IPv4 address of the Home box. */
  address: z.ipv4(),
  /** TCP port of the Home box pairing/link listener (default 4790). */
  port: z.number().int().min(1).max(65_535),
  homeBoxVersion: Version.nullable(),
  homeBoxApi: HomeApiVersion.nullable(),
  pairedAt: Timestamp,
  pairedBy: Name,
});
export type HomeBoxPairingRecord = z.infer<typeof HomeBoxPairingRecord>;

export interface LoadedHomeBoxPairing {
  readonly record: HomeBoxPairingRecord;
  readonly whombatIdentity: Identity;
  readonly boxHandle: BoxHandle;
}

/** First 8 characters of a fingerprint without hyphens, lowercase (matches mDNS `box=`). */
export function boxHandleFromFingerprint(fp: Fingerprint): BoxHandle {
  return fp.replace(/-/g, '').slice(0, 8).toLowerCase();
}

/** Path to Whombat's single Home box pairing file. */
export function homeBoxPairingPath(whombatHome: string): string {
  return join(whombatHome, HOME_BOX_PAIRING_FILENAME);
}

/** Encodes a `@whombat/secure-channel` Identity for storage in `home-box-pairing.json`. */
export function encodeLinkIdentity(identity: Identity): string {
  return Buffer.from(serializeIdentity(identity)).toString('base64');
}

/** Reads and validates the pairing file, or returns `null` if no Home box is paired. */
export function loadHomeBoxPairing(filePath: string): LoadedHomeBoxPairing | null {
  if (!existsSync(filePath)) return null;
  const raw = readFileSync(filePath, 'utf8');
  const record = HomeBoxPairingRecord.parse(JSON.parse(raw));
  const derivedFp = fingerprint(record.homeBoxKey);
  if (derivedFp !== record.homeBoxFingerprint) {
    throw new Error('Stored home-box-pairing.json fingerprint does not match homeBoxKey');
  }
  const whombatIdentity = deserializeIdentity(
    new Uint8Array(Buffer.from(record.whombatLinkKeyBase64, 'base64')),
  );
  return {
    record,
    whombatIdentity,
    boxHandle: boxHandleFromFingerprint(derivedFp),
  };
}

/** Writes the pairing file atomically with mode 0600. */
export function saveHomeBoxPairing(filePath: string, record: HomeBoxPairingRecord): LoadedHomeBoxPairing {
  const validated = HomeBoxPairingRecord.parse(record);
  const derivedFp = fingerprint(validated.homeBoxKey);
  if (derivedFp !== validated.homeBoxFingerprint) {
    throw new Error('homeBoxFingerprint does not match homeBoxKey');
  }
  const whombatIdentity = deserializeIdentity(
    new Uint8Array(Buffer.from(validated.whombatLinkKeyBase64, 'base64')),
  );
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(validated, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, filePath);
  return {
    record: validated,
    whombatIdentity,
    boxHandle: boxHandleFromFingerprint(derivedFp),
  };
}

/** Deletes the pairing file cleanly so unpairing leaves nothing behind. */
export function deleteHomeBoxPairing(filePath: string): void {
  rmSync(filePath, { force: true });
}
