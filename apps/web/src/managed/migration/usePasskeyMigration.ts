/**
 * Live orchestration hook for `/migrate` (unified `app.whombat.com` login & single-passkey migration wizard).
 * Connects to enrolled Whombats and Home boxes to inspect passkeys & backup verification state, bridges locked
 * `<name>.whombat.app` subdomains via a strict-origin `/migrate-handoff` popup (or in-app screen letters / recovery
 * kit), links/creates/adopts the single `app.whombat.com` passkey, verifies backups, and retires older passkeys.
 */

import { homeV2Lang } from '@whombat/client/home-box/v2';
import {
  createHomeConnection,
  type HomeConnection,
  homeRouteOpener,
  type OwnHomeBox,
  ownHomeBoxOfLinked,
  ownLinkHostOf,
} from '@whombat/client/home-box-app';
import {
  type ApplianceRegistry,
  type BoxPasskeyLike,
  backupKeyInput,
  backupPasskeyText,
  bindYourKey,
  type ControlSession,
  computeMigrationSummary,
  confirmPasskeyBackupCheck,
  hostOfAddress,
  type KnownAppliance,
  knownFor,
  type LinkAccount,
  linkPersonalPasskey,
  type MigrationBackupState,
  type MigrationBoxInput,
  makePersonalPasskey,
  makePersonalPasskeyOnHome,
  operationReason,
  type Passkey,
  PasskeyCancelled,
  PasskeyError,
  type PersonalLinkOutcome,
  PersonalPasskeyListMissing,
  type PersonalPasskeyStep,
  type PersonalPasskeyTarget,
  personalPasskeyNoneHere,
  personalPasskeyOpenedWords,
  personalPasskeyOutcomeWords,
  personalPasskeyProblem,
  personalPasskeyWords,
  publishPersonalPasskeyList,
  readLocalLink,
  type SetYourKeyBody,
  type YourKeyHint,
} from '@whombat/client/managed';
import {
  type ApplianceSession,
  createSecureSession,
  OperationError,
  sessionOps,
} from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import type { KitEnvelope } from '@whombat/control-contracts';
import { KIT_PRF_SALT_V2, KIT_PRF_SALT_V2_B64 } from '@whombat/core/backup';
import { HOSTED_APP_RP_ID, PERSONAL_PASSKEY_RP_ID, type PeerIdString } from '@whombat/protocol/session';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readWebOwnHomeBoxes, webHomeIdentity } from '../../features/homeBoxApp/stores';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import { type ManagedEnvironment, WEB_CLIENT } from '../connect';
import type { HostedOpenIntent } from '../HostedDirectEnroll';
import { browserLabel, type EndpointKey } from '../keys';
import { webOpenRelays } from '../openRelays';
import { PASSKEYS } from '../passkeyEnv';
import { PERSONAL_LIST } from '../personalPasskey';
import {
  openAllWithPersonalPasskey,
  openEnrollSession,
  usePreparedPersonalSignIn,
} from '../WebPersonalSignIn';
import type { MigrationStep, PasskeyMigrationController } from './types';

interface LiveBoxSnapshot {
  reachable: boolean;
  protocolMinor: number | null;
  passkeys: readonly BoxPasskeyLike[] | null;
  backupState: MigrationBackupState;
  legacyRetired: boolean;
  hadLegacyPersonal: boolean;
}

interface LiveHomeSnapshot {
  enrolled: boolean;
  reachable: boolean;
  protocolMinor: number | null;
}

type HomeWaitResult =
  | { kind: 'open'; session: NonNullable<ReturnType<HomeConnection['session']>>; apiMinor: number | null }
  | { kind: 'refused'; reason: string }
  | { kind: 'offline' };

const SESSION_WAIT_MS = 10_000;
const DOOR_PROBE_TIMEOUT_MS = 4_000;

/**
 * Checks whether a Whombat's old `<host>` door is still open by probing `GET https://<host>/v1/direct`.
 * An open door answers 200 with CORS; a closed door answers 403 without CORS (or fails to load), so the guided move
 * skips the `/migrate-handoff` popup and uses inline enrollment over the open route instead.
 */
