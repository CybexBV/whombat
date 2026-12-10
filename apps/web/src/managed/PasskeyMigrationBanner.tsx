/**
 * The move to one passkey at app.whombat.com, as one calm line at the top of the shell (the notice slot, above the
 * screen). Two places show it:
 *
 * - A Whombat's older own address (`home.whombat.app`): that address and its separate passkeys are going away. The
 *   person who still has older passkeys is sent to the guided switch at app.whombat.com; everyone else (already
 *   switched, or invited) is offered this Whombat in app.whombat.com. It shows there whatever was chosen before,
 *   because the address itself is going away; “Later” hides it for this browser session only.
 * - app.whombat.com: for the Whombat's person while this Whombat or the account still has older passkeys, no passkey
 *   at all yet, or backups not yet checked with the one passkey. Gone by itself once everything is on one passkey.
 *   Never for an invited member.
 *
 * While it shows (or is still checking), the other passkey prompts in the slot wait, so two never stack.
 */
import {
  ACCOUNT_SITE_URL,
  type ControlApi,
  classifyBoxPasskeys,
  computeMigrationSummary,
  type MigrationBackupState,
  type Passkey,
  readLocalLink,
  type YourKeyHint,
} from '@whombat/client/managed';
import { type ApplianceSession, sessionOps } from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import type { PasskeySummary } from '@whombat/protocol/session';
import { ArrowRight, KeyRound } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { ManagedContext } from '../app/services';
import { Icon } from '../components/Icon';
import { currentLocale } from '../i18n/provider';
import styles from './PasskeyMigrationBanner.module.css';

/** What the line says, and what its button does. */
export type PasskeyBannerMode =
  /** An older own address, its person still has older passkeys: the guided switch at app.whombat.com. */
  | 'legacyMigrate'
  /** An older own address, already switched or invited: open this Whombat in app.whombat.com. */
  | 'legacyMove'
  /** app.whombat.com, older passkeys still in use: switch to one passkey. */
  | 'switch'
  /** app.whombat.com, the one passkey is here but older ones or a backup check remain. */
  | 'finish'
  /** app.whombat.com, no passkey anywhere yet: a welcoming first setup. */
  | 'setup';

type BackupStatusOutput = Awaited<ReturnType<typeof sessionOps.backupStatus>>;
type KitEnvelope = Awaited<ReturnType<ControlApi['kitEnvelopes']>>[number];

/* ───────────────────────────── What to show ───────────────────────────── */

/**
 * Where bringing this Whombat back stands for the one passkey, read the way the guided switch reads it, so the line
 * goes away exactly when the switch calls this Whombat done. Kept on this Whombat (or a status it couldn't give):
 * nothing to check.
 */
export function bannerBackupState(
  status: BackupStatusOutput | null,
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
  /** On a Whombat's older own address (`<name>.whombat.app`), or inside app.whombat.com. */
  place: 'legacy' | 'unified';
  member: boolean;
  /** The caller's own passkeys on this Whombat; null when the list couldn't be read. */
  mine: readonly PasskeySummary[] | null;
  backup: BackupStatusOutput | null;
  /** The account's one-passkey hint: null when it has none, undefined when the account couldn't be asked. */
  yourKey?: YourKeyHint | null | undefined;
  /** The account's passkeys at app.whombat.com; null when unknown. */
  controlPasskeys?: readonly Passkey[] | null;
  /** The account's passkey-locked recovery kits; null when unknown. */
  kitEnvelopes?: readonly KitEnvelope[] | null;
  peerId?: string | null;
  protocolMinor?: number | null;
}

/** Which line to show, or null for none. Pure: the hook below reads the facts, this decides. */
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

function kitRef(k: KitEnvelope) {
  return {
    credentialId: k.credentialId,
    rpId: k.rpId ?? null,
    appliancePeerId: k.appliance,
    applianceName: k.whombatName,
    generation: k.generation,
  };
}

/* ───────────────────────────── “Later”, for this session ───────────────────────────── */

const LATER_KEY = 'whombat:passkey-banner-later';
const VISIBILITY_RECHECK_MIN_MS = 60_000;
const BANNER_CHECK_TIMEOUT_MS = 10_000;

function laterKey(appliance: string, mode: PasskeyBannerMode): string {
  // On app.whombat.com, the move to one passkey applies across the whole account; on a legacy subdomain, per box.
  const scope = mode === 'legacyMigrate' || mode === 'legacyMove' ? appliance : 'account';
  return `${scope}|${mode}`;
}

function isLater(key: string): boolean {
  try {
    const v = JSON.parse(window.sessionStorage.getItem(LATER_KEY) ?? '[]') as unknown;
    return Array.isArray(v) && v.includes(key);
  } catch {
    return false;
  }
}

function rememberLater(key: string): void {
  try {
    const v = JSON.parse(window.sessionStorage.getItem(LATER_KEY) ?? '[]') as unknown;
    const kept = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    window.sessionStorage.setItem(LATER_KEY, JSON.stringify([...kept, key].slice(-50)));
  } catch {
    // Not remembered: hidden on this page only.
  }
}

