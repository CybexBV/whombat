/**
 * Live orchestration hook for mobile Guided Passkey Setup / Migration (`apps/mobile/src/managed/migration/`).
 * Connects to enrolled Whombats and Whombat Home boxes to inspect passkeys & backup verification state, unlocks locked
 * boxes via pure discoverable passkey sign-in or native screen/pairing/kit flows, links/creates/adopts the single
 * `app.whombat.com` passkey, verifies backups in one touch (arming on demand if needed), and retires older passkeys
 * safely behind explicit confirmation sheets.
 */
import { type HomeBoxReach, homeV2Lang } from '@whombat/client/home-box/v2';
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
  type ControlApi,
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
  type SetYourKeyBody,
  type YourKeyHint,
} from '@whombat/client/managed';
import { type ApplianceSession, OperationError, sessionOps } from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import { KIT_PRF_SALT_V2, KIT_PRF_SALT_V2_B64 } from '@whombat/core/backup';

type KitEnvelope = Awaited<ReturnType<ControlApi['kitEnvelopes']>>[number];

import { HOSTED_APP_RP_ID, PERSONAL_PASSKEY_RP_ID, type PeerIdString } from '@whombat/protocol/session';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { nativeHomeDevice } from '../../homeBoxApp/native';
import { useI18n } from '../../i18n';
import { COMMUNITY_ORG } from '../community';
import { connectJoinedAppliance, connectManagedAppliance } from '../connectAppliance';
import { type EndpointKey, type ManagedEnvironment, phoneLabel } from '../env';
import type { MobileDirectEnrollIntent } from '../MobileDirectEnroll';
import { openAllWithMobilePasskey } from '../MobilePersonalSignIn';
import { PASSKEYS, PERSONAL_LIST } from '../passkeyEnv';
import type { MigrationConfirmAction, MigrationStep, MobilePasskeyMigrationController } from './types';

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

/** Latched in-memory across mounts in this app run so Step 4 remembers retired `whombat.app` keys. */
let sessionLegacyPeers: string[] = [];

function resolveHomeHost(
  rec: Pick<OwnHomeBox, 'host'> | null | undefined,
  linkHost: string | null | undefined,
): string | null {
  return ownLinkHostOf(rec?.host) ?? ownLinkHostOf(linkHost);
}

function openMobileHomeConnection(
  box: PeerIdString,
  rec: Pick<OwnHomeBox, 'address' | 'handle' | 'host' | 'device'> | null,
  host: string | null,
  locale: string,
): HomeConnection {
  const device = nativeHomeDevice();
  const routes: HomeBoxReach[] = [];
  if (rec?.address) routes.push({ route: 'home_network', address: rec.address, handle: rec.handle });
  if (host) routes.push({ route: 'own_link', host, device: rec?.device ?? null });
  return createHomeConnection({
    box,
    reach: () => routes,
    openRoute: homeRouteOpener({
      whombat: () => null,
      ...(device.webSocket && { webSocket: device.webSocket }),
      lang: () => locale,
    }),
    identity: () => device.identity.get(),
    appKind: 'phone',
    appVersion: device.appVersion,
    lang: () => homeV2Lang(locale),
    ...(device.crypto && { crypto: device.crypto }),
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
        if (closedCount >= 2 || st.retryAt === null) {
          finish({ kind: 'offline' });
        }
      }
    });
  });
}

