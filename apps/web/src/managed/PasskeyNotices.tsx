/**
 * The passkey notices of a managed Whombat, as full-width lines above the screen in the shell's notice slot (under
 * “You haven’t signed in to Claude…”, never over it; the shell's `.notice` language, the actions in its link style):
 *
 * - PK-09 (AP-795): “New device signed in with a passkey: Pixel 9 · Android app” with Review (Settings · Devices,
 *   where it has Remove) and OK, once per new device;
 * - One passkey setup, with Not now, once per device key and Whombat after this browser was let in another way.
 * - On a Whombat's own page, “Use your passkey here too” for the person or a member who has none of theirs linked here
 *   (one-passkey.md OPK-10): their passkey first, “Make my passkey” when they picked none; Not now, once per device key
 *   and Whombat.
 *
 * - The move to one passkey at app.whombat.com (`PasskeyMigrationBanner`): on a Whombat's older own address, in
 *   app.whombat.com for its person until everything is on one passkey, and for a member whose passkeys there are all
 *   older ones until they made their own. While it shows (or is still checking), the two passkey prompts above wait,
 *   so two passkey lines never stack.
 *
 * Hidden on Settings (Devices shows both there). Nothing outside a managed Whombat or on a runtime without passkeys.
 */
import { Link } from '@tanstack/react-router';
import { createSeenDevices, isPersonalPasskey, passkeyEnrolledDevices } from '@whombat/client/managed';
import { type ApplianceSession, sessionOps } from '@whombat/client/session';
import { useEffect, useState } from 'react';
import { useAppServices } from '../app/providers';
import type { ManagedContext } from '../app/services';
import styles from '../app/shell/ShellLayout.module.css';
import { cx } from '../components/cx';
import { StatusDot } from '../components/StatusDot';
import { PASSKEY_COPY, PERSONAL_PASSKEY_TEXT } from '../i18n/clientWords/managed';
import { useBackupPasskeyTap, useDeliverBackupKey } from './backupPasskey';
import { PasskeyMigrationBanner, usePasskeyMigrationBanner } from './PasskeyMigrationBanner';
import { PASSKEY_NUDGE, PASSKEYS } from './passkeyEnv';
import { canCreatePersonalPasskeyHere, usePersonalPasskeySetup } from './personalPasskey';

const SEEN_DEVICES = createSeenDevices(() => window.localStorage);

export function PasskeyNotices({ onSettings, member = false }: { onSettings: boolean; member?: boolean }) {
  const { session, managed } = useAppServices();
  const migration = usePasskeyMigrationBanner({ session, managed, member, onSettings });
  if (!managed) return null;
  // The move to one passkey speaks for passkeys while it applies (even after “Later”): older nudges stay suppressed.
  const quiet = migration.checking || migration.relevant;
  const hostedAppHost = managed.page?.atAddress
    ? managed.page.host
    : typeof window !== 'undefined'
      ? window.location.hostname
      : null;
  const personalHere = canCreatePersonalPasskeyHere(hostedAppHost);
  return (
    <>
      {/* Backups are the Whombat's person's: a member's touch arms none. */}
      {member ? null : <BackupKeyDelivery session={session} device={managed.applianceId} />}
      {onSettings ? null : (
        <>
          {/* A member's shell has none of the owner's: they can't review the Whombat's devices. */}
          {member ? null : (
            <>
              <PasskeyNewDevice session={session} device={managed.applianceId} />
              {!personalHere && !quiet ? <PasskeyNudge session={session} managed={managed} /> : null}
            </>
          )}
          <PasskeyMigrationBanner state={migration} session={session} managed={managed} />
          {personalHere && !quiet ? (
            <PersonalPasskeyNudge session={session} managed={managed} member={member} />
          ) : null}
        </>
      )}
    </>
  );
}

/** A passkey sign-in's backup key, handed to the Whombat now its app is open (backup-passkey.md). */
function BackupKeyDelivery({ session, device }: { session: ApplianceSession; device: string }) {
  useDeliverBackupKey(session, device);
  return null;
}

/** The account this session acts as on the Whombat. */
function accountOf(session: ApplianceSession): string | null {
  const s = session.state();
  return s.status === 'open' ? (s.info.account?.id ?? null) : null;
}