export async function probeOwnAddressOpen(
  host: string,
  fetchImpl: typeof fetch | undefined = typeof fetch === 'function' ? fetch : undefined,
  timeoutMs = DOOR_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  if (typeof fetchImpl !== 'function') return false;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(`https://${host.toLowerCase()}/v1/direct`, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      ...(controller ? { signal: controller.signal } : {}),
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function resolveHomeHost(
  rec: Pick<OwnHomeBox, 'host'> | null | undefined,
  linkHost: string | null | undefined,
): string | null {
  return ownLinkHostOf(rec?.host) ?? ownLinkHostOf(linkHost);
}

function openHomeBoxConnection(box: PeerIdString, host: string): HomeConnection {
  const openRelays = webOpenRelays();
  return createHomeConnection({
    box,
    reach: () => [{ route: 'own_link', host }],
    openRoute: homeRouteOpener({ lang: currentLocale, ownLink: { openRelays } }),
    openRelays,
    identity: () => webHomeIdentity().get(),
    appKind: 'browser',
    appVersion: import.meta.env.VITE_WHOMBAT_VERSION || '0.0.0',
    lang: () => homeV2Lang(currentLocale()),
  });
}

function waitForHomeConnection(conn: HomeConnection, timeoutMs = SESSION_WAIT_MS): Promise<HomeWaitResult> {
  const readNow = (): HomeWaitResult | null => {
    const st = conn.state();
    const s = conn.session();
    if (st.phase === 'open' && s) {
      return { kind: 'open', session: s, apiMinor: st.api?.minor ?? null };
    }
    if (s) {
      return { kind: 'open', session: s, apiMinor: null };
    }
    if (st.phase === 'refused') {
      return { kind: 'refused', reason: st.refusal.reason };
    }
    if (st.phase === 'closed' && st.why === 'removed') {
      return { kind: 'refused', reason: 'removed' };
    }
    return null;
  };
  const immediate = readNow();
  if (immediate) return Promise.resolve(immediate);
  return new Promise((resolve) => {
    let closedCount = 0;
    let settled = false;
    const finish = (result: HomeWaitResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      off();
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish(readNow() ?? { kind: 'offline' });
    }, timeoutMs);
    const off = conn.subscribe(() => {
      const now = readNow();
      if (now) {
        finish(now);
        return;
      }
      const st = conn.state();
      if (st.phase === 'closed') {
        closedCount += 1;
        // Allow one automatic retry before marking offline, matching Whombat session wait behaviour.
        if (closedCount >= 2 || st.retryAt === null) {
          finish({ kind: 'offline' });
        }
      }
    });
  });
}

async function inspectHomeBox(rec: OwnHomeBox, host: string): Promise<LiveHomeSnapshot> {
  const conn = openHomeBoxConnection(rec.box as PeerIdString, host);
  try {
    const res = await waitForHomeConnection(conn, SESSION_WAIT_MS);
    if (res.kind === 'open') {
      return { enrolled: true, reachable: true, protocolMinor: res.apiMinor };
    }
    if (res.kind === 'refused') {
      if (res.reason === 'unsupported_version') {
        return { enrolled: true, reachable: true, protocolMinor: 0 };
      }
      return { enrolled: false, reachable: true, protocolMinor: null };
    }
    return { enrolled: true, reachable: false, protocolMinor: null };
  } finally {
    conn.close();
  }
}

function migrationBackupProblem(err: unknown, locale: string): string {
  const T = backupPasskeyText(locale);
  if (err instanceof OperationError) {
    switch (operationReason(err)) {
      case 'backup_passkey_saving':
        return T.saving;
      case 'backup_passkey_key_changed':
      case 'backup_passkey_verification_failed':
        return T.wrongKey;
      case 'backup_not_verified':
        return T.verify;
      case 'backup_unavailable':
        return T.unsupported;
    }
  }
  if (err instanceof PasskeyError) {
    if (err.code === 'unsupported') return T.unsupported;
    if (err.code === 'invalid') return T.wrongKey;
  }
  return personalPasskeyProblem(err, locale) ?? T.failed;
}

function linkFailureMessage(outcomes: readonly PersonalLinkOutcome[], locale: string): string | null {
  const failed = outcomes.filter((o) => o.kind !== 'linked');
  if (failed.length === 0) return null;
  const succeeded = outcomes.filter((o) => o.kind === 'linked');
  const firstNonOffline = failed.find((o) => o.kind !== 'offline' && o.reason !== 'unreachable');
  if (succeeded.length > 0) {
    if (firstNonOffline) {
      const detail = personalPasskeyProblem(new PasskeyError(firstNonOffline.reason), locale);
      return [personalPasskeyOpenedWords(outcomes, locale), detail].filter(Boolean).join(' ');
    }
    return personalPasskeyOutcomeWords(outcomes, locale);
  }
  if (firstNonOffline) {
    return personalPasskeyProblem(new PasskeyError(firstNonOffline.reason), locale);
  }
  const missedNames = failed.map((o) => o.name).filter((n): n is string => Boolean(n));
  return missedNames.length > 0
    ? personalPasskeyWords(locale).done.pending(missedNames)
    : personalPasskeyProblem(new PasskeyError('unreachable'), locale);
}

function waitForOpen(session: ApplianceSession, timeoutMs = SESSION_WAIT_MS): Promise<boolean> {
  if (session.state().status === 'open') return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      off();
      resolve(false);
    }, timeoutMs);
    const off = session.onState((s) => {
      if (s.status === 'open') {
        clearTimeout(timer);
        off();
        resolve(true);
      } else if (s.status === 'closed' || (s.status === 'reconnecting' && s.attempt >= 2)) {
        clearTimeout(timer);
        off();
        resolve(false);
      }
    });
  });
}

function openBoxSession(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  known: KnownAppliance,
): ApplianceSession {
  const s = createSecureSession({
    connector: env.connector({
      orgId: known.orgId,
      device: known.device,
      peerId: known.peerId,
      channel: 'app',
      key: keyPair,
      ...(known.ownAddress ? { ownAddress: () => known.ownAddress } : {}),
      ...(known.direct ? { direct: () => known.direct } : {}),
    }),
    client: WEB_CLIENT,
    expect: 'app',
    backoff: { initialMs: 400, maxMs: 2500 },
  });
  s.connect();
  return s;
}

async function inspectWhombat(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  known: KnownAppliance,
  targetCredentialId: string | null,
): Promise<LiveBoxSnapshot> {
  const session = openBoxSession(env, keyPair, known);
  try {
    const ok = await waitForOpen(session);
    const state = session.state();
    if (!ok || state.status !== 'open') {
      return {
        reachable: false,
        protocolMinor: null,
        passkeys: null,
        backupState: 'unknown',
        legacyRetired: false,
        hadLegacyPersonal: false,
      };
    }
    const me = state.info.account?.id ?? null;
    const protocolMinor = state.info.protocol.minor;
    const [passkeysRes, backupRes] = await Promise.all([
      sessionOps.passkeysList(session).catch(() => null),
      sessionOps.backupStatus(session).catch(() => null),
    ]);
    const myPasskeys = passkeysRes ? passkeysRes.passkeys.filter((p) => !me || p.accountId === me) : null;
    const hadLegacyPersonal = (myPasskeys ?? []).some((p) => p.rpId === PERSONAL_PASSKEY_RP_ID);
    const activeUnifiedId =
      targetCredentialId ?? myPasskeys?.find((p) => p.rpId === HOSTED_APP_RP_ID)?.id ?? null;
    let backupState: MigrationBackupState = backupRes ? 'none' : 'unknown';
    const bringBack = backupRes?.summary.bringBack;
    if (bringBack) {
      if (bringBack.state === 'none' || bringBack.state === 'paper_only') {
        backupState = 'none';
      } else if (activeUnifiedId && Array.isArray(bringBack.verifiedCredentialIds)) {
        backupState = bringBack.verifiedCredentialIds.includes(activeUnifiedId) ? 'verified' : 'unverified';
      } else if (
        bringBack.setup === 'verified' ||
        (bringBack.state === 'ready' && bringBack.verifiedAt != null)
      ) {
        backupState = 'verified';
      } else if (
        bringBack.setup === 'verify' ||
        bringBack.setup === 'saving' ||
        bringBack.state === 'needs_passkey'
      ) {
        backupState = 'unverified';
      } else {
        backupState = activeUnifiedId ? 'unverified' : 'unknown';
      }
    }
    return {
      reachable: true,
      protocolMinor,
      passkeys: myPasskeys,
      backupState,
      legacyRetired: false,
      hadLegacyPersonal,
    };
  } finally {
    session.close();
  }
}

const LEGACY_PEERS_STORAGE_KEY = 'whombat:migration-legacy-peers';

