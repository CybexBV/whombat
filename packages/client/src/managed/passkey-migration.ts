/**
 * Unified `app.whombat.com` login & single-passkey migration logic. Pure (no I/O, no DOM):
 * classifies passkeys across a person's Whombats and Whombat Home boxes, tracks per-box migration progress,
 * and computes the strictly guarded password-manager cleanup list so no offline or unverified box is ever stranded.
 */
import { HOME_PASSKEY_MINOR } from '@whombat/home-api/v2';
import {
  HOSTED_APP_RP_ID,
  ownerPublicKey,
  PERSONAL_PASSKEY_RP_ID,
  UNIFIED_LOGIN_MINOR,
} from '@whombat/protocol/session';
import {
  type ControlApi,
  ControlError,
  type Passkey,
  type SetYourKeyBody,
  type YourKeyHint,
} from './control';

export type PasskeyBucket =
  | 'unified'
  | 'adoptable_shared'
  | 'legacy_personal'
  | 'box_host'
  | 'legacy_account';

export interface BoxPasskeyLike {
  id: string;
  name: string;
  rpId?: string | null;
  ownerHandle?: string | null;
}

function hasValidOwnerHandle(ownerHandle: string | null | undefined): boolean {
  return typeof ownerHandle === 'string' && ownerPublicKey(ownerHandle) !== null;
}

/** Classifies a single passkey row from `passkeys.list`. */
export function classifyBoxPasskey(p: Pick<BoxPasskeyLike, 'rpId' | 'ownerHandle'>): PasskeyBucket {
  const isOwnerHandle = hasValidOwnerHandle(p.ownerHandle);
  if (p.rpId === HOSTED_APP_RP_ID) return 'unified';
  if (p.rpId === PERSONAL_PASSKEY_RP_ID) return 'legacy_personal';
  if (p.rpId === null || p.rpId === undefined) {
    return isOwnerHandle ? 'adoptable_shared' : 'legacy_account';
  }
  return 'box_host';
}

export interface ClassifiedBoxPasskeys {
  unified: BoxPasskeyLike[];
  adoptableShared: BoxPasskeyLike[];
  legacyPersonal: BoxPasskeyLike[];
  boxHost: BoxPasskeyLike[];
  legacyAccount: BoxPasskeyLike[];
  /** Explicit legacy passkeys (`whombat.app` and `<box>.whombat.app`) that `retireLegacy` will remove on the box. */
  allLegacy: BoxPasskeyLike[];
}

export function classifyBoxPasskeys(passkeys: readonly BoxPasskeyLike[]): ClassifiedBoxPasskeys {
  const unified: BoxPasskeyLike[] = [];
  const adoptableShared: BoxPasskeyLike[] = [];
  const legacyPersonal: BoxPasskeyLike[] = [];
  const boxHost: BoxPasskeyLike[] = [];
  const legacyAccount: BoxPasskeyLike[] = [];
  for (const p of passkeys) {
    switch (classifyBoxPasskey(p)) {
      case 'unified':
        unified.push(p);
        break;
      case 'adoptable_shared':
        adoptableShared.push(p);
        break;
      case 'legacy_personal':
        legacyPersonal.push(p);
        break;
      case 'box_host':
        boxHost.push(p);
        break;
      case 'legacy_account':
        legacyAccount.push(p);
        break;
    }
  }
  return {
    unified,
    adoptableShared,
    legacyPersonal,
    boxHost,
    legacyAccount,
    // Null-`rpId` rows are hosted-app (`app.whombat.com`) keys (other shared or phone keys) and stay live.
    allLegacy: [...legacyPersonal, ...boxHost],
  };
}

export type MigrationBoxKind = 'whombat' | 'homebox';

export type MigrationBoxStatus =
  | 'locked'
  | 'open'
  | 'backups_pending'
  | 'ready_to_retire'
  | 'done'
  | 'offline'
  | 'needs_update';

export type MigrationBackupState = 'none' | 'unverified' | 'verified' | 'unknown';