function PasskeyNewDevice({ session, device }: { session: ApplianceSession; device: string }) {
  const [fresh, setFresh] = useState<{ endpointId: string; label: string } | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([sessionOps.endpointsList(session), sessionOps.passkeysList(session)]).then(
      ([e, p]) => {
        if (!live) return;
        const found = passkeyEnrolledDevices(e.endpoints, p.passkeys);
        const next = e.endpoints.find(
          (d) => found.has(d.endpointId) && !SEEN_DEVICES.seen(device, d.endpointId),
        );
        setFresh(next ? { endpointId: next.endpointId, label: next.label } : null);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [session, device]);
  if (!fresh) return null;
  const seen = () => {
    SEEN_DEVICES.see(device, fresh.endpointId);
    setFresh(null);
  };
  return (
    <div className={styles.notice} role="status" data-testid="passkey-new-device">
      <StatusDot tone="warn" size={7} label={null} />
      <span className={styles.noticeText}>{PASSKEY_COPY.newDevice(fresh.label)}</span>
      <Link to="/settings" search={{ tab: 'security' }} className={styles.noticeLink} onClick={seen}>
        {PASSKEY_COPY.review}
      </Link>
      <button type="button" className={cx(styles.noticeButton, styles.noticeQuiet)} onClick={seen}>
        {PASSKEY_COPY.seen}
      </button>
    </div>
  );
}

function PasskeyNudge({ session, managed }: { session: ApplianceSession; managed: ManagedContext }) {
  const device = managed.applianceId;
  const endpoint = managed.devicePeerId ?? '';
  const due = !!endpoint && !!managed.control && PASSKEY_NUDGE.shows(device, endpoint);
  const [shown, setShown] = useState(false);
  const tap = useBackupPasskeyTap();
  const busy = tap?.busy ?? false;
  const said = tap?.note;
  useEffect(() => {
    if (!due) return;
    let live = true;
    void (async () => {
      if (!(await PASSKEYS.isAvailable())) return;
      const list = await sessionOps.passkeysList(session).catch(() => null);
      if (!live || !list) return;
      // Already has one for this Whombat (made on another device, synced here): nothing to offer.
      const me = accountOf(session);
      if (list.passkeys.some((p) => p.accountId === me)) return PASSKEY_NUDGE.done(device, endpoint);
      setShown(true);
    })();
    return () => {
      live = false;
    };
  }, [due, session, device, endpoint]);
  const phase = tap?.view?.phase;
  const checking = tap?.busy ?? false;
  useEffect(() => {
    if (phase !== 'ready' || checking) return;
    PASSKEY_NUDGE.done(device, endpoint);
    setShown(false);
  }, [phase, checking, device, endpoint]);
  if (!shown || !managed.control || !tap) return null;
  const add = async () => {
    const result = await tap();
    if (result.complete) {
      PASSKEY_NUDGE.done(device, endpoint);
      setShown(false);
    }
  };
  return (
    <div className={styles.notice} role="status" data-testid="passkey-nudge">
      <StatusDot tone="mut" size={7} label={null} />
      <span className={styles.noticeText}>{said ?? tap.view?.meta ?? PASSKEY_COPY.nudge}</span>
      <button
        type="button"
        className={cx(styles.noticeButton, styles.noticeLink)}
        disabled={busy || (!tap.view && !tap.loadError)}
        onClick={() => void add()}
      >
        {tap.label}
      </button>
      <button
        type="button"
        className={cx(styles.noticeButton, styles.noticeQuiet)}
        disabled={busy || (!tap.view && !tap.loadError)}
        onClick={() => {
          PASSKEY_NUDGE.done(device, endpoint);
          setShown(false);
        }}
      >
        {PASSKEY_COPY.nudgeLater}
      </button>
    </div>
  );
}

/** Where “Not now” on “Use your passkey here too” is remembered: per device key and Whombat. */
const PERSONAL_NUDGE_KEY = 'whombat:personal-passkey-nudge';

function personalNudgeDone(key: string): boolean {
  try {
    const v = JSON.parse(window.localStorage.getItem(PERSONAL_NUDGE_KEY) ?? '[]') as unknown;
    return Array.isArray(v) && v.includes(key);
  } catch {
    // Storage off: shown, and Not now hides it for this page.
    return false;
  }
}

function personalNudgeDismiss(key: string): void {
  try {
    const v = JSON.parse(window.localStorage.getItem(PERSONAL_NUDGE_KEY) ?? '[]') as unknown;
    const kept = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    window.localStorage.setItem(PERSONAL_NUDGE_KEY, JSON.stringify([...kept, key].slice(-100)));
  } catch {
    // Not remembered: offered again next time.
  }
}

/**
 * “Use your passkey here too” (one-passkey.md OPK-10): on a Whombat's own page, once the person or a member is in and
 * has none of theirs linked here. Their passkey first; “Make my passkey” when they picked none. A member's arms nothing
 * and reads or writes nothing of the person's.
 */
function PersonalPasskeyNudge({
  session,
  managed,
  member,
}: {
  session: ApplianceSession;
  managed: ManagedContext;
  member: boolean;
}) {
  const endpoint = managed.devicePeerId ?? null;
  const key = `${managed.applianceId}|${endpoint ?? ''}`;
  const [shown, setShown] = useState(false);
  const hide = () => {
    personalNudgeDismiss(key);
    setShown(false);
  };
  const here = { session, appliance: managed.appliancePeerId, endpoint, onDone: () => setShown(false) };
  // A member's is theirs alone: the account signed in at control in this browser may be the Whombat's person's.
  const ps = usePersonalPasskeySetup(
    member ? { ...here, member: true } : { ...here, armBackups: true, control: managed.control ?? null },
  );
  useEffect(() => {
    if (!endpoint || personalNudgeDone(key)) return;
    let live = true;
    void sessionOps.passkeysList(session).then(
      (list) => {
        const me = accountOf(session);
        if (live) setShown(!list.passkeys.some((p) => p.accountId === me && isPersonalPasskey(p)));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [session, endpoint, key]);
  if (!shown) return null;
  const T = PERSONAL_PASSKEY_TEXT.here;
  const make = ps.way === 'make';
  return (
    <div className={styles.notice} role="status" data-testid="personal-passkey-nudge">
      <StatusDot tone="mut" size={7} label={null} />
      <span className={styles.noticeText}>{ps.problem ?? ps.prompt ?? (make ? T.noneText : T.text)}</span>
      <button
        type="button"
        className={cx(styles.noticeButton, styles.noticeLink)}
        disabled={ps.busy}
        onClick={() => void ps.run()}
      >
        {make ? T.make : T.use}
      </button>
      <button
        type="button"
        className={cx(styles.noticeButton, styles.noticeQuiet)}
        disabled={ps.busy}
        onClick={make ? ps.again : ps.makeNew}
      >
        {make ? PERSONAL_PASSKEY_TEXT.setup.again : PERSONAL_PASSKEY_TEXT.setup.makeInstead}
      </button>
      <button
        type="button"
        className={cx(styles.noticeButton, styles.noticeQuiet)}
        disabled={ps.busy}
        onClick={hide}
      >
        {T.later}
      </button>
    </div>
  );
}