/* ───────────────────────────── The hook ───────────────────────────── */

export interface PasskeyMigrationBannerState {
  /** Still reading: the other passkey prompts wait so nothing flashes and then stacks. */
  checking: boolean;
  /** True whenever this banner applies (even after “Later”), so older passkey nudges stay suppressed. */
  relevant: boolean;
  /** The line to show now (null: none). */
  mode: PasskeyBannerMode | null;
  /** The older own address, on one. */
  host: string | null;
  later(): void;
}

function accountOf(session: ApplianceSession): string | null {
  const s = session.state();
  return s.status === 'open' ? (s.info.account?.id ?? null) : null;
}

function protocolMinorOf(session: ApplianceSession): number | null {
  const s = session.state();
  return s.status === 'open' ? s.info.protocol.minor : null;
}

/** The legacy own address this page is on, or null inside app.whombat.com (or a box's page without one). */
export function legacyHostOf(managed: ManagedContext | null | undefined): string | null {
  const page = managed?.page;
  return page?.kind === 'box' && page.atAddress && page.host ? page.host : null;
}

export function usePasskeyMigrationBanner({
  session,
  managed,
  member,
  onSettings,
}: {
  session: ApplianceSession;
  managed: ManagedContext | null | undefined;
  member: boolean;
  onSettings: boolean;
}): PasskeyMigrationBannerState {
  const host = legacyHostOf(managed);
  const place: 'legacy' | 'unified' | null = !managed
    ? null
    : host
      ? 'legacy'
      : managed.page
        ? null
        : 'unified';
  const appliance = managed?.applianceId ?? '';
  const control = place === 'unified' ? managed?.control : undefined;
  const skip = place === null || onSettings || (place === 'unified' && member);
  // Tag the resolved mode with its `(session, place)` so leaving Settings or switching Whombats flips `checking`
  // synchronously on the first render (never flashing older passkey nudges or the previous Whombat's banner),
  // while `visibilitychange` refreshes on the same target stay flicker-free.
  const [checked, setChecked] = useState<{
    session: ApplianceSession;
    place: 'legacy' | 'unified';
    mode: PasskeyBannerMode | null;
  } | null>(null);
  const current =
    !skip && place && checked && checked.session === session && checked.place === place ? checked : null;
  const mode: PasskeyBannerMode | null | undefined = skip ? null : current ? current.mode : undefined;
  // Bumped by “Later”: the next render reads the session's list again.
  const [, setLaterTick] = useState(0);
  const [look, setLook] = useState(0);
  const lastCheckAtRef = useRef(0);

  // Read again when the page comes back into view (throttled), so a switch finished in another tab hides the line.
  // Once everything on app.whombat.com is already done (`mode === null`), stop polling on tab switches.
  useEffect(() => {
    if (skip || (place === 'unified' && mode === null)) return;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastCheckAtRef.current < VISIBILITY_RECHECK_MIN_MS) return;
      setLook((n) => n + 1);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [skip, place, mode]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `look` only reads again
  useEffect(() => {
    if (skip || !place) {
      setChecked(null);
      return;
    }
    let live = true;
    const timeout = setTimeout(() => {
      if (!live) return;
      live = false;
      setChecked((prev) =>
        prev && prev.session === session && prev.place === place ? prev : { session, place, mode: null },
      );
    }, BANNER_CHECK_TIMEOUT_MS);
    void (async () => {
      const ownerFacts = !member;
      const [list, backup, yourKey, controlPasskeys, kitEnvelopes] = await Promise.all([
        ownerFacts ? sessionOps.passkeysList(session).catch(() => null) : Promise.resolve(null),
        ownerFacts ? sessionOps.backupStatus(session).catch(() => null) : Promise.resolve(null),
        control?.yourKey
          ? control.yourKey().then(
              (k) => k ?? null,
              () => undefined,
            )
          : Promise.resolve(undefined),
        control?.passkeys ? control.passkeys().catch(() => null) : Promise.resolve(null),
        control?.kitEnvelopes ? control.kitEnvelopes().catch(() => null) : Promise.resolve(null),
      ]);
      clearTimeout(timeout);
      if (!live) return;
      lastCheckAtRef.current = Date.now();
      const me = accountOf(session);
      const mine = list ? list.passkeys.filter((p) => !me || p.accountId === me) : null;
      const nextMode = passkeyBannerMode({
        place,
        member,
        mine,
        backup,
        yourKey,
        controlPasskeys,
        kitEnvelopes,
        peerId: managed?.appliancePeerId ?? null,
        protocolMinor: protocolMinorOf(session),
      });
      setChecked({ session, place, mode: nextMode });
    })();
    return () => {
      live = false;
      clearTimeout(timeout);
    };
  }, [skip, place, member, session, control, managed?.appliancePeerId, look]);

  const shown = mode && !isLater(laterKey(appliance, mode)) ? mode : null;
  return {
    checking: mode === undefined,
    relevant: mode != null,
    mode: shown,
    host,
    later: () => {
      if (!mode) return;
      rememberLater(laterKey(appliance, mode));
      setLaterTick((n) => n + 1);
    },
  };
}

/* ───────────────────────────── The line ───────────────────────────── */

export interface PasskeyMigrationBannerViewProps {
  mode: PasskeyBannerMode;
  /** The older own address, for the two legacy lines. */
  host?: string | null;
  /** The button is working (making a link to app.whombat.com). */
  busy?: boolean;
  /** Where the button goes when it is a link (the guided switch at app.whombat.com from an older address). */
  href?: string;
  onAction?: () => void;
  onLater: () => void;
  locale?: string;
}

/** The line itself, with no reading of its own: what the hook decided, or a fixture's props. */
export function PasskeyMigrationBannerView({
  mode,
  host,
  busy = false,
  href,
  onAction,
  onLater,
  locale,
}: PasskeyMigrationBannerViewProps) {
  const titleId = useId();
  const W = unifiedWords(locale ?? currentLocale()).passkeyBanner;
  const where = host ?? 'whombat.app';
  const words: Record<PasskeyBannerMode, { title: string; body: string; action: string }> = {
    legacyMigrate: { title: W.legacyTitle(where), body: W.legacyBody, action: W.legacyAction },
    legacyMove: { title: W.moveTitle(where), body: W.moveBody, action: busy ? W.moveBusy : W.moveAction },
    switch: { title: W.switchTitle, body: W.switchBody, action: W.switchAction },
    finish: { title: W.finishTitle, body: W.finishBody, action: W.finishAction },
    setup: { title: W.setupTitle, body: W.setupBody, action: W.setupAction },
  };
  const w = words[mode];
  const actionInner = (
    <>
      <span>{w.action}</span>
      <Icon icon={ArrowRight} size={14} className={styles.actionArrow} />
    </>
  );
  return (
    <section
      className={styles.banner}
      aria-labelledby={titleId}
      data-testid="passkey-migration-banner"
      data-mode={mode}
    >
      <span className={styles.emblem} aria-hidden="true">
        <Icon icon={KeyRound} size={16} />
      </span>
      <p className={styles.text}>
        <strong id={titleId} className={styles.title}>
          {w.title}
        </strong>
        <span className={styles.body}>{w.body}</span>
      </p>
      <div className={styles.actions}>
        {href ? (
          <a className={styles.action} href={href} data-testid="passkey-migration-banner-action">
            {actionInner}
          </a>
        ) : (
          <button
            type="button"
            className={styles.action}
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={onAction}
            data-testid="passkey-migration-banner-action"
          >
            {actionInner}
          </button>
        )}
        <button
          type="button"
          className={styles.later}
          disabled={busy}
          onClick={onLater}
          data-testid="passkey-migration-banner-later"
        >
          {W.later}
        </button>
      </div>
    </section>
  );
}

/** Where “Open in app.whombat.com” lands: a one-time device link for this Whombat, else its page there. */
export async function openInAppTarget(
  session: ApplianceSession,
  host: string,
  appliancePeerId: string,
): Promise<string> {
  const fallback = `${ACCOUNT_SITE_URL}/?open=${encodeURIComponent(host)}#peer=${encodeURIComponent(appliancePeerId)}`;
  const link = await sessionOps.linkCreate(session).then(
    (l) => l.link,
    () => null,
  );
  if (!link) return fallback;
  const parsed = readLocalLink(link);
  if (parsed?.kind !== 'device' || parsed.appliance !== appliancePeerId) return fallback;
  try {
    const u = new URL(link);
    return `${ACCOUNT_SITE_URL}${u.pathname}${u.hash}`;
  } catch {
    return fallback;
  }
}

/** The line, wired: the button goes to the switch, or opens this Whombat in app.whombat.com. */
export function PasskeyMigrationBanner({
  state,
  session,
  managed,
}: {
  state: PasskeyMigrationBannerState;
  session: ApplianceSession;
  managed: ManagedContext;
}) {
  const [busy, setBusy] = useState(false);
  const { mode, host } = state;
  if (!mode) return null;
  if (mode === 'legacyMigrate')
    return (
      <PasskeyMigrationBannerView
        mode={mode}
        host={host}
        href={`${ACCOUNT_SITE_URL}/migrate`}
        onLater={state.later}
      />
    );
  if (mode === 'legacyMove')
    return (
      <PasskeyMigrationBannerView
        mode={mode}
        host={host}
        busy={busy}
        onAction={() => {
          if (!host) return;
          setBusy(true);
          void openInAppTarget(session, host, managed.appliancePeerId).then((to) => {
            window.location.assign(to);
            setBusy(false);
          });
        }}
        onLater={state.later}
      />
    );
  return (
    <PasskeyMigrationBannerView
      mode={mode}
      onAction={() => {
        if (managed.onMigrate) managed.onMigrate();
        else window.location.assign('/migrate');
      }}
      onLater={state.later}
    />
  );
}