export interface MigrationBoxInput {
  device: string;
  /** Peer ID when known (for matching stored recovery kit envelopes). */
  peerId?: string | null;
  name: string;
  kind: MigrationBoxKind;
  host: string | null;
  enrolled: boolean;
  reachable: boolean;
  protocolMinor?: number | null;
  /** Owner's live passkeys on this box (null when locked, offline, inspection failed, or a Home box). */
  passkeys?: readonly BoxPasskeyLike[] | null;
  /** Explicit flag for Home boxes or boxes just linked in this session. */
  hasUnifiedKey?: boolean;
  backupState?: MigrationBackupState;
  /** Set once `personalPasskey.retireLegacy` succeeded (or no older keys existed). */
  legacyRetired?: boolean;
  /** Set when a `whombat.app` personal passkey was observed or retired on this box. */
  hadLegacyPersonal?: boolean;
  /** Optional metadata for avatar / visual rendering. */
  purpose?: string | null;
  accent?: string | null;
}

export interface MigrationKitEnvelopeRef {
  credentialId: string;
  rpId?: string | null;
  appliancePeerId?: string | null;
  applianceName?: string | null;
  generation?: number | null;
}

export interface LegacyPasskeyRef {
  id: string;
  rpId: string | null;
  name: string;
  domain: string;
  bucket: Exclude<PasskeyBucket, 'unified'>;
}

export interface MigrationBoxPlan {
  device: string;
  name: string;
  kind: MigrationBoxKind;
  host: string | null;
  enrolled: boolean;
  reachable: boolean;
  status: MigrationBoxStatus;
  hasUnifiedKey: boolean;
  unifiedCredentialIds: string[];
  adoptableCredentialIds: string[];
  legacyPasskeys: LegacyPasskeyRef[];
  supportsRetireLegacy: boolean;
  needsBackupVerify: boolean;
  canRetireLegacy: boolean;
  purpose: string | null;
  accent: string | null;
}

export type CleanupHoldReason =
  | 'box_offline'
  | 'box_locked'
  | 'backups_unverified'
  | 'legacy_not_retired'
  | 'needs_update'
  | 'retired_backup_kit'
  | 'invited_or_other_browser';

export interface CleanupDomainEntry {
  domain: string;
  reason: 'whombat_app_legacy' | 'box_subdomain' | 'older_account_passkey';
  boxNames: string[];
  credentialCount: number;
  /** Distinct older passkey names when domain is `app.whombat.com`, so the user never deletes the active one. */
  olderNames?: string[];
}

export interface CleanupHoldDetail {
  reason: CleanupHoldReason;
  boxNames: string[];
}

export interface CleanupHoldEntry {
  domain: string;
  reason: CleanupHoldReason;
  boxNames: string[];
  /** Per-reason breakdown when a shared domain is held by multiple boxes in different states. */
  details?: CleanupHoldDetail[];
}

export interface PasswordManagerCleanupPlan {
  keep: {
    domain: typeof HOSTED_APP_RP_ID;
    credentialId: string | null;
    label: string;
  };
  safeToDelete: CleanupDomainEntry[];
  keepForNow: CleanupHoldEntry[];
  /** True whenever `whombat.app` is listed under `safeToDelete`: remind the person about invited Whombats on other devices. */
  whombatAppInviteWarning: boolean;
}

export type MigrationKeyAction = 'reuse' | 'adopt' | 'create';

export type MigrationOverallStatus =
  | 'not_needed'
  | 'needed'
  | 'in_progress'
  | 'complete_with_holds'
  | 'complete';