async function inspectMobileHomeBox(
  rec: OwnHomeBox,
  host: string | null,
  locale: string,
): Promise<LiveHomeSnapshot> {
  const conn = openMobileHomeConnection(rec.box as PeerIdString, rec, host, locale);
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

function openMobileBoxSession(
  env: ManagedEnvironment,
  registry: ApplianceRegistry,
  joinedRegistry: ApplianceRegistry | undefined,
  keyPair: EndpointKey,
  known: KnownAppliance,
): ApplianceSession {
  const s =
    known.orgId === COMMUNITY_ORG && joinedRegistry
      ? connectJoinedAppliance(env, joinedRegistry, keyPair, known)
      : connectManagedAppliance(env, registry, keyPair, known);
  s.connect();
  return s;
}

async function inspectWhombat(
  env: ManagedEnvironment,
  registry: ApplianceRegistry,
  joinedRegistry: ApplianceRegistry | undefined,
  keyPair: EndpointKey,
  known: KnownAppliance,
  targetCredentialId: string | null,
): Promise<LiveBoxSnapshot> {
  const session = openMobileBoxSession(env, registry, joinedRegistry, keyPair, known);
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

export function useMobilePasskeyMigration({
  env,
  cloud,
  orgId,
  keyPair,
  registry,
  joinedRegistry,
  onDone,
  onExit,
  onEnrolledChanged,
}: {
  env: ManagedEnvironment;
  cloud: ControlSession;
  orgId: string;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  joinedRegistry?: ApplianceRegistry;
  onDone: () => void;
  onExit: () => void;
  onEnrolledChanged?: () => void;
}): MobilePasskeyMigrationController {
  const { rawLocale } = useI18n();
  const locale = rawLocale;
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
  const [linkedHomeBoxes, setLinkedHomeBoxes] = useState<ReadonlySet<string>>(() => {
    const saved = PERSONAL_LIST.get();
    return new Set(saved?.homeBoxes ?? []);
  });
  const [legacyPersonalPeers, setLegacyPersonalPeers] = useState<readonly string[]>(() => sessionLegacyPeers);
  const [ownHomes, setOwnHomes] = useState<readonly OwnHomeBox[]>(() => nativeHomeDevice().own.list());
  const [inlineEnroll, setInlineEnroll] = useState<MobileDirectEnrollIntent | null>(null);
  const [confirmAction, setConfirmAction] = useState<MigrationConfirmAction | null>(null);
  const [hintMissingOffer, setHintMissingOffer] = useState(false);
  const [regRev, setRegRev] = useState(0);
  const refreshSeq = useRef(0);

  const allKnown = useCallback((): KnownAppliance[] => {
    const account = registry.list();
    const joined = joinedRegistry?.list() ?? [];
    const seen = new Set(account.map((a) => a.device));
    return [...account, ...joined.filter((j) => !seen.has(j.device))];
  }, [joinedRegistry, registry]);

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    setLoading(true);
    try {
      const ownStore = nativeHomeDevice().own;
      await (ownStore as { ready?: Promise<void> }).ready?.catch(() => {});
      const [acc, key, pks, kits] = await Promise.all([
        env.control.linkAccount?.().catch(() => null) ?? Promise.resolve(null),
        env.control.yourKey?.().catch(() => null) ?? Promise.resolve(null),
        env.control.passkeys().catch(() => null),
        env.control.kitEnvelopes().catch(() => null),
      ]);
      if (refreshSeq.current !== seq) return;
      setLinkAccount(acc);
      setYourKey(key);
      setControlPasskeys(pks);
      setKitEnvelopes(kits);

      const savedList = PERSONAL_LIST.get();
      if (key && savedList?.record.credentialId === key.credentialId) {
        const unlinked = new Set(PERSONAL_LIST.unlinked());
        const persisted = [...(savedList.homeBoxes ?? []), ...savedList.record.appliances].filter(
          (peer) => !unlinked.has(peer),
        );
        setLinkedHomeBoxes((prev) => {
          const next = new Set<string>();
          for (const p of prev) if (!unlinked.has(p)) next.add(p);
          for (const p of persisted) next.add(p);
          return next;
        });
      } else if (!key) {
        setLinkedHomeBoxes(new Set());
      }

      // Sync Home box device/host records into the phone's own store so Home boxes matched by address keep device IDs.
      const currentHomes = ownStore.list();
      if (acc) {
        for (const box of acc.boxes) {
          if (box.kind !== 'homebox') continue;
          const rec = ownHomeBoxOfLinked(currentHomes, box);
          const host = ownLinkHostOf(box.host);
          if (rec && (!rec.device || (host && rec.host !== host))) {
            ownStore.put({ ...rec, device: box.device, ...(host ? { host } : {}) });
          }
        }
      }
      const updatedHomes = ownStore.list();
      setOwnHomes(updatedHomes);

      const known = allKnown();
      const targetCred = key?.credentialId ?? null;
      const toInspect: Array<{ device: string; known: KnownAppliance }> = [];
      const seenPeers = new Set<string>();
      for (const box of acc?.boxes ?? []) {
        if (box.kind === 'homebox') continue;
        const k = knownFor(known, box.device, box.host);
        if (k?.enrolled) {
          toInspect.push({ device: box.device, known: k });
          seenPeers.add(k.peerId);
        }
      }
      for (const k of known) {
        if (!k.enrolled || seenPeers.has(k.peerId)) continue;
        toInspect.push({ device: k.device, known: k });
        seenPeers.add(k.peerId);
      }

      const homesToInspect: Array<{ device: string; rec: OwnHomeBox; host: string | null }> = [];
      for (const box of acc?.boxes ?? []) {
        if (box.kind !== 'homebox') continue;
        const rec = ownHomeBoxOfLinked(updatedHomes, box);
        const host = resolveHomeHost(rec, box.host);
        if (rec && (host || rec.address)) {
          homesToInspect.push({ device: box.device, rec, host });
        }
      }

      const [inspectedBoxes, inspectedHomes] = await Promise.all([
        Promise.all(
          toInspect.map(
            async ({ device, known: k }) =>
              [device, await inspectWhombat(env, registry, joinedRegistry, keyPair, k, targetCred)] as const,
          ),
        ),
        Promise.all(
          homesToInspect.map(
            async ({ device, rec, host }) => [device, await inspectMobileHomeBox(rec, host, locale)] as const,
          ),
        ),
      ]);
      if (refreshSeq.current !== seq) return;
      const nextSnaps: Record<string, LiveBoxSnapshot> = {};
      for (const [device, snap] of inspectedBoxes) nextSnaps[device] = snap;
      setSnapshots((prev) => {
        const merged: Record<string, LiveBoxSnapshot> = {};
        for (const [device, snap] of Object.entries(nextSnaps)) {
          const prior = prev[device];
          merged[device] = {
            ...snap,
            legacyRetired: prior?.legacyRetired ?? false,
            hadLegacyPersonal: (prior?.hadLegacyPersonal ?? false) || snap.hadLegacyPersonal,
          };
        }
        return merged;
      });
      const nextHomeSnaps: Record<string, LiveHomeSnapshot> = {};
      for (const [device, snap] of inspectedHomes) nextHomeSnaps[device] = snap;
      setHomeSnapshots(nextHomeSnaps);
      const observedLegacyPeers = toInspect
        .filter(({ device }) => nextSnaps[device]?.hadLegacyPersonal)
        .map(({ known: k }) => k.peerId);
      if (observedLegacyPeers.length > 0) {
        setLegacyPersonalPeers((prev) => {
          const merged = [...new Set([...prev, ...observedLegacyPeers])];
          sessionLegacyPeers = merged;
          return merged;
        });
      }
      setRegRev((n) => n + 1);
    } finally {
      if (refreshSeq.current === seq) setLoading(false);
    }
  }, [allKnown, env, joinedRegistry, keyPair, locale, registry]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `regRev` forces reading the live registry after enrollments.
  const knownList = useMemo(() => allKnown(), [allKnown, regRev]);

  const boxInputs = useMemo<MigrationBoxInput[]>(() => {
    const out: MigrationBoxInput[] = [];
    const seenPeers = new Set<string>();
    const seenDevices = new Set<string>();
    for (const box of linkAccount?.boxes ?? []) {
      seenDevices.add(box.device);
      if (box.kind === 'homebox') {
        const own = ownHomeBoxOfLinked(ownHomes, box);
        const homeSnap = homeSnapshots[box.device];
        const hasKey = own !== null && yourKey !== null && linkedHomeBoxes.has(own.box);
        const enrolled = own !== null && (homeSnap ? homeSnap.enrolled : true);
        const reachable =
          homeSnap !== undefined
            ? homeSnap.reachable
            : box.state === 'on' || box.state === 'grace' || own !== null;
        out.push({
          device: box.device,
          peerId: own?.box ?? null,
          name: own?.name || box.name || 'Whombat Home',
          kind: 'homebox',
          host: resolveHomeHost(own, box.host),
          enrolled,
          reachable,
          protocolMinor: homeSnap?.protocolMinor ?? null,
          passkeys:
            hasKey && yourKey
              ? [{ id: yourKey.credentialId, name: 'Your Whombats', rpId: HOSTED_APP_RP_ID }]
              : [],
          backupState: 'none',
          legacyRetired: false,
        });
        continue;
      }
      const k = knownFor(knownList, box.device, box.host);
      if (k) seenPeers.add(k.peerId);
      const snap = snapshots[box.device];
      out.push({
        device: box.device,
        peerId: k?.peerId ?? null,
        name: k?.name || box.name || box.host || box.device,
        kind: 'whombat',
        host: box.host ?? hostOfAddress(k?.ownAddress),
        enrolled: k?.enrolled === true,
        reachable: k?.enrolled ? (snap?.reachable ?? true) : box.state === 'on' || box.state === 'grace',
        protocolMinor: snap?.protocolMinor ?? null,
        passkeys: snap?.passkeys ?? null,
        backupState: snap?.backupState ?? 'unknown',
        legacyRetired: snap?.legacyRetired ?? false,
        hadLegacyPersonal: snap?.hadLegacyPersonal ?? false,
        purpose: k?.purpose ?? null,
        accent: k?.accent ?? null,
      });
    }
    for (const k of knownList) {
      if (!k.enrolled || seenPeers.has(k.peerId) || seenDevices.has(k.device)) continue;
      const snap = snapshots[k.device];
      out.push({
        device: k.device,
        peerId: k.peerId,
        name: k.name || hostOfAddress(k.ownAddress) || k.device,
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
  }, [linkAccount, knownList, ownHomes, snapshots, homeSnapshots, linkedHomeBoxes, yourKey]);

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

  /** Unlocks any already-linked Whombats and Home boxes on this phone via pure discoverable passkey sign-in. */
  const unlockWithPasskey = useCallback(async () => {
    setBusyAction('unlock-passkey');
    setError(null);
    setNotice(null);
    try {
      await openAllWithMobilePasskey({
        env,
        keyPair,
        registry,
        orgId,
        linkBoxes: linkAccount?.boxes ?? [],
        locale,
      });
      setRegRev((n) => n + 1);
      onEnrolledChanged?.();
      await refresh();
    } catch (err) {
      if (!(err instanceof PasskeyCancelled)) {
        setError(personalPasskeyProblem(err, locale));
      }
    } finally {
      setBusyAction(null);
    }
  }, [env, keyPair, linkAccount?.boxes, locale, onEnrolledChanged, orgId, refresh, registry]);

  const startInlineEnroll = useCallback(
    (device: string, way: MobileDirectEnrollIntent['way']) => {
      const box = boxInputs.find((b) => b.device === device);
      if (box?.host) {
        setInlineEnroll({ device: box.device, host: box.host, name: box.name, way });
      }
    },
    [boxInputs],
  );

  const connectBoxViaPair = useCallback(
    (device: string) => startInlineEnroll(device, 'pair'),
    [startInlineEnroll],
  );
  const connectBoxViaScreen = useCallback(
    (device: string) => startInlineEnroll(device, 'screen'),
    [startInlineEnroll],
  );
  const connectBoxViaKit = useCallback(
    (device: string) => startInlineEnroll(device, 'recover'),
    [startInlineEnroll],
  );

  /** Links (or creates/adopts/replaces) the single `app.whombat.com` passkey across every connected Whombat and Home box. */
  const runLinkConnected = useCallback(
    async (mode: 'default' | 'replace') => {
      const platform = PASSKEYS;
      if (!platform) {
        setError(personalPasskeyProblem(new PasskeyError('unsupported'), locale));
        return;
      }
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
        const currentKnown = allKnown();
        const whombatTargets: PersonalPasskeyTarget[] = [];
        for (const b of summary.boxes) {
          if (b.kind !== 'whombat' || !b.enrolled || !b.reachable || b.status === 'needs_update') continue;
          if (onlyUnlinked && b.hasUnifiedKey) continue;
          const k = knownFor(currentKnown, b.device, b.host);
          if (!k?.enrolled) continue;
          const session = openMobileBoxSession(env, registry, joinedRegistry, keyPair, k);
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

        const currentHomes = nativeHomeDevice().own.list();
        const homeTargets: PersonalPasskeyTarget[] = [];
        for (const b of summary.boxes) {
          if (b.kind !== 'homebox' || !b.enrolled || !b.reachable || b.status === 'needs_update') continue;
          if (onlyUnlinked && b.hasUnifiedKey) continue;
          const rec = ownHomeBoxOfLinked(currentHomes, b);
          const host = resolveHomeHost(rec, b.host);
          if (!rec || (!host && !rec.address)) {
            connectionProblems.push({
              appliance: rec?.box ?? b.device,
              name: b.name,
              kind: 'offline',
              reason: 'unreachable',
              homeBox: true,
            });
            continue;
          }
          const conn = openMobileHomeConnection(rec.box as PeerIdString, rec, host, locale);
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
              platform,
              appliance: first.appliance,
              name: phoneLabel(locale),
              rpId: HOSTED_APP_RP_ID,
              bindAccountId,
              onPrompt,
            });
            latestList = made.list;
            linkedHomeIds.add(first.appliance);
            PERSONAL_LIST.put(made.list, [{ appliance: first.appliance, kind: 'linked' }]);
            await persistCreatedKey(made.list, made.yourKeyBind);
          } else {
            const made = await makePersonalPasskey({
              session: first.session,
              platform,
              appliance: first.appliance,
              endpoint: keyPair.peerId,
              name: phoneLabel(locale),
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
              platform,
              endpoint: keyPair.peerId,
              endpointKey: keyPair.identity,
              name: phoneLabel(locale),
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

        if (mode === 'replace' || summary.keyAction === 'create') {
          await makeAndLinkAll();
        } else {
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
            platform,
            endpoint: keyPair.peerId,
            endpointKey: keyPair.identity,
            name: phoneLabel(locale),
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
    [
      allKnown,
      cloud.account.accountId,
      controlPasskeys,
      env,
      joinedRegistry,
      keyPair,
      locale,
      refresh,
      registry,
      summary,
    ],
  );

  const linkAllConnected = useCallback(() => runLinkConnected('default'), [runLinkConnected]);
  const replaceMissingKey = useCallback(() => runLinkConnected('replace'), [runLinkConnected]);

  const verifyBackups = useCallback(
    async (device: string) => {
      const credId = summary.targetCredentialId;
      const box = summary.boxes.find((b) => b.device === device);
      const k = box ? knownFor(allKnown(), box.device, box.host) : undefined;
      if (!credId || !k?.enrolled) return;
      if (!PASSKEYS?.prf) {
        setError(migrationBackupProblem(new PasskeyError('unsupported'), locale));
        return;
      }
      setBusyAction(`verify:${device}`);
      setError(null);
      const session = openMobileBoxSession(env, registry, joinedRegistry, keyPair, k);
      try {
        if (!(await waitForOpen(session))) throw new PasskeyError('unreachable');
        let check: Awaited<ReturnType<typeof sessionOps.backupPasskeyVerifyBegin>> | null = null;
        try {
          check = await sessionOps.backupPasskeyVerifyBegin(session, credId);
        } catch (beginErr) {
          const beginCode = beginErr instanceof OperationError ? operationReason(beginErr) : null;
          if (beginCode !== 'backup_passkey_saving') throw beginErr;
        }
        if (check && check.salt !== KIT_PRF_SALT_V2_B64) {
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
    [allKnown, env, joinedRegistry, keyPair, locale, refresh, registry, summary],
  );

  const retireBoxConfirmed = useCallback(
    async (device: string, opts?: { inBatch?: boolean }): Promise<string | null> => {
      const credId = summary.targetCredentialId;
      const box = summary.boxes.find((b) => b.device === device);
      const k = box ? knownFor(allKnown(), box.device, box.host) : undefined;
      if (!credId || !k?.enrolled) return null;
      if (!opts?.inBatch) {
        setBusyAction(`retire:${device}`);
        setError(null);
      }
      const session = openMobileBoxSession(env, registry, joinedRegistry, keyPair, k);
      try {
        if (!(await waitForOpen(session))) throw new PasskeyError('unreachable');
        const out = await sessionOps.personalPasskeyRetireLegacy(session, { keepCredentialId: credId });
        const removedPersonal = out.removed.some((r) => r.rpId === PERSONAL_PASSKEY_RP_ID);
        // Never call `PASSKEYS.forget` here: another offline/locked Whombat may still depend on that key.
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
    [allKnown, env, joinedRegistry, keyPair, locale, refresh, registry, summary],
  );

  const executeRetireAllReady = useCallback(async () => {
    const ready = summary.boxes.filter((b) => b.canRetireLegacy);
    if (ready.length === 0) return;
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
  }, [refresh, retireBoxConfirmed, summary.boxes]);

  const executeRemoveLegacyControl = useCallback(async () => {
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
    const checkedAppliances = boxInputs.filter((b) => b.peerId).map((b) => b.peerId as string);
    setBusyAction('control-legacy');
    setError(null);
    setNotice(null);
    try {
      let removed = 0;
      let failed = 0;
      for (const pk of removable) {
        try {
          await retirePasskey(pk.id, {
            replacementId: summary.targetCredentialId,
            expectedRevision: pk.owner?.revision ?? null,
            checkedAppliances,
          });
          removed++;
          await PASSKEYS?.forget?.(pk.id, HOSTED_APP_RP_ID).catch(() => {});
        } catch {
          failed++;
        }
      }
      if (removed > 0) await refresh();
      if (failed > 0) {
        setError(unifiedWords(locale).migration.tidyControlRemoveFailed);
      } else if (removed > 0) {
        setNotice(unifiedWords(locale).migration.tidyControlRemoved);
      }
    } finally {
      setBusyAction(null);
    }
  }, [boxInputs, controlPasskeys, env.control, kitEnvelopes, locale, refresh, summary]);

  const retireLegacyOnBox = useCallback(
    (device: string) => {
      const box = summary.boxes.find((b) => b.device === device);
      if (!box) return;
      const names = box.legacyPasskeys.map((p) => p.name);
      if (names.length === 0) {
        void retireBoxConfirmed(device);
        return;
      }
      setConfirmAction({ kind: 'retire-box', device, boxName: box.name, names });
    },
    [retireBoxConfirmed, summary.boxes],
  );

  const retireAllReady = useCallback(() => {
    const ready = summary.boxes.filter((b) => b.canRetireLegacy);
    if (ready.length === 0) return;
    const names = [...new Set(ready.flatMap((b) => b.legacyPasskeys.map((p) => p.name)))];
    if (names.length === 0) {
      void executeRetireAllReady();
      return;
    }
    setConfirmAction({ kind: 'retire-all', names });
  }, [executeRetireAllReady, summary.boxes]);

  const removeLegacyControlPasskeys = useCallback(() => {
    if (
      !env.control.retirePasskey ||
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
    setConfirmAction({ kind: 'remove-control', names });
  }, [controlPasskeys, env.control.retirePasskey, kitEnvelopes, summary]);

  const confirmProceed = useCallback(async () => {
    const action = confirmAction;
    if (!action) return;
    setConfirmAction(null);
    if (action.kind === 'retire-box') {
      await retireBoxConfirmed(action.device);
    } else if (action.kind === 'retire-all') {
      await executeRetireAllReady();
    } else if (action.kind === 'remove-control') {
      await executeRemoveLegacyControl();
    }
  }, [confirmAction, executeRemoveLegacyControl, executeRetireAllReady, retireBoxConfirmed]);

  const confirmCancel = useCallback(() => setConfirmAction(null), []);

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
    confirmAction,
    confirmProceed,
    confirmCancel,
    refresh,
    unlockWithPasskey,
    connectBoxViaPair,
    connectBoxViaScreen,
    connectBoxViaKit,
    linkAllConnected,
    hintMissingOffer,
    replaceMissingKey,
    verifyBackups,
    retireLegacyOnBox,
    retireAllReady,
    removeLegacyControlPasskeys,
    finish: onDone,
    exit: onExit,
  };
}