function readLegacyPeers(): string[] | null {
  try {
    const raw = window.sessionStorage.getItem(LEGACY_PEERS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.every((p): p is string => typeof p === 'string') ? parsed : null;
  } catch {
    return null;
  }
}

function writeLegacyPeers(peers: readonly string[]): void {
  try {
    window.sessionStorage.setItem(LEGACY_PEERS_STORAGE_KEY, JSON.stringify(peers));
  } catch {
    // Non-fatal: in-memory React state still holds the latched peer list for this mount.
  }
}

export function usePasskeyMigration({
  env,
  cloud,
  keyPair,
  registry,
  onNavigate,
  onEnrolledChanged,
}: {
  env: ManagedEnvironment;
  cloud: ControlSession;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  onNavigate: (to: string) => void;
  onEnrolledChanged?: () => void;
}): PasskeyMigrationController {
  const { locale } = useWebI18n();
  const [step, setStep] = useState<MigrationStep>('welcome');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [linkAccount, setLinkAccount] = useState<LinkAccount | null>(null);
  const [yourKey, setYourKey] = useState<YourKeyHint | null>(null);
  const [controlPasskeys, setControlPasskeys] = useState<Passkey[] | null>(null);
  const [kitEnvelopes, setKitEnvelopes] = useState<KitEnvelope[] | null>(null);
  const [snapshots, setSnapshots] = useState<Record<string, LiveBoxSnapshot>>({});
  const [homeSnapshots, setHomeSnapshots] = useState<Record<string, LiveHomeSnapshot>>({});
  const [linkedHomeBoxes, setLinkedHomeBoxes] = useState<Set<string>>(() => new Set());
  /** Peer IDs observed on a locally cached legacy `whombat.app` signed list before Step 3 overwrites/retires it. */
  const [legacyPersonalPeers, setLegacyPersonalPeers] = useState<string[] | null>(readLegacyPeers);
  const [hintMissingOffer, setHintMissingOffer] = useState(false);
  const [regRev, setRegRev] = useState(0);
  const [inlineEnroll, setInlineEnroll] = useState<HostedOpenIntent | null>(null);
  const [doorOpen, setDoorOpen] = useState<Record<string, boolean>>({});
  const mountedRef = useRef(true);
  const refreshSeqRef = useRef(0);
  const bridgeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      bridgeCleanupRef.current?.();
      bridgeCleanupRef.current = null;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `regRev` re-reads localStorage registry after enrollment.
  const knownList = useMemo(() => registry.list(), [registry, regRev]);

  const refresh = useCallback(async () => {
    const seq = ++refreshSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [acct, keyHint, ctrlKeys, kits] = await Promise.all([
        env.control.linkAccount?.().catch(() => null) ?? Promise.resolve(null),
        env.control.yourKey?.().catch(() => null) ?? Promise.resolve(null),
        env.control.passkeys().then(
          (rows) => rows,
          () => null,
        ),
        env.control.kitEnvelopes().then(
          (rows) => rows,
          () => null,
        ),
      ]);
      if (!mountedRef.current || refreshSeqRef.current !== seq) return;
      setLinkAccount(acct);
      setYourKey(keyHint);
      setControlPasskeys(ctrlKeys);
      setKitEnvelopes(kits);

      const list = PERSONAL_LIST.get();
      if (keyHint && list?.record.credentialId === keyHint.credentialId) {
        const unlinked = new Set(PERSONAL_LIST.unlinked());
        const persisted = [...(list.homeBoxes ?? []), ...list.record.appliances].filter(
          (peer) => !unlinked.has(peer),
        );
        setLinkedHomeBoxes((prev) => {
          const next = new Set<string>();
          for (const peer of prev) if (!unlinked.has(peer)) next.add(peer);
          for (const peer of persisted) next.add(peer);
          return next;
        });
      }

      const currentKnown = registry.list();
      const ownHomes = readWebOwnHomeBoxes();
      const boxes = acct?.boxes ?? [];
      const toInspect: { device: string; known: KnownAppliance }[] = [];
      const homesToInspect: { device: string; rec: OwnHomeBox; host: string }[] = [];
      const doorsToProbe: { device: string; host: string }[] = [];
      for (const b of boxes) {
        if (b.kind === 'homebox') {
          const own = ownHomeBoxOfLinked(ownHomes, b);
          const host = resolveHomeHost(own, b.host);
          if (own && host && b.state !== 'off' && b.state !== 'ended') {
            homesToInspect.push({ device: b.device, rec: own, host });
          }
          continue;
        }
        const k = knownFor(currentKnown, b.device, b.host);
        if (k?.enrolled) toInspect.push({ device: b.device, known: k });
        else if (b.host && b.state !== 'off' && b.state !== 'ended') {
          doorsToProbe.push({ device: b.device, host: b.host });
        }
      }
      // Probe locked Whombats' old-address doors in the background so Connect skips the handoff popup when closed.
      if (doorsToProbe.length > 0) {
        void Promise.all(
          doorsToProbe.map(async ({ device, host }) => ({
            device,
            open: await probeOwnAddressOpen(host),
          })),
        ).then((probeResults) => {
          if (!mountedRef.current || refreshSeqRef.current !== seq) return;
          setDoorOpen((prev) => {
            const next = { ...prev };
            for (const { device, open } of probeResults) next[device] = open;
            return next;
          });
        });
      }
      // Include any enrolled non-Link Whombat too.
      for (const k of currentKnown) {
        if (k.enrolled && !toInspect.some((t) => t.known.peerId === k.peerId)) {
          toInspect.push({ device: k.device, known: k });
        }
      }
      const [results, homeResults] = await Promise.all([
        Promise.all(
          toInspect.map(async ({ device, known }) => ({
            device,
            snap: await inspectWhombat(env, keyPair, known, keyHint?.credentialId ?? null),
          })),
        ),
        Promise.all(
          homesToInspect.map(async ({ device, rec, host }) => ({
            device,
            snap: await inspectHomeBox(rec, host),
          })),
        ),
      ]);
      if (!mountedRef.current || refreshSeqRef.current !== seq) return;
      // Latch the legacy `whombat.app` list's peer IDs BEFORE Step 3 overwrites `PERSONAL_LIST` or retires legacy keys,
      // so Step 4 still detects invited/other-browser Whombats missing from the visible list.
      if (list && list.record.credentialId !== keyHint?.credentialId) {
        const listIsLegacyPersonal =
          results.some((r) =>
            r.snap.passkeys?.some(
              (p) => p.id === list.record.credentialId && p.rpId === PERSONAL_PASSKEY_RP_ID,
            ),
          ) ||
          (kits ?? []).some(
            (k) => k.credentialId === list.record.credentialId && k.rpId === PERSONAL_PASSKEY_RP_ID,
          );
        if (listIsLegacyPersonal) {
          setLegacyPersonalPeers((prev) => {
            const merged = [...new Set([...(prev ?? []), ...list.record.appliances])];
            writeLegacyPeers(merged);
            return merged;
          });
        }
      }
      setSnapshots((prev) => {
        const next = { ...prev };
        for (const { device, snap } of results) {
          next[device] = {
            ...snap,
            legacyRetired: snap.legacyRetired || (prev[device]?.legacyRetired ?? false),
            hadLegacyPersonal: snap.hadLegacyPersonal || (prev[device]?.hadLegacyPersonal ?? false),
          };
        }
        return next;
      });
      setHomeSnapshots((prev) => {
        const next = { ...prev };
        for (const { device, snap } of homeResults) {
          next[device] = snap;
        }
        return next;
      });
    } finally {
      if (mountedRef.current && refreshSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [env, keyPair, registry]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Build MigrationBoxInput[] combining Link boxes, enrolled Whombats, and Home boxes.
  const boxInputs = useMemo<MigrationBoxInput[]>(() => {
    const ownHomes = readWebOwnHomeBoxes();
    const out: MigrationBoxInput[] = [];
    const seenPeers = new Set<string>();

    for (const b of linkAccount?.boxes ?? []) {
      if (b.kind === 'homebox') {
        const own = ownHomeBoxOfLinked(ownHomes, b);
        const homeSnap = homeSnapshots[b.device];
        const host = resolveHomeHost(own, b.host);
        const enrolled = own !== null && (homeSnap ? homeSnap.enrolled : true);
        const reachable =
          b.state === 'off' || b.state === 'ended' || !host ? false : homeSnap ? homeSnap.reachable : true;
        // Only treat a Home box as migrated when confirmed linked under the active `app.whombat.com` key.
        const hasKey = own !== null && yourKey !== null && linkedHomeBoxes.has(own.box);
        out.push({
          device: b.device,
          peerId: own?.box ?? null,
          name: own?.name || b.name?.trim() || 'Whombat Home',
          kind: 'homebox',
          host: host ?? b.host,
          enrolled,
          reachable,
          protocolMinor: homeSnap?.protocolMinor ?? null,
          hasUnifiedKey: hasKey,
          backupState: 'none',
        });
        if (own) seenPeers.add(own.box);
        continue;
      }
      const k = knownFor(knownList, b.device, b.host);
      if (k) seenPeers.add(k.peerId);
      const snap = snapshots[b.device] ?? (k ? snapshots[k.device] : undefined);
      const enrolled = k?.enrolled === true;
      const reachable = enrolled
        ? (snap?.reachable ?? (b.state !== 'off' && b.state !== 'ended'))
        : b.state !== 'off' && b.state !== 'ended' && b.host !== null;
      out.push({
        device: b.device,
        peerId: k?.peerId ?? null,
        name: k?.name?.trim() || b.name?.trim() || b.host || 'Whombat',
        kind: 'whombat',
        host: b.host,
        enrolled,
        reachable,
        protocolMinor: snap?.protocolMinor ?? null,
        passkeys: snap?.passkeys ?? null,
        backupState: snap?.backupState ?? (enrolled ? 'unknown' : 'none'),
        legacyRetired: snap?.legacyRetired ?? false,
        hadLegacyPersonal: snap?.hadLegacyPersonal ?? false,
        purpose: k?.purpose ?? null,
        accent: k?.accent ?? null,
      });
    }

    for (const k of knownList) {
      if (!k.enrolled || seenPeers.has(k.peerId)) continue;
      const snap = snapshots[k.device];
      out.push({
        device: k.device,
        peerId: k.peerId,
        name: k.name?.trim() || k.device,
        kind: 'whombat',
        host: hostOfAddress(k.ownAddress),
        enrolled: true,
        reachable: snap?.reachable ?? true,
        protocolMinor: snap?.protocolMinor ?? null,
        passkeys: snap?.passkeys ?? null,
        backupState: snap?.backupState ?? 'unknown',
        legacyRetired: snap?.legacyRetired ?? false,
        hadLegacyPersonal: snap?.hadLegacyPersonal ?? false,
        purpose: k.purpose ?? null,
        accent: k.accent ?? null,
      });
    }
    return out;
  }, [linkAccount, knownList, snapshots, homeSnapshots, linkedHomeBoxes, yourKey]);

  const summary = useMemo(() => {
    return computeMigrationSummary({
      boxes: boxInputs,
      yourKey,
      controlPasskeys,
      kitEnvelopes:
        kitEnvelopes === null
          ? null
          : kitEnvelopes.map((k) => ({
              credentialId: k.credentialId,
              rpId: k.rpId ?? null,
              appliancePeerId: k.appliance,
              applianceName: k.whombatName,
              generation: k.generation,
            })),
      keepLabel: unifiedWords(locale).migration.keyBadgeName,
      knownLegacyPersonalPeers: legacyPersonalPeers,
    });
  }, [boxInputs, yourKey, controlPasskeys, kitEnvelopes, legacyPersonalPeers, locale]);

  const hasLockedBox = summary.boxes.some((b) => b.status === 'locked');
  const preparedPersonal = usePreparedPersonalSignIn(env.control, keyPair.peerId, hasLockedBox);

  /** Unlocks any already-linked Whombats and Home boxes on this browser using the person's passkey. */
  const unlockWithPasskey = useCallback(async () => {
    const prepared = preparedPersonal.take();
    setBusyAction('unlock-passkey');
    setError(null);
    setNotice(null);
    try {
      const linkBoxes = linkAccount?.boxes ?? [];
      // Discoverable `app.whombat.com` request with pre-prepared options so password managers intercept cleanly.
      await openAllWithPersonalPasskey({
        env,
        keyPair,
        registry,
        linkBoxes,
        prepared,
      });
      setRegRev((n) => n + 1);
      onEnrolledChanged?.();
      await refresh();
    } catch (err) {
      preparedPersonal.refresh();
      if (!(err instanceof PasskeyCancelled)) {
        setError(personalPasskeyProblem(err, locale));
      }
    } finally {
      setBusyAction(null);
    }
  }, [env, keyPair, linkAccount?.boxes, locale, onEnrolledChanged, preparedPersonal, refresh, registry]);

  /** Popup bridge to `<host>/migrate-handoff`, strictly checking `event.origin === https://<host>`. */
  const connectBoxViaBridge = useCallback(
    async (device: string) => {
      const box = boxInputs.find((b) => b.device === device);
      if (!box?.host) {
        setError(unifiedWords(locale).signIn.handoffFailed);
        return;
      }
      const host = box.host.toLowerCase();
      if (doorOpen[device] === false) {
        // The old address is closed, so `<host>/migrate-handoff` would only redirect back here and wait 120 s.
        setInlineEnroll({ kind: 'open-need-pin', host, way: 'screen' });
        return;
      }
      const expectedOrigin = `https://${host}`;
      setBusyAction(`connect:${device}`);
      setError(null);
      setNotice(null);
      try {
        const popup = window.open(
          `${expectedOrigin}/migrate-handoff`,
          'whombat-migrate-handoff',
          'popup,width=500,height=640',
        );
        if (!popup) {
          // Popup blocked: fall back cleanly to in-app 6-letter screen sign-in.
          setInlineEnroll({ kind: 'open-need-pin', host, way: 'screen' });
          return;
        }
        bridgeCleanupRef.current?.();
        const payload = await new Promise<{ url: string; peerId: string; secret: string }>(
          (resolve, reject) => {
            let settled = false;
            const cleanup = () => {
              clearTimeout(timer);
              clearInterval(pollClosed);
              window.removeEventListener('message', onMessage);
              if (bridgeCleanupRef.current === cancel) bridgeCleanupRef.current = null;
            };
            const cancel = () => {
              if (settled) return;
              settled = true;
              cleanup();
              reject(new Error('closed'));
            };
            const timer = setTimeout(() => {
              if (settled) return;
              settled = true;
              cleanup();
              reject(new Error('timeout'));
            }, 120_000);
            const pollClosed = setInterval(() => {
              if (popup.closed) {
                cancel();
                return;
              }
              try {
                const href = popup.location?.href;
                if (href && href !== 'about:blank' && popup.location.origin === window.location.origin) {
                  // A closed own address 302-redirected the popup straight back to this origin: switch to inline.
                  settled = true;
                  cleanup();
                  try {
                    popup.close();
                  } catch {
                    // Ignore cross-window close errors.
                  }
                  reject(new Error('redirected'));
                }
              } catch {
                // Still on `<host>` (cross-origin) — keep waiting.
              }
            }, 400);
            const onMessage = (event: MessageEvent) => {
              if (settled || event.origin !== expectedOrigin || event.source !== popup) return;
              const d = event.data as Record<string, unknown> | null;
              if (d?.type !== 'whombat:migrate-handoff' || typeof d.url !== 'string') return;
              const parsed = readLocalLink(d.url);
              if (parsed?.kind !== 'device') return;
              if (parsed.own && hostOfAddress(parsed.own) !== host) return;
              const known = knownFor(registry.list(), device, host);
              if (known?.peerId && parsed.appliance !== known.peerId) return;
              settled = true;
              cleanup();
              resolve({ url: d.url, peerId: parsed.appliance, secret: parsed.secret });
            };
            bridgeCleanupRef.current = cancel;
            window.addEventListener('message', onMessage);
          },
        );
        if (!mountedRef.current) return;
        // Redeem the 1-time device token directly over the box's door session inside app.whombat.com!
        const ownUrl = `${expectedOrigin}/`;
        const session = await openEnrollSession(
          env,
          {
            orgId: '',
            device,
            peerId: payload.peerId,
            key: keyPair,
            ownAddress: () => ownUrl,
          },
          SESSION_WAIT_MS,
        );
        try {
          const done = await sessionOps.linkAccept(session, {
            secret: payload.secret,
            endpoint: { label: browserLabel(), platform: 'web' },
          });
          const record: KnownAppliance = {
            device,
            orgId: '',
            name: box.name,
            peerId: payload.peerId,
            pinSource: 'add-link',
            enrolled: true,
            kitPending: false,
            ownAddress: ownUrl,
            ...(done.accountId ? { accountId: done.accountId } : {}),
          };
          registry.put(record);
          if (mountedRef.current) {
            setRegRev((n) => n + 1);
            onEnrolledChanged?.();
          }
        } finally {
          session.close();
        }
        if (mountedRef.current) await refresh();
      } catch (err) {
        if (mountedRef.current && (err as Error)?.message === 'redirected') {
          setDoorOpen((prev) => ({ ...prev, [device]: false }));
          setInlineEnroll({ kind: 'open-need-pin', host, way: 'screen' });
        } else if (mountedRef.current && (err as Error)?.message !== 'closed') {
          setError(unifiedWords(locale).signIn.handoffFailed);
        }
      } finally {
        if (mountedRef.current) setBusyAction(null);
      }
    },
    [boxInputs, doorOpen, env, keyPair, locale, onEnrolledChanged, refresh, registry],
  );

  const connectBoxViaScreen = useCallback(
    (device: string) => {
      const box = boxInputs.find((b) => b.device === device);
      if (box?.host) setInlineEnroll({ kind: 'open-need-pin', host: box.host, way: 'screen' });
    },
    [boxInputs],
  );

  const connectBoxViaKit = useCallback(
    (device: string) => {
      const box = boxInputs.find((b) => b.device === device);
      if (box?.host) setInlineEnroll({ kind: 'open-need-pin', host: box.host, way: 'recover' });
    },
    [boxInputs],
  );

  /** Links (or creates/adopts/replaces) the single `app.whombat.com` passkey across every connected Whombat and Home box. */
  const runLinkConnected = useCallback(
    async (mode: 'default' | 'replace') => {
      setBusyAction('link-all');
      setError(null);
      setNotice(null);
      if (mode === 'default') setHintMissingOffer(false);
      const openedWhombats: ApplianceSession[] = [];
      const openedHomeConns: HomeConnection[] = [];
      const linkedHomeIds = new Set<string>();
      const connectionProblems: PersonalLinkOutcome[] = [];
      let linkedOutcomes: PersonalLinkOutcome[] = [];
      let madePersisted = false;
      const onPrompt = (s: PersonalPasskeyStep) => setPrompt(personalPasskeyWords(locale).prompts[s]);
      try {
        const onlyUnlinked = mode === 'default' && summary.keyAction === 'reuse';
        const currentKnown = registry.list();
        const whombatTargets: PersonalPasskeyTarget[] = [];
        for (const b of summary.boxes) {
          if (b.kind !== 'whombat' || !b.enrolled || !b.reachable || b.status === 'needs_update') continue;
          if (onlyUnlinked && b.hasUnifiedKey) continue;
          const k = knownFor(currentKnown, b.device, b.host);
          if (!k?.enrolled) continue;
          const session = openBoxSession(env, keyPair, k);
          openedWhombats.push(session);
          const ok = await waitForOpen(session);
          if (!ok) {
            connectionProblems.push({
              appliance: k.peerId,
              name: b.name,
              kind: 'offline',
              reason: 'unreachable',
            });
            continue;
          }
          whombatTargets.push({
            appliance: k.peerId,
            session,
            name: b.name,
            armBackups: true,
          });
        }

        const ownHomes = readWebOwnHomeBoxes();
        const homeTargets: PersonalPasskeyTarget[] = [];
        for (const b of summary.boxes) {
          if (b.kind !== 'homebox' || !b.enrolled || !b.reachable || b.status === 'needs_update') continue;
          if (onlyUnlinked && b.hasUnifiedKey) continue;
          const rec = ownHomeBoxOfLinked(ownHomes, b);
          const host = resolveHomeHost(rec, b.host);
          if (!rec || !host) {
            connectionProblems.push({
              appliance: rec?.box ?? b.device,
              name: b.name,
              kind: 'offline',
              reason: 'unreachable',
              homeBox: true,
            });
            continue;
          }
          const conn = openHomeBoxConnection(rec.box as PeerIdString, host);
          openedHomeConns.push(conn);
          const waited = await waitForHomeConnection(conn, SESSION_WAIT_MS);
          if (waited.kind === 'open') {
            homeTargets.push({
              kind: 'homebox',
              appliance: rec.box,
              home: waited.session,
              name: b.name,
            });
          } else if (waited.kind === 'refused') {
            connectionProblems.push({
              appliance: rec.box,
              name: b.name,
              kind: 'refused',
              reason: waited.reason === 'unsupported_version' ? 'unsupported' : 'not_allowed',
              homeBox: true,
            });
          } else {
            connectionProblems.push({
              appliance: rec.box,
              name: b.name,
              kind: 'offline',
              reason: 'unreachable',
              homeBox: true,
            });
          }
        }

        const allTargets = [...whombatTargets, ...homeTargets];
        if (allTargets.length === 0) {
          if (connectionProblems.length > 0) {
            await refresh();
            const msg = linkFailureMessage(connectionProblems, locale);
            if (msg) setError(msg);
          }
          return;
        }

        let latestList = mode === 'replace' ? null : PERSONAL_LIST.get();
        let yourKeyBind: SetYourKeyBody | null = null;
        const homeTargetIds = new Set(homeTargets.map((h) => h.appliance));
        const bindAccountId = cloud.account.accountId;

        const persistCreatedKey = async (
          list: NonNullable<typeof latestList>,
          bind: SetYourKeyBody | null | undefined,
        ) => {
          if (bind) {
            const saved = await bindYourKey(env.control, bind);
            if (saved) setYourKey(saved);
          }
          await publishPersonalPasskeyList(env.control, list);
          madePersisted = true;
          setHintMissingOffer(false);
        };

        const makeAndLinkAll = async () => {
          const first = allTargets[0];
          if (!first) return;
          if (first.kind === 'homebox') {
            const made = await makePersonalPasskeyOnHome({
              home: first.home,
              platform: PASSKEYS,
              appliance: first.appliance,
              name: browserLabel(),
              rpId: HOSTED_APP_RP_ID,
              bindAccountId,
              onPrompt,
            });
            latestList = made.list;
            linkedHomeIds.add(first.appliance);
            PERSONAL_LIST.put(made.list, [{ appliance: first.appliance, kind: 'linked' }]);
            // Bind `yourKey` and publish immediately after creating the passkey so cancelling the multi-box link
            // touch never leaves Control pointing at the old missing passkey.
            await persistCreatedKey(made.list, made.yourKeyBind);
          } else {
            const made = await makePersonalPasskey({
              session: first.session,
              platform: PASSKEYS,
              appliance: first.appliance,
              endpoint: keyPair.peerId,
              name: browserLabel(),
              armBackups: true,
              rpId: HOSTED_APP_RP_ID,
              bindAccountId,
              onPrompt,
            });
            latestList = made.list;
            PERSONAL_LIST.put(made.list, [{ appliance: first.appliance, kind: 'linked' }]);
            await persistCreatedKey(made.list, made.yourKeyBind);
          }
          if (allTargets.length > 1) {
            const linked = await linkPersonalPasskey({
              targets: allTargets,
              platform: PASSKEYS,
              endpoint: keyPair.peerId,
              endpointKey: keyPair.identity,
              name: browserLabel(),
              rpId: HOSTED_APP_RP_ID,
              list: latestList,
              credentialId: latestList.record.credentialId,
              bindAccountId,
              onPrompt,
            });
            latestList = linked.list;
            yourKeyBind = linked.yourKeyBind ?? null;
            linkedOutcomes = linked.outcomes;
            madePersisted = false;
            for (const o of linked.outcomes) {
              if (o.kind === 'linked' && homeTargetIds.has(o.appliance)) linkedHomeIds.add(o.appliance);
            }
            PERSONAL_LIST.put(linked.list, linked.outcomes);
          } else {
            linkedOutcomes = [
              {
                appliance: first.appliance,
                name: first.name ?? null,
                kind: 'linked',
                passkey: null,
                backups: 'skipped',
                ...(first.kind === 'homebox' ? { homeBox: true as const } : {}),
              },
            ];
          }
        };

        if (mode === 'replace') {
          // Never wipe `yourKey` before the replacement key is created: if the user cancels or creation fails,
          // the existing account hint stays intact; once creation succeeds, `bindYourKey` atomically replaces it.
          await makeAndLinkAll();
        } else if (summary.keyAction === 'create') {
          await makeAndLinkAll();
        } else {
          // For in-place `adopt` of an existing SPK `wo1:` key, seed `latestList` from Control's verified owner record
          // when browser localStorage does not hold it yet so linking succeeds in one touch.
          if (
            summary.keyAction === 'adopt' &&
            (!latestList || latestList.record.credentialId !== summary.targetCredentialId)
          ) {
            const adoptable = (controlPasskeys ?? []).find(
              (p) => p.id === summary.targetCredentialId && p.owner,
            );
            if (adoptable?.owner) {
              latestList = { record: adoptable.owner, places: [] };
            }
          }
          const linked = await linkPersonalPasskey({
            targets: allTargets,
            platform: PASSKEYS,
            endpoint: keyPair.peerId,
            endpointKey: keyPair.identity,
            name: browserLabel(),
            rpId: HOSTED_APP_RP_ID,
            list: latestList,
            credentialId: summary.targetCredentialId,
            bindAccountId,
            onPrompt,
          });
          latestList = linked.list;
          yourKeyBind = linked.yourKeyBind ?? null;
          linkedOutcomes = linked.outcomes;
          for (const o of linked.outcomes) {
            if (o.kind === 'linked' && homeTargetIds.has(o.appliance)) linkedHomeIds.add(o.appliance);
          }
          PERSONAL_LIST.put(linked.list, linked.outcomes);
        }

        if (latestList) {
          if (!madePersisted) {
            if (yourKeyBind) {
              const saved = await bindYourKey(env.control, yourKeyBind);
              if (saved) setYourKey(saved);
            }
            await publishPersonalPasskeyList(env.control, latestList);
          }
          if (mode === 'replace') {
            setLinkedHomeBoxes(new Set(linkedHomeIds));
          } else if (linkedHomeIds.size > 0) {
            setLinkedHomeBoxes((prev) => new Set([...prev, ...linkedHomeIds]));
          }
        }
        setHintMissingOffer(false);
        await refresh();
        const failureMsg = linkFailureMessage([...linkedOutcomes, ...connectionProblems], locale);
        if (failureMsg) setError(failureMsg);
      } catch (err) {
        if (madePersisted) {
          if (mode === 'replace') {
            setLinkedHomeBoxes(new Set(linkedHomeIds));
          } else if (linkedHomeIds.size > 0) {
            setLinkedHomeBoxes((prev) => new Set([...prev, ...linkedHomeIds]));
          }
          await refresh();
        } else if (
          (mode === 'default' || mode === 'replace') &&
          (summary.keyAction === 'reuse' || summary.keyAction === 'adopt') &&
          (err instanceof PasskeyCancelled ||
            personalPasskeyNoneHere(err) ||
            err instanceof PersonalPasskeyListMissing)
        ) {
          // Browsers map a deleted or other-manager passkey to `NotAllowedError` (`PasskeyCancelled`): keep the
          // explicit "Create a new one" offer available for both `reuse` and `adopt` without wiping `yourKey`.
          setHintMissingOffer(true);
        }
        if (!(err instanceof PasskeyCancelled)) {
          setError(personalPasskeyProblem(err, locale));
        }
      } finally {
        for (const s of openedWhombats) s.close();
        for (const c of openedHomeConns) c.close();
        setPrompt(null);
        setBusyAction(null);
      }
    },
    [cloud.account.accountId, controlPasskeys, env, keyPair, locale, refresh, registry, summary],
  );

  const linkAllConnected = useCallback(() => runLinkConnected('default'), [runLinkConnected]);
  const replaceMissingKey = useCallback(() => runLinkConnected('replace'), [runLinkConnected]);

  const verifyBackups = useCallback(
    async (device: string) => {
      const credId = summary.targetCredentialId;
      const box = summary.boxes.find((b) => b.device === device);
      const k = box ? knownFor(registry.list(), box.device, box.host) : undefined;
      if (!credId || !k?.enrolled) return;
      setBusyAction(`verify:${device}`);
      setError(null);
      const session = openBoxSession(env, keyPair, k);
      try {
        if (!(await waitForOpen(session))) throw new PasskeyError('unreachable');
        let check: Awaited<ReturnType<typeof sessionOps.backupPasskeyVerifyBegin>> | null = null;
        try {
          check = await sessionOps.backupPasskeyVerifyBegin(session, credId);
        } catch (beginErr) {
          const beginCode = beginErr instanceof OperationError ? operationReason(beginErr) : null;
          if (beginCode !== 'backup_passkey_saving') throw beginErr;
        }
        if ((check && check.salt !== KIT_PRF_SALT_V2_B64) || !PASSKEYS.prf) {
          throw new PasskeyError('unsupported');
        }
        const got = await PASSKEYS.prf({
          credentialIds: [credId],
          salt: KIT_PRF_SALT_V2,
          rpId: HOSTED_APP_RP_ID,
        });
        if (!got?.output || got.credentialId !== credId) {
          got?.output?.fill(0);
          throw new PasskeyError('unsupported');
        }
        const prfCopy = !check ? got.output.slice() : null;
        let noRemoteBackup = false;
        try {
          if (!check && prfCopy) {
            // The unified passkey wasn't armed in `backup_passkey_keys` yet (e.g. linked before backups or adopted):
            // arm it now using a slice of the same PRF output, then start and confirm the check in the same touch.
            const armed = await sessionOps.backupPasskeyKeySet(
              session,
              backupKeyInput(credId, prfCopy, k.peerId),
            );
            const stateAfterArm = armed?.bringBack?.state;
            if (stateAfterArm === 'none' || stateAfterArm === 'paper_only') {
              noRemoteBackup = true;
            } else {
              check = await sessionOps.backupPasskeyVerifyBegin(session, credId);
              if (check.salt !== KIT_PRF_SALT_V2_B64) throw new PasskeyError('unsupported');
            }
          }
          if (!noRemoteBackup) {
            if (!check) throw new PasskeyError('failed');
            const verified = await confirmPasskeyBackupCheck(
              { session, appliance: k.peerId },
              check,
              got.output,
            );
            if (!verified) throw new PasskeyError('invalid');
          }
        } finally {
          prfCopy?.fill(0);
          got.output.fill(0);
        }
        await refresh();
        if (noRemoteBackup) {
          setError(unifiedWords(locale).migration.boxStatusUpdate);
        }
      } catch (err) {
        if (!(err instanceof PasskeyCancelled)) {
          setError(migrationBackupProblem(err, locale));
        }
      } finally {
        session.close();
        setBusyAction(null);
      }
    },
    [env, keyPair, locale, refresh, registry, summary],
  );

  const retireBoxConfirmed = useCallback(
    async (device: string, opts?: { inBatch?: boolean }): Promise<string | null> => {
      const credId = summary.targetCredentialId;
      const box = summary.boxes.find((b) => b.device === device);
      const k = box ? knownFor(registry.list(), box.device, box.host) : undefined;
      if (!credId || !k?.enrolled) return null;
      if (!opts?.inBatch) {
        setBusyAction(`retire:${device}`);
        setError(null);
      }
      const session = openBoxSession(env, keyPair, k);
      try {
        if (!(await waitForOpen(session))) throw new PasskeyError('unreachable');
        const out = await sessionOps.personalPasskeyRetireLegacy(session, { keepCredentialId: credId });
        const removedPersonal = out.removed.some((r) => r.rpId === PERSONAL_PASSKEY_RP_ID);
        // Never call WebAuthn `PASSKEYS.forget` here: another offline/locked Whombat may still depend on that key.
        setSnapshots((prev) => ({
          ...prev,
          [device]: {
            ...(prev[device] ?? {
              reachable: true,
              protocolMinor: null,
              passkeys: [],
              backupState: 'verified',
              hadLegacyPersonal: false,
            }),
            legacyRetired: true,
            hadLegacyPersonal: (prev[device]?.hadLegacyPersonal ?? false) || removedPersonal,
          },
        }));
        if (!opts?.inBatch) await refresh();
        return null;
      } catch (err) {
        const errCode = err instanceof OperationError ? operationReason(err) : null;
        if (errCode === 'backup_not_verified') {
          const freshBackup = await sessionOps.backupStatus(session).catch(() => null);
          const bringBackState = freshBackup?.summary.bringBack?.state;
          if (bringBackState === 'none' || bringBackState === 'paper_only') {
            const msg = unifiedWords(locale).migration.boxStatusUpdate;
            if (!opts?.inBatch) setError(msg);
            return msg;
          }
          setSnapshots((prev) => ({
            ...prev,
            [device]: {
              ...(prev[device] ?? {
                reachable: true,
                protocolMinor: null,
                passkeys: null,
                legacyRetired: false,
                hadLegacyPersonal: false,
              }),
              backupState: 'unverified',
            },
          }));
        }
        const msg = migrationBackupProblem(err, locale);
        if (!opts?.inBatch) setError(msg);
        return msg;
      } finally {
        session.close();
        if (!opts?.inBatch) setBusyAction(null);
      }
    },
    [env, keyPair, locale, refresh, registry, summary],
  );

  const retireLegacyOnBox = useCallback(
    async (device: string) => {
      const box = summary.boxes.find((b) => b.device === device);
      if (!box) return;
      const names = box.legacyPasskeys.map((p) => p.name);
      if (names.length > 0 && !window.confirm(unifiedWords(locale).migration.boxRetireConfirm(names))) {
        return;
      }
      await retireBoxConfirmed(device);
    },
    [locale, retireBoxConfirmed, summary.boxes],
  );

  const retireAllReady = useCallback(async () => {
    const ready = summary.boxes.filter((b) => b.canRetireLegacy);
    if (ready.length === 0) return;
    const names = [...new Set(ready.flatMap((b) => b.legacyPasskeys.map((p) => p.name)))];
    if (names.length > 0 && !window.confirm(unifiedWords(locale).migration.boxRetireConfirm(names))) {
      return;
    }
    setBusyAction('retire-all');
    setError(null);
    let firstError: string | null = null;
    try {
      for (const box of ready) {
        const err = await retireBoxConfirmed(box.device, { inBatch: true });
        if (err && !firstError) firstError = err;
      }
      await refresh();
      if (firstError) setError(firstError);
    } finally {
      setBusyAction(null);
    }
  }, [locale, refresh, retireBoxConfirmed, summary.boxes]);

  const removeLegacyControlPasskeys = useCallback(async () => {
    const retirePasskey = env.control.retirePasskey;
    if (
      !retirePasskey ||
      !summary.canRemoveLegacyControl ||
      !summary.targetCredentialId ||
      kitEnvelopes === null ||
      controlPasskeys === null
    )
      return;
    const protectedSet = new Set(summary.protectedControlPasskeyIds);
    const removable = summary.legacyControlPasskeys.filter((pk) => !protectedSet.has(pk.id));
    if (removable.length === 0) return;
    const names = removable.map((pk) => pk.name || pk.id);
    if (!window.confirm(unifiedWords(locale).migration.tidyRemoveControlConfirm(names))) {
      return;
    }
    const checkedAppliances = boxInputs.filter((b) => b.peerId).map((b) => b.peerId as string);
    setBusyAction('control-legacy');
    setError(null);
    setNotice(null);
    try {
      let removed = 0;
      let failed = 0;
      for (const pk of removable) {
        try {
          // Use Control's kit-locked guarded retirement so a concurrent recovery kit write can never be dropped.
          await retirePasskey(pk.id, {
            replacementId: summary.targetCredentialId,
            expectedRevision: pk.owner?.revision ?? null,
            checkedAppliances,
          });
          removed++;
          // Only tell the browser to forget a credential AFTER Control actually retired it.
          await PASSKEYS.forget?.(pk.id, HOSTED_APP_RP_ID).catch(() => {});
        } catch {
          failed++;
        }
      }
      if (removed > 0) {
        await refresh();
      }
      if (failed > 0) {
        setError(unifiedWords(locale).migration.tidyControlRemoveFailed);
      } else if (removed > 0) {
        setNotice(unifiedWords(locale).migration.tidyControlRemoved);
      }
    } finally {
      setBusyAction(null);
    }
  }, [boxInputs, controlPasskeys, env.control, kitEnvelopes, locale, refresh, summary]);

  const finish = useCallback(() => {
    const enrolled = registry.list().filter((a) => a.enrolled);
    onNavigate(enrolled.length >= 2 ? '/all' : '/');
  }, [onNavigate, registry]);

  const exit = useCallback(() => onNavigate('/whombats'), [onNavigate]);

  return {
    step,
    setStep,
    loading,
    busyAction,
    prompt,
    error,
    notice,
    clearError: () => setError(null),
    summary,
    accountEmail: cloud.account.email,
    inlineEnroll,
    closeInlineEnroll: () => setInlineEnroll(null),
    onInlineEnrolled: () => {
      setInlineEnroll(null);
      setRegRev((n) => n + 1);
      onEnrolledChanged?.();
      void refresh();
    },
    refresh,
    unlockWithPasskey,
    connectBoxViaBridge,
    connectBoxViaScreen,
    connectBoxViaKit,
    linkAllConnected,
    hintMissingOffer,
    replaceMissingKey,
    verifyBackups,
    retireLegacyOnBox,
    retireAllReady,
    removeLegacyControlPasskeys,
    finish,
    exit,
  };
}