export interface MigrationSummary {
  overall: MigrationOverallStatus;
  shouldPromptMigration: boolean;
  keyAction: MigrationKeyAction;
  targetCredentialId: string | null;
  boxes: MigrationBoxPlan[];
  counts: {
    total: number;
    done: number;
    remaining: number;
    offline: number;
    locked: number;
    open: number;
    backupsPending: number;
    readyToRetire: number;
    needsUpdate: number;
  };
  legacyControlPasskeys: Passkey[];
  /** Control passkey IDs that still lock a stored recovery kit (or could not be verified) and must NOT be deleted. */
  protectedControlPasskeyIds: string[];
  /** True only when the unified key is active, every Whombat is done, kit envelopes loaded, and removable legacy Control passkeys exist. */
  canRemoveLegacyControl: boolean;
  cleanup: PasswordManagerCleanupPlan;
}

function holdReasonFor(status: Exclude<MigrationBoxStatus, 'done'>): CleanupHoldReason {
  switch (status) {
    case 'offline':
      return 'box_offline';
    case 'locked':
      return 'box_locked';
    case 'backups_pending':
      return 'backups_unverified';
    case 'needs_update':
      return 'needs_update';
    case 'open':
    case 'ready_to_retire':
      return 'legacy_not_retired';
  }
}

function domainOfPasskey(p: BoxPasskeyLike, boxHost: string | null): string {
  if (p.rpId) return p.rpId;
  const bucket = classifyBoxPasskey(p);
  if (bucket === 'adoptable_shared' || bucket === 'legacy_account') return HOSTED_APP_RP_ID;
  return boxHost ?? PERSONAL_PASSKEY_RP_ID;
}

function planBox(box: MigrationBoxInput, targetCredentialId: string | null): MigrationBoxPlan {
  const classified = box.passkeys ? classifyBoxPasskeys(box.passkeys) : null;
  const unifiedCredentialIds = classified ? classified.unified.map((p) => p.id) : [];
  const adoptableCredentialIds = classified ? classified.adoptableShared.map((p) => p.id) : [];
  const hasUnifiedKey =
    box.hasUnifiedKey === true ||
    (targetCredentialId !== null
      ? unifiedCredentialIds.includes(targetCredentialId)
      : unifiedCredentialIds.length > 0);
  const supportsRetireLegacy =
    box.kind === 'whombat' &&
    (box.protocolMinor === undefined ||
      box.protocolMinor === null ||
      box.protocolMinor >= UNIFIED_LOGIN_MINOR);

  const legacyPasskeys: LegacyPasskeyRef[] =
    classified && !box.legacyRetired
      ? classified.allLegacy
          .filter((p) => p.id !== targetCredentialId)
          .map((p) => ({
            id: p.id,
            rpId: p.rpId ?? null,
            name: p.name,
            domain: domainOfPasskey(p, box.host),
            bucket: classifyBoxPasskey(p) as Exclude<PasskeyBucket, 'unified'>,
          }))
      : [];

  const backupState: MigrationBackupState = box.kind === 'homebox' ? 'none' : (box.backupState ?? 'unknown');
  const needsBackupVerify =
    box.kind === 'whombat' && hasUnifiedKey && (backupState === 'unverified' || backupState === 'unknown');

  let status: MigrationBoxStatus;
  if (!box.reachable && !box.enrolled) {
    status = 'offline';
  } else if (!box.enrolled) {
    status = 'locked';
  } else if (!box.reachable || (box.kind === 'whombat' && box.passkeys == null)) {
    // If live passkey inspection failed, hold safely as offline until Refresh succeeds (never mark done).
    status = 'offline';
  } else if (
    ((box.kind === 'whombat' && box.protocolMinor != null && box.protocolMinor < UNIFIED_LOGIN_MINOR) ||
      (box.kind === 'homebox' && box.protocolMinor != null && box.protocolMinor < HOME_PASSKEY_MINOR)) &&
    !hasUnifiedKey
  ) {
    status = 'needs_update';
  } else if (!hasUnifiedKey) {
    status = 'open';
  } else if (needsBackupVerify) {
    status = 'backups_pending';
  } else if (box.kind === 'whombat' && legacyPasskeys.length > 0) {
    status = supportsRetireLegacy ? 'ready_to_retire' : 'needs_update';
  } else {
    status = 'done';
  }

  const canRetireLegacy =
    box.kind === 'whombat' &&
    box.enrolled &&
    box.reachable &&
    hasUnifiedKey &&
    supportsRetireLegacy &&
    backupState !== 'unverified' &&
    backupState !== 'unknown' &&
    legacyPasskeys.length > 0;

  return {
    device: box.device,
    name: box.name,
    kind: box.kind,
    host: box.host,
    enrolled: box.enrolled,
    reachable: box.reachable,
    status,
    hasUnifiedKey,
    unifiedCredentialIds,
    adoptableCredentialIds,
    legacyPasskeys,
    supportsRetireLegacy,
    needsBackupVerify,
    canRetireLegacy,
    purpose: box.purpose ?? null,
    accent: box.accent ?? null,
  };
}

