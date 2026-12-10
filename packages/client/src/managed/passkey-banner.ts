/**
 * Pure decision logic for the in-app passkey migration banner (`PasskeyMigrationBanner` on web and mobile).
 * Decides whether a Whombat or account still has older passkeys, no passkey yet, or unverified backups, and returns
 * the calm banner mode (`legacyMigrate`, `legacyMove`, `switch`, `finish`, `setup`, or `null` when done).
 */
import type { PasskeySummary } from '@whombat/protocol/session';
import type { sessionOps } from '../session/managed-ops';
import type { ControlApi, Passkey, YourKeyHint } from './control';
import { classifyBoxPasskeys, computeMigrationSummary, type MigrationBackupState } from './passkey-migration';

/** What the banner says, and what its action does. */
export type PasskeyBannerMode =
  /** An older own address, its person still has older passkeys: the guided switch at app.whombat.com. */
  | 'legacyMigrate'
  /** An older own address, already switched or invited: open this Whombat in app.whombat.com. */
  | 'legacyMove'
  /** Unified app (`app.whombat.com` / phone), older passkeys still in use: switch to one passkey. */
  | 'switch'
  /** Unified app, the one passkey is here but older ones or a backup check remain. */
  | 'finish'
  /** Unified app, no passkey anywhere yet: a welcoming first setup. */
  | 'setup';

export type BannerBackupStatus = Awaited<ReturnType<typeof sessionOps.backupStatus>>;
export type BannerKitEnvelope = Awaited<ReturnType<ControlApi['kitEnvelopes']>>[number];

/**
 * Where bringing this Whombat back stands for the one passkey, read the way the guided switch reads it, so the banner
 * goes away exactly when the switch calls this Whombat done. Kept on this Whombat (or a status it couldn't give):
 * nothing to check.
 */
export function bannerBackupState(
  status: BannerBackupStatus | null,
  unifiedId: string | null,
): MigrationBackupState {
  if (!status?.status?.destination.configured || status.status.destination.kind === 'local') return 'none';
  const bringBack = status.summary.bringBack;
  if (!bringBack || bringBack.state === 'none' || bringBack.state === 'paper_only') return 'none';
  if (unifiedId && Array.isArray(bringBack.verifiedCredentialIds))
    return bringBack.verifiedCredentialIds.includes(unifiedId) ? 'verified' : 'unverified';
  if (bringBack.setup === 'verified' || (bringBack.state === 'ready' && bringBack.verifiedAt != null))
    return 'verified';
  return 'unverified';
}

export interface PasskeyBannerFacts {
  /** On a Whombat's older own address (`<name>.whombat.app`), or inside the unified app (`app.whombat.com` / phone). */
  place: 'legacy' | 'unified';
  member: boolean;
  /** The caller's own passkeys on this Whombat; null when the list couldn't be read. */
  mine: readonly PasskeySummary[] | null;
  backup: BannerBackupStatus | null;
  /** The account's one-passkey hint: null when it has none, undefined when the account couldn't be asked. */
  yourKey?: YourKeyHint | null | undefined;
  /** The account's passkeys at app.whombat.com; null when unknown. */
  controlPasskeys?: readonly Passkey[] | null;
  /** The account's passkey-locked recovery kits; null when unknown. */
  kitEnvelopes?: readonly BannerKitEnvelope[] | null;
  peerId?: string | null;
  protocolMinor?: number | null;
}

function kitRef(k: BannerKitEnvelope) {
  return {
    credentialId: k.credentialId,
    rpId: k.rpId ?? null,
    appliancePeerId: k.appliance,
    applianceName: k.whombatName,
    generation: k.generation,
  };
}

/** Which banner mode to show, or null for none. Pure: web and mobile hooks read the facts, this decides. */
export function passkeyBannerMode(f: PasskeyBannerFacts): PasskeyBannerMode | null {
  if (f.place === 'unified' && f.member) return null;
  if (f.place === 'legacy' && (f.member || f.mine === null)) return 'legacyMove';
  if (f.mine === null) return null;
  const classified = classifyBoxPasskeys(f.mine);
  const unifiedIds = classified.unified.map((p) => p.id);
  const unifiedId =
    f.yourKey && unifiedIds.includes(f.yourKey.credentialId)
      ? f.yourKey.credentialId
      : (unifiedIds[0] ?? null);
  const controlKnown = f.place === 'unified' && f.controlPasskeys != null;
  const summary = computeMigrationSummary({
    boxes: [
      {
        device: 'this',
        peerId: f.peerId ?? null,
        name: 'this',
        kind: 'whombat',
        host: null,
        enrolled: true,
        reachable: true,
        protocolMinor: f.protocolMinor ?? null,
        passkeys: f.mine,
        backupState: bannerBackupState(f.backup, unifiedId),
      },
    ],
    yourKey: f.yourKey ?? null,
    // Unknown Control lists leave the account's older keys out of the decision rather than nagging on a guess.
    controlPasskeys: controlKnown ? (f.controlPasskeys ?? []) : [],
    kitEnvelopes: controlKnown ? (f.kitEnvelopes ? f.kitEnvelopes.map(kitRef) : null) : [],
  });
  const box = summary.boxes[0];
  const boxDone = !box || box.status === 'done';
  if (f.place === 'legacy') return boxDone ? 'legacyMove' : 'legacyMigrate';
  // Waiting on an update of this Whombat: nothing the person can do from here yet.
  if (box?.status === 'needs_update') return null;
  const accountWithoutKey = f.yourKey === null;
  const accountOlderKeys = controlKnown ? summary.legacyControlPasskeys.length : 0;
  if (boxDone && !accountWithoutKey && accountOlderKeys === 0) return null;
  if (box?.hasUnifiedKey) return 'finish';
  const olderSomewhere =
    classified.allLegacy.length > 0 ||
    classified.adoptableShared.length > 0 ||
    (controlKnown && (f.controlPasskeys ?? []).some((p) => p.id !== f.yourKey?.credentialId));
  return olderSomewhere ? 'switch' : 'setup';
}
