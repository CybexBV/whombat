/**
 * The move to one passkey at app.whombat.com, as one calm line at the top of the shell (the notice slot, above the
 * screen). Two places show it:
 *
 * - A Whombat's older own address (`home.whombat.app`): that address and its separate passkeys are going away. The
 *   person who still has older passkeys is sent to the guided switch at app.whombat.com; a member without a passkey
 *   for app.whombat.com is handed over there with a one-time device link of their own, to make one; everyone else
 *   (already switched) is offered this Whombat in app.whombat.com. It shows there whatever was chosen before, because
 *   the address itself is going away; “Later” hides it for this browser session only.
 * - app.whombat.com: for the Whombat's person while this Whombat or the account still has older passkeys, no passkey
 *   at all yet, or backups not yet checked with the one passkey. Gone by itself once everything is on one passkey.
 *   For a member whose passkeys here are all older ones, it makes (or links) their own passkey in place: only theirs,
 *   arming no backups. The guided switch is the person's: it moves the account, backup keys and backup checks.
 *
 * While it shows (or is still checking), the other passkey prompts in the slot wait, so two never stack.
 */
import {
  ACCOUNT_SITE_URL,
  bannerBackupState,
  type PasskeyBannerFacts,
  type PasskeyBannerMode,
  passkeyBannerMode,
  personalPasskeyWords,
  readLocalLink,
} from '@whombat/client/managed';
import { type ApplianceSession, sessionOps } from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import { ArrowRight, KeyRound } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { ManagedContext } from '../app/services';
import { Icon } from '../components/Icon';
import { currentLocale } from '../i18n/provider';
import styles from './PasskeyMigrationBanner.module.css';
import { usePersonalPasskeySetup } from './personalPasskey';

export { bannerBackupState, type PasskeyBannerFacts, type PasskeyBannerMode, passkeyBannerMode };

/* ───────────────────────────── “Later”, for this session ───────────────────────────── */

const LATER_KEY = 'whombat:passkey-banner-later';
const VISIBILITY_RECHECK_MIN_MS = 60_000;
const BANNER_CHECK_TIMEOUT_MS = 10_000;

/** The lines that are about one Whombat: its older address, and a member's own passkey on it. */
const PER_WHOMBAT: ReadonlySet<PasskeyBannerMode> = new Set([
  'legacyMigrate',
  'legacyMove',
  'memberMove',
  'memberSetup',
]);

function laterKey(appliance: string, mode: PasskeyBannerMode): string {
  // On app.whombat.com, the move to one passkey applies across the whole account; on a legacy subdomain, and for a
  // member's own passkey (made per Whombat), per box.
  const scope = PER_WHOMBAT.has(mode) ? appliance : 'account';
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
  /** Reads again now (after a member made their passkey here, say). */
  refresh(): void;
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
  // The account's facts at control are its person's; a member's line reads only their own passkeys here.
  const control = place === 'unified' && !member ? managed?.control : undefined;
  const skip = place === null || onSettings;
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
      const [list, backup, yourKey, controlPasskeys, kitEnvelopes] = await Promise.all([
        sessionOps.passkeysList(session).catch(() => null),
        // Backups are the person's: a member's line never reads them.
        member ? Promise.resolve(null) : sessionOps.backupStatus(session).catch(() => null),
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
    refresh: () => setLook((n) => n + 1),
  };
}

/* ───────────────────────────── The line ───────────────────────────── */

export interface PasskeyMigrationBannerViewProps {
  mode: PasskeyBannerMode;
  /** The older own address, for the two legacy lines. */
  host?: string | null;
  /** The button is working (making a link to app.whombat.com, or a member's passkey). */
  busy?: boolean;
  /** What the device asks for, or what went wrong, in place of the line's body (a member's passkey). */
  note?: string | null;
  /** A member's passkey here: linked from one they have, or made (the default). */
  way?: 'link' | 'make';
  /** A member's passkey here: switch to the other way (use the one they have, or make one). */
  onOther?: () => void;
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
  note,
  way = 'make',
  href,
  onAction,
  onOther,
  onLater,
  locale,
}: PasskeyMigrationBannerViewProps) {
  const titleId = useId();
  const W = unifiedWords(locale ?? currentLocale()).passkeyBanner;
  const setupWords = personalPasskeyWords(locale ?? currentLocale()).setup;
  const where = host ?? 'whombat.app';
  const words: Record<PasskeyBannerMode, { title: string; body: string; action: string }> = {
    legacyMigrate: { title: W.legacyTitle(where), body: W.legacyBody, action: W.legacyAction },
    legacyMove: { title: W.moveTitle(where), body: W.moveBody, action: busy ? W.moveBusy : W.moveAction },
    memberMove: {
      title: W.moveTitle(where),
      body: W.memberMoveBody,
      action: busy ? W.moveBusy : W.memberMoveAction,
    },
    switch: { title: W.switchTitle, body: W.switchBody, action: W.switchAction },
    finish: { title: W.finishTitle, body: W.finishBody, action: W.finishAction },
    setup: { title: W.setupTitle, body: W.setupBody, action: W.setupAction },
    memberSetup: {
      title: W.memberSetupTitle,
      body: W.memberSetupBody,
      action: way === 'link' ? W.memberUseAction : W.memberSetupAction,
    },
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
        <span className={styles.body}>{note ?? w.body}</span>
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
        {mode === 'memberSetup' && onOther ? (
          <button
            type="button"
            className={styles.other}
            disabled={busy}
            onClick={onOther}
            data-testid="passkey-migration-banner-other"
          >
            {way === 'link' ? setupWords.makeInstead : setupWords.again}
          </button>
        ) : null}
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

/**
 * A member's own passkey in app.whombat.com, made (or linked from one they have) in place: one touch, arming nothing
 * and taking nothing of the person's. “I already have a passkey” links one they made on another Whombat or device
 * instead of making a second. Made or linked, the line reads again and goes.
 */
function MemberPasskeyLine({
  state,
  session,
  managed,
}: {
  state: PasskeyMigrationBannerState;
  session: ApplianceSession;
  managed: ManagedContext;
}) {
  const ps = usePersonalPasskeySetup({
    session,
    appliance: managed.appliancePeerId,
    endpoint: managed.devicePeerId ?? null,
    member: true,
    onDone: state.refresh,
  });
  return (
    <PasskeyMigrationBannerView
      mode="memberSetup"
      busy={ps.busy}
      note={ps.problem ?? ps.prompt}
      way={ps.way}
      onAction={() => void ps.run()}
      onOther={ps.way === 'make' ? ps.again : ps.makeNew}
      onLater={state.later}
    />
  );
}

/** The line, wired: the button goes to the switch, opens this Whombat in app.whombat.com, or makes a member's passkey. */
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
  if (mode === 'memberSetup') return <MemberPasskeyLine state={state} session={session} managed={managed} />;
  if (mode === 'legacyMove' || mode === 'memberMove')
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