/**
 * Computes the complete migration plan across all Whombats, Home boxes, the account's `yourKey` hint,
 * and legacy Control account passkeys.
 */
function groupHoldDetails(unfinished: readonly MigrationBoxPlan[]): CleanupHoldDetail[] {
  const byReason = new Map<CleanupHoldReason, string[]>();
  for (const b of unfinished) {
    if (b.status === 'done') continue;
    const reason = holdReasonFor(b.status);
    const names = byReason.get(reason) ?? [];
    names.push(b.name);
    byReason.set(reason, names);
  }
  return [...byReason.entries()].map(([reason, boxNames]) => ({ reason, boxNames }));
}

export function computeMigrationSummary(input: {
  boxes: readonly MigrationBoxInput[];
  yourKey?: YourKeyHint | null;
  /** Legacy Control account passkeys; pass `null` if loading failed so removal fails closed. */
  controlPasskeys?: readonly Passkey[] | null;
  /** Stored passkey-locked recovery kits from Control; pass `null` if loading failed so removal fails closed. */
  kitEnvelopes?: readonly MigrationKitEnvelopeRef[] | null;
  /** Passkey label to display in the "Keep this one" card. */
  keepLabel?: string;
  /** Peer IDs listed in a locally cached legacy `whombat.app` signed list (catches invited/other-browser boxes). */
  knownLegacyPersonalPeers?: readonly string[] | null;
}): MigrationSummary {
  const controlPasskeysLoaded = input.controlPasskeys !== null;
  const kitEnvelopesLoaded = input.kitEnvelopes !== null;
  const controlPasskeys = input.controlPasskeys ?? [];
  const kitEnvelopes = input.kitEnvelopes ?? [];

  // Determine if a unified `app.whombat.com` key already exists or an older shared key can be adopted.
  // An older `rpId: null` box passkey can only be adopted in place if Control still holds its verified `wo1:`
  // owner record; an orphaned box-only row whose Control record was deleted would fail to adopt or miss 1Password.
  const adoptableControlIds = new Set(
    controlPasskeys.filter((p) => hasValidOwnerHandle(p.owner?.userHandle)).map((p) => p.id),
  );
  let existingUnifiedId: string | null = input.yourKey?.credentialId ?? null;
  let adoptableId: string | null = null;
  for (const box of input.boxes) {
    if (!box.passkeys) continue;
    const c = classifyBoxPasskeys(box.passkeys);
    if (!existingUnifiedId && c.unified[0]) existingUnifiedId = c.unified[0].id;
    if (!adoptableId) {
      const match = c.adoptableShared.find(
        (p) =>
          p.id !== existingUnifiedId &&
          (input.controlPasskeys === undefined || adoptableControlIds.has(p.id)),
      );
      if (match) adoptableId = match.id;
    }
  }
  if (!adoptableId) {
    // A Control account passkey carrying a valid `wo1:` owner userHandle can be adopted without creating a duplicate.
    const adoptableControl = controlPasskeys.find((p) => hasValidOwnerHandle(p.owner?.userHandle));
    if (adoptableControl && adoptableControl.id !== existingUnifiedId) adoptableId = adoptableControl.id;
  }

  const keyAction: MigrationKeyAction = existingUnifiedId ? 'reuse' : adoptableId ? 'adopt' : 'create';
  const targetCredentialId = existingUnifiedId ?? adoptableId;

  const boxes = input.boxes.map((b) => planBox(b, existingUnifiedId));

  const counts = {
    total: boxes.length,
    done: 0,
    remaining: 0,
    offline: 0,
    locked: 0,
    open: 0,
    backupsPending: 0,
    readyToRetire: 0,
    needsUpdate: 0,
  };
  for (const b of boxes) {
    switch (b.status) {
      case 'done':
        counts.done++;
        break;
      case 'offline':
        counts.offline++;
        counts.remaining++;
        break;
      case 'locked':
        counts.locked++;
        counts.remaining++;
        break;
      case 'open':
        counts.open++;
        counts.remaining++;
        break;
      case 'backups_pending':
        counts.backupsPending++;
        counts.remaining++;
        break;
      case 'ready_to_retire':
        counts.readyToRetire++;
        counts.remaining++;
        break;
      case 'needs_update':
        counts.needsUpdate++;
        counts.remaining++;
        break;
    }
  }

  // Legacy Control account passkeys distinct from the unified key and from other shared (`wo1:`) keys.
  const allLegacyControl = controlPasskeys.filter(
    (p) => p.id !== targetCredentialId && !hasValidOwnerHandle(p.owner?.userHandle),
  );

  // Protect every credential that locks a Control backup kit unless Control already holds a kit for the unified key
  // covering that exact Whombat at generation >= the older kit's generation (never assume an older kit is superseded).
  const targetKitMaxGen = new Map<string, number>();
  for (const k of kitEnvelopes) {
    if (!targetCredentialId || k.credentialId !== targetCredentialId || !k.appliancePeerId) continue;
    const gen = k.generation ?? 0;
    const prev = targetKitMaxGen.get(k.appliancePeerId);
    if (prev === undefined || gen > prev) targetKitMaxGen.set(k.appliancePeerId, gen);
  }
  const protectedCredIds = new Set<string>();
  const protectedWhombatAppNames: string[] = [];
  const protectedAccountKitNames: string[] = [];
  const protectedHostNames = new Map<string, string[]>();
  for (const env of kitEnvelopes) {
    if (targetCredentialId && env.credentialId === targetCredentialId) continue;
    const targetGen = env.appliancePeerId != null ? targetKitMaxGen.get(env.appliancePeerId) : undefined;
    const peerCoveredByUnified = targetGen !== undefined && targetGen >= (env.generation ?? 0);
    if (peerCoveredByUnified) continue;
    protectedCredIds.add(env.credentialId);
    const label = env.applianceName?.trim() || 'archived backups';
    if (env.rpId === PERSONAL_PASSKEY_RP_ID) {
      if (!protectedWhombatAppNames.includes(label)) protectedWhombatAppNames.push(label);
    } else if (!env.rpId || env.rpId === HOSTED_APP_RP_ID) {
      if (!protectedAccountKitNames.includes(label)) protectedAccountKitNames.push(label);
    } else {
      const host = env.rpId.toLowerCase();
      const names = protectedHostNames.get(host) ?? [];
      if (!names.includes(label)) names.push(label);
      protectedHostNames.set(host, names);
    }
  }
  const controlSafeToInspect = controlPasskeysLoaded && kitEnvelopesLoaded;
  const protectedControlPasskeyIds = controlSafeToInspect
    ? allLegacyControl.filter((p) => protectedCredIds.has(p.id)).map((p) => p.id)
    : allLegacyControl.map((p) => p.id);
  const legacyControlPasskeys = controlSafeToInspect
    ? allLegacyControl.filter((p) => !protectedCredIds.has(p.id))
    : [];

  // Build strictly guarded password-manager cleanup list.
  const safeToDelete: CleanupDomainEntry[] = [];
  const keepForNow: CleanupHoldEntry[] = [];

  const unfinished = boxes.filter((b) => b.status !== 'done');
  const observedLegacyPersonal =
    input.boxes.some((b) => b.hadLegacyPersonal) ||
    boxes.some((b) => b.legacyPasskeys.some((p) => p.bucket === 'legacy_personal')) ||
    kitEnvelopes.some((k) => k.rpId === PERSONAL_PASSKEY_RP_ID);

  const firstUnfinished = unfinished[0];
  const visiblePeerIds = new Set(
    input.boxes.map((b) => b.peerId).filter((p): p is string => typeof p === 'string' && p.length > 0),
  );
  const hiddenLegacyPersonal =
    input.knownLegacyPersonalPeers?.some((peer) => !visiblePeerIds.has(peer)) ?? false;
  if (
    firstUnfinished ||
    protectedWhombatAppNames.length > 0 ||
    hiddenLegacyPersonal ||
    (!kitEnvelopesLoaded && observedLegacyPersonal)
  ) {
    // Hold `whombat.app` whenever ANY box is not finished, an archived kit depends on it,
    // a cached `whombat.app` list names boxes not visible here, or kits failed to load.
    const details = groupHoldDetails(unfinished);
    const kitHoldNames =
      protectedWhombatAppNames.length > 0 ? protectedWhombatAppNames : ['archived backups'];
    if (protectedWhombatAppNames.length > 0 || !kitEnvelopesLoaded) {
      details.push({ reason: 'retired_backup_kit', boxNames: kitHoldNames });
    }
    if (hiddenLegacyPersonal) {
      details.push({ reason: 'invited_or_other_browser', boxNames: [] });
    }
    const primary = details[0] ?? {
      reason: 'retired_backup_kit' as const,
      boxNames: kitHoldNames,
    };
    keepForNow.push({
      domain: PERSONAL_PASSKEY_RP_ID,
      reason: primary.reason,
      boxNames: primary.boxNames,
      ...(details.length > 1 ? { details } : {}),
    });
  } else if (observedLegacyPersonal && kitEnvelopesLoaded) {
    safeToDelete.push({
      domain: PERSONAL_PASSKEY_RP_ID,
      reason: 'whombat_app_legacy',
      boxNames: boxes.map((b) => b.name),
      credentialCount: 1,
    });
  }

  // Per-box subdomains (`work.whombat.app`, `home.whombat.app`, …). Home boxes never have per-subdomain passkeys.
  const seenHosts = new Set<string>();
  for (const b of boxes) {
    if (b.kind === 'homebox') continue;
    const host = b.host?.toLowerCase() ?? null;
    if (!host || host === HOSTED_APP_RP_ID || host === PERSONAL_PASSKEY_RP_ID || seenHosts.has(host)) {
      continue;
    }
    seenHosts.add(host);
    const kitHold = protectedHostNames.get(host);
    if (b.status === 'done') {
      if (!kitHold && kitEnvelopesLoaded) {
        safeToDelete.push({
          domain: host,
          reason: 'box_subdomain',
          boxNames: [b.name],
          credentialCount: Math.max(1, b.legacyPasskeys.filter((p) => p.domain === host).length),
        });
      } else {
        keepForNow.push({
          domain: host,
          reason: 'retired_backup_kit',
          boxNames: kitHold ?? [b.name],
        });
      }
    } else {
      keepForNow.push({
        domain: host,
        reason: holdReasonFor(b.status),
        boxNames: [b.name],
      });
    }
  }
  for (const [host, names] of protectedHostNames) {
    if (!seenHosts.has(host)) {
      keepForNow.push({ domain: host, reason: 'retired_backup_kit', boxNames: names });
    }
  }

  // Older Control account passkeys under `app.whombat.com` (only when distinct from active key and not locking archived kits).
  if (protectedAccountKitNames.length > 0) {
    keepForNow.push({
      domain: HOSTED_APP_RP_ID,
      reason: 'retired_backup_kit',
      boxNames: protectedAccountKitNames,
    });
  }
  if (legacyControlPasskeys.length > 0) {
    if (unfinished.length === 0 && existingUnifiedId) {
      safeToDelete.push({
        domain: HOSTED_APP_RP_ID,
        reason: 'older_account_passkey',
        boxNames: [],
        credentialCount: legacyControlPasskeys.length,
        olderNames: legacyControlPasskeys.map((p) => p.name),
      });
    } else if (protectedAccountKitNames.length === 0) {
      const details = groupHoldDetails(unfinished);
      const primary = details[0] ?? {
        reason: 'legacy_not_retired' as const,
        boxNames: unfinished.map((b) => b.name),
      };
      keepForNow.push({
        domain: HOSTED_APP_RP_ID,
        reason: primary.reason,
        boxNames: primary.boxNames,
        ...(details.length > 1 ? { details } : {}),
      });
    }
  }

  const hasLegacyAnywhere =
    legacyControlPasskeys.length > 0 ||
    boxes.some((b) => b.legacyPasskeys.length > 0) ||
    boxes.some((b) => !b.hasUnifiedKey);

  let overall: MigrationOverallStatus;
  if (boxes.length === 0 && legacyControlPasskeys.length === 0 && controlSafeToInspect) {
    overall = 'not_needed';
  } else if (
    counts.remaining === 0 &&
    legacyControlPasskeys.length === 0 &&
    existingUnifiedId !== null &&
    controlSafeToInspect
  ) {
    overall = 'complete';
  } else if (
    counts.done > 0 &&
    counts.remaining === counts.offline + counts.needsUpdate &&
    existingUnifiedId !== null
  ) {
    overall = 'complete_with_holds';
  } else if (counts.done > 0 || existingUnifiedId !== null) {
    overall = 'in_progress';
  } else {
    overall = 'needed';
  }

  const shouldPromptMigration =
    boxes.length > 0 &&
    (hasLegacyAnywhere || counts.locked > 0 || (existingUnifiedId === null && boxes.length > 0));

  const canRemoveLegacyControl =
    keyAction === 'reuse' &&
    controlSafeToInspect &&
    counts.remaining === 0 &&
    legacyControlPasskeys.length > 0;

  return {
    overall,
    shouldPromptMigration,
    keyAction,
    targetCredentialId,
    boxes,
    counts,
    legacyControlPasskeys,
    protectedControlPasskeyIds,
    canRemoveLegacyControl,
    cleanup: {
      keep: {
        domain: HOSTED_APP_RP_ID,
        credentialId: targetCredentialId,
        label: input.keepLabel ?? 'Your Whombats',
      },
      safeToDelete,
      keepForNow,
      whombatAppInviteWarning: safeToDelete.some((e) => e.domain === PERSONAL_PASSKEY_RP_ID),
    },
  };
}

const BIND_YOUR_KEY_DELAYS_MS = [250, 500, 1000, 1500, 2000] as const;

/**
 * Binds an `app.whombat.com` personal passkey hint to the signed-in account (`PUT /v1/auth/your-key`).
 * Because a Whombat forwards a brand-new list to Control asynchronously (`passkey.record.put`), retries briefly on
 * `passkey_unknown` so the binding still lands as soon as the box's record reaches Control. Never throws.
 */
export async function bindYourKey(
  control: Partial<Pick<ControlApi, 'setYourKey'>> | null | undefined,
  bind: SetYourKeyBody | null | undefined,
  options?: {
    delaysMs?: readonly number[];
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<YourKeyHint | null> {
  if (!control?.setYourKey || !bind) return null;
  const delays = options?.delaysMs ?? BIND_YOUR_KEY_DELAYS_MS;
  const sleep = options?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await control.setYourKey(bind);
    } catch (error) {
      const unknown = error instanceof ControlError && error.reason === 'passkey_unknown';
      const delay = delays[attempt];
      if (!unknown || delay === undefined) return null;
      await sleep(delay);
    }
  }
  return null;
}
