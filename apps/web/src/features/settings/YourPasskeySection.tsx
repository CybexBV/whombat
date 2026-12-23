/**
 * Your passkey in Sign-in and security → PASSKEYS (Whombat one-passkey.md): one row, “Your passkey · Opens every
 * Whombat you’re in”, with Remove (`passkey.remove`: from this Whombat only, it keeps opening the others); or “Set up your
 * passkey”, the person's own passkey first and a new one only when they picked none. Only the caller's own: a member
 * sees and manages only theirs. In the box passkeys' card for the Whombat's person (`BoxPasskeysSection`), and a section
 * of its own for a member (`YourPasskeySection`).
 */
import {
  accountPageWords,
  ago,
  type ControlApi,
  classifyBoxPasskeys,
  isPersonalPasskey,
  passkeyErrorText,
  passkeyMeta,
  type YourKeyHint,
} from '@whombat/client/managed';
import { useSessionProtocol } from '@whombat/client/react';
import { type ApplianceSession, type PasskeysList, sessionOps } from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import {
  HOSTED_APP_RP_ID,
  type ProtocolVersion,
  personalPasskeyRpIdFor,
  protocolAtLeast,
  UNIFIED_APP_MINOR,
} from '@whombat/protocol/session';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useAppServices } from '../../app/providers';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/SectionLabel';
import { useToast } from '../../components/Toast';
import { OWN_ADDRESS_TEXT, PASSKEY_COPY, PERSONAL_PASSKEY_TEXT } from '../../i18n/clientWords';
import { useWebI18n } from '../../i18n/provider';
import { personalPasskeyHere, usePersonalPasskeySetup } from '../../managed/personalPasskey';
import { removePasskeyHere } from '../../managed/removePasskey';
import { useWebLinkEverywhere } from '../../managed/webLinkEverywhere';
import { openAccountPage } from '../homeBoxApp/frameAccount';
import type { HomeBoxHub } from '../homeBoxApp/hub';
import type { UnifiedSwitch } from '../unified/unifiedSwitch';
import styles from './SettingsScreen.module.css';

/** The account this session acts as on the Whombat. */
function accountOf(session: ApplianceSession): string | null {
  const s = typeof session.state === 'function' ? session.state() : null;
  return s?.status === 'open' ? (s.info.account?.id ?? null) : null;
}

/**
 * The personal passkey RP ID usable at `host` with a Whombat speaking `protocol`: `app.whombat.com` on the hosted app
 * (a Whombat of minor 88 or later), `whombat.app` on a box's own address; null where none is.
 */
export function pagePasskeyRpId(
  host: string | null | undefined,
  protocol: ProtocolVersion | null,
): string | null {
  if (!personalPasskeyHere(host ?? null)) return null;
  const rpId = personalPasskeyRpIdFor(host ?? null);
  if (rpId === HOSTED_APP_RP_ID && !protocolAtLeast(protocol, UNIFIED_APP_MINOR)) return null;
  return rpId;
}

/** The personal passkey RP ID usable on this browser page (`app.whombat.com` on the hosted app for minor >= 88, `whombat.app` on a box's own address). */
export function usePersonalPasskeyPageRpId(): string | null {
  const { managed } = useAppServices();
  const protocol = useSessionProtocol();
  const host = managed?.page?.atAddress
    ? managed.page.host
    : !managed?.page && typeof window !== 'undefined'
      ? window.location.hostname
      : null;
  return pagePasskeyRpId(host, protocol);
}

/** Whether this page can set your passkey up: `app.whombat.com` or a Whombat's own address, in a browser with WebAuthn. */
export function usePersonalPasskeyPage(): boolean {
  return usePersonalPasskeyPageRpId() !== null;
}

/** The caller's own passkeys of this kind in `list`. */
export function myPersonalPasskeys(session: ApplianceSession, list: PasskeysList | null) {
  const personal = (list?.passkeys ?? []).filter(isPersonalPasskey);
  if (personal.length === 0) return personal;
  const me = accountOf(session);
  return personal.filter((p) => p.accountId === me);
}

/**
 * What your passkey's rows work with: one of the person's Whombats over a session, and what the page knows around it.
 * A Whombat's Settings take it from the app; the account page from the Whombat it opened for it.
 */
export interface PasskeyHere {
  session: ApplianceSession;
  /** The Whombat's PeerId. */
  appliance: string;
  name: string | null;
  /** This browser's key (its PeerId). */
  endpoint: string | null;
  control: ControlApi | null;
  /** Where the signed list goes without an account behind the page. */
  personalPasskeys: Pick<ControlApi, 'personalPasskeyPut'> | null;
  /** The person's other Whombats, linked with the same touch. */
  unified?: UnifiedSwitch;
  /** The person's homes, linked with the same touch. */
  hub: HomeBoxHub | null;
  pageRpId: string | null;
  /** Opens the passkey migration flow inside the hosted app when available. */
  onMigrate?: (() => void) | undefined;
  /**
   * The account page's own words, which name the Whombat a removal is from and what the passkey opens (homes too);
   * a Whombat's Settings say “this Whombat”.
   */
  words?: { opens: string; none: string; removeConfirm: string; removeLabel: string };
}

/** Your passkey's rows in a Whombat's Settings: the Whombat the app has open. */
export function YourPasskeyRows(props: {
  list: PasskeysList | null;
  /** The list changed: read it again. */
  onChanged: () => void;
  member?: boolean;
}) {
  const { session, managed, homeBoxes } = useAppServices();
  const pageRpId = usePersonalPasskeyPageRpId();
  const here: PasskeyHere = {
    session,
    appliance: managed?.appliancePeerId ?? '',
    name: managed?.applianceName ?? null,
    endpoint: managed?.devicePeerId ?? null,
    control: managed?.control ?? null,
    personalPasskeys: managed?.personalPasskeys ?? null,
    ...(managed?.unified && { unified: managed.unified }),
    ...(managed?.onMigrate && { onMigrate: managed.onMigrate }),
    hub: homeBoxes,
    pageRpId,
  };
  return <PasskeyRows here={here} {...props} />;
}

export function PasskeyRows({
  here,
  list,
  onChanged,
  member = false,
  accountTheirs = false,
}: {
  here: PasskeyHere;
  list: PasskeysList | null;
  /** The list changed: read it again. */
  onChanged: () => void;
  member?: boolean;
  /** The account signed in at control is this person's own (the account page), not maybe another's in this browser. */
  accountTheirs?: boolean;
}) {
  const { session, pageRpId } = here;
  const { locale } = useWebI18n();
  const toast = useToast();
  const P = PERSONAL_PASSKEY_TEXT.settings;
  const signInWords = unifiedWords(locale).signIn;
  const canCreateHere = pageRpId === HOSTED_APP_RP_ID;
  const [note, setNote] = useState<string | null>(null);
  const [yourKey, setYourKey] = useState<YourKeyHint | null | undefined>(undefined);
  // Inside a Whombat, a member's account signed in at control may be another person's in a shared browser: their rows
  // then leave control, the kept list and the other Whombats here alone.
  const shared = member && !accountTheirs;
  useEffect(() => {
    let live = true;
    if (!shared && canCreateHere && here.control?.yourKey) {
      void here.control.yourKey().then(
        (k) => live && setYourKey(k),
        () => live && setYourKey(null),
      );
    } else {
      setYourKey(null);
    }
    return () => {
      live = false;
    };
  }, [shared, canCreateHere, here.control]);
  const setup = {
    session,
    appliance: here.appliance,
    endpoint: here.endpoint,
    onDone: () => {
      setNote(PERSONAL_PASSKEY_TEXT.done.linked);
      onChanged();
    },
  };
  const ps = usePersonalPasskeySetup(
    shared
      ? { ...setup, member: true }
      : {
          ...setup,
          // Only the Whombat's own person arms its backups.
          armBackups: !member,
          hasExistingKey: yourKey === undefined ? null : yourKey !== null,
          credentialId: yourKey?.credentialId ?? null,
          control: here.control,
        },
  );
  const me = accountOf(session);
  const myAllPasskeys = (list?.passkeys ?? []).filter((p) => p.accountId === me);
  const classified = classifyBoxPasskeys(myAllPasskeys);
  const hasLegacyPasskeys = !member && canCreateHere && classified.allLegacy.length > 0;
  const mine = myPersonalPasskeys(session, list);
  const hasHere = pageRpId ? mine.some((p) => p.rpId === pageRpId) : mine.length > 0;
  const everywhere = useWebLinkEverywhere({
    ...(here.unified && { unified: here.unified }),
    session,
    appliance: here.appliance,
    name: here.name,
    endpoint: here.endpoint,
    owner: !member,
    // Inside a Whombat a member links their passkey one Whombat at a time: the other Whombats here may be another's.
    linkedHere: !shared && pageRpId === HOSTED_APP_RP_ID && hasHere,
    control: shared ? null : (here.control ?? here.personalPasskeys),
    hub: shared ? null : here.hub,
    // Where the account is theirs (the account page), their own kept list is theirs to replace even as a member there.
    replaceList: !member || accountTheirs,
  });
  const missingNames = [
    ...everywhere.missing.map((m) => m.name ?? signInWords.unnamedWhombat),
    ...everywhere.homes.map((h) => h.name),
  ];
  const remove = async (id: string) => {
    if (!window.confirm(here.words?.removeConfirm ?? P.removeConfirm)) return;
    try {
      const { appliance, endpoint } = here;
      const { removed } = await removePasskeyHere({ session, appliance, endpoint, id, onPrompt: setNote });
      setNote(null);
      if (!removed) return;
      if (!shared && yourKey?.credentialId === id && yourKey.appliancesCount <= 1) {
        void here.control?.clearYourKey?.().catch(() => {});
        setYourKey(null);
      }
      toast.show(P.removed);
    } catch (error) {
      setNote(passkeyErrorText(error) ?? OWN_ADDRESS_TEXT.settings.failed);
    }
    onChanged();
  };
  const make = ps.way === 'make';
  // The last one was removed without a touch: a new one has to wait (PK-15).
  const waits = list?.addFrom ? PASSKEY_COPY.waitUntil(list.addFrom) : null;
  const setupRow =
    canCreateHere && !hasHere ? (
      <div className={styles.row} data-row="personal-passkey" data-personal-passkey={ps.way}>
        <span className={styles.passkeySet} aria-hidden="true">
          <Icon name="key" size={18} />
        </span>
        <span className={styles.rowMain}>
          <span className={styles.rowTitle}>
            {mine.length > 0 && pageRpId === HOSTED_APP_RP_ID ? P.setUp : P.none}
          </span>
          <span className={styles.rowMeta}>
            {waits ?? (make ? PERSONAL_PASSKEY_TEXT.here.noneText : (here.words?.none ?? P.noneMeta))}
          </span>
          {!waits && (ps.prompt || ps.problem || note) ? (
            <span className={styles.rowMeta} role="status">
              {ps.problem ?? ps.prompt ?? note}
            </span>
          ) : null}
        </span>
        {waits ? null : (
          <>
            <Button variant="link" disabled={ps.busy} onClick={make ? ps.again : ps.makeNew}>
              {make ? PERSONAL_PASSKEY_TEXT.setup.again : PERSONAL_PASSKEY_TEXT.setup.makeInstead}
            </Button>
            <Button variant="secondary" size="sm" disabled={ps.busy || !list} onClick={() => void ps.run()}>
              {make ? PERSONAL_PASSKEY_TEXT.here.make : P.setUp}
            </Button>
          </>
        )}
      </div>
    ) : null;

  const migrateRow = hasLegacyPasskeys ? (
    <div className={styles.row} data-row="personal-passkey-migrate">
      <span className={styles.passkeySet} aria-hidden="true">
        <Icon name="key" size={18} />
      </span>
      <span className={styles.rowMain}>
        <span className={styles.rowTitle}>{signInWords.migrateBannerTitle}</span>
        <span className={styles.rowMeta}>{signInWords.migrateBannerBody}</span>
      </span>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          if (here.onMigrate) here.onMigrate();
          else window.location.assign('/migrate');
        }}
      >
        {signInWords.runMigration}
      </Button>
    </div>
  ) : null;

  if (mine.length === 0)
    return (
      <>
        {setupRow}
        {migrateRow}
      </>
    );
  return (
    <>
      {mine.map((p) => (
        <div key={p.id} className={styles.row} data-row="personal-passkey">
          <span className={styles.passkeySet} aria-hidden="true">
            <Icon name="key" size={18} />
          </span>
          <span className={styles.rowMain}>
            <span className={styles.rowTitle}>
              {pageRpId && p.rpId && p.rpId !== pageRpId ? signInWords.earlierPasskey : P.title}
            </span>
            <span
              className={styles.rowMeta}
            >{`${here.words?.opens ?? P.meta} · ${passkeyMeta(p, ago)}`}</span>
            {note ? (
              <span className={styles.rowMeta} role="status">
                {note}
              </span>
            ) : null}
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void remove(p.id)}
            aria-label={here.words?.removeLabel ?? `${PASSKEY_COPY.remove} ${P.title}`}
          >
            {PASSKEY_COPY.remove}
          </Button>
        </div>
      ))}
      {setupRow}
      {migrateRow}
      {missingNames.length > 0 ? (
        <div className={styles.row} data-row="personal-passkey-all">
          <span className={styles.passkeySet} aria-hidden="true">
            <Icon name="key" size={18} />
          </span>
          <span className={styles.rowMain}>
            <span className={styles.rowTitle}>{signInWords.linkAll}</span>
            <span className={styles.rowMeta}>{signInWords.linkAllMeta(missingNames)}</span>
            {(everywhere.prompt ?? everywhere.said) ? (
              <span className={styles.rowMeta} role="status">
                {everywhere.prompt ?? everywhere.said}
              </span>
            ) : null}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={everywhere.busy}
            onClick={() => void everywhere.run()}
          >
            {PERSONAL_PASSKEY_TEXT.here.use}
          </Button>
        </div>
      ) : everywhere.said ? (
        <div className={styles.row} data-row="personal-passkey-all">
          <span className={styles.passkeySet} aria-hidden="true">
            <Icon name="key" size={18} />
          </span>
          <span className={styles.rowMain}>
            <span className={styles.rowTitle}>{signInWords.linkAll}</span>
            <span className={styles.rowMeta} role="status">
              {everywhere.said}
            </span>
          </span>
        </div>
      ) : null}
    </>
  );
}

/**
 * A member's or owner's PASSKEYS section for personal passkeys. On app.whombat.com, where the account page is one step
 * away, your passkey is the person's and not this Whombat's: one row that opens it there. A box's own page and a
 * browser without an account keep it here, as nowhere else is theirs.
 */
export function YourPasskeySection({
  member = true,
  onChanged,
}: {
  member?: boolean;
  onChanged?: () => void;
} = {}) {
  const { session, managed } = useAppServices();
  const onPage = usePersonalPasskeyPage();
  // The account signed in at control may be another person's: a member keeps their passkey here.
  const atAccount = Boolean(!member && managed?.control && !managed.page);
  const [list, setList] = useState<PasskeysList | null>(null);
  const load = useCallback(() => {
    if (atAccount) return;
    sessionOps.passkeysList(session).then(setList, () => setList(null));
  }, [session, atAccount]);
  useEffect(load, [load]);
  if (atAccount) return <YourPasskeyOnAccount />;
  if (!onPage && myPersonalPasskeys(session, list).length === 0) return null;
  return (
    <section
      className={styles.section}
      aria-label={OWN_ADDRESS_TEXT.settings.passkeys}
      id="passkeys"
      data-personal-passkeys=""
    >
      <SectionLabel as="h2">{OWN_ADDRESS_TEXT.settings.passkeys}</SectionLabel>
      <div className={styles.card}>
        <YourPasskeyRows
          list={list}
          onChanged={() => {
            load();
            onChanged?.();
          }}
          member={member}
        />
      </div>
    </section>
  );
}

const NO_SNAPSHOTS: readonly unknown[] = [];
const NO_SUBSCRIBE = () => () => {};

/** “Your passkey · Opens all your boxes”, and Manage, which opens it on the account page. */
function YourPasskeyOnAccount() {
  const { managed, homeBoxes } = useAppServices();
  const { locale } = useWebI18n();
  const a = useMemo(() => accountPageWords(locale).passkey, [locale]);
  const unified = managed?.unified;
  const whombats = useSyncExternalStore(
    unified ? unified.subscribe : NO_SUBSCRIBE,
    () => (unified ? unified.snapshots() : NO_SNAPSHOTS),
    () => NO_SNAPSHOTS,
  ).length;
  const homes = useSyncExternalStore(
    homeBoxes ? homeBoxes.subscribe : NO_SUBSCRIBE,
    () => (homeBoxes ? homeBoxes.entries() : NO_SNAPSHOTS),
    () => NO_SNAPSHOTS,
  ).length;
  return (
    <section
      className={styles.section}
      aria-label={OWN_ADDRESS_TEXT.settings.passkeys}
      id="passkeys"
      data-personal-passkeys="account"
    >
      <SectionLabel as="h2">{OWN_ADDRESS_TEXT.settings.passkeys}</SectionLabel>
      <div className={styles.card}>
        <div className={styles.row} data-row="personal-passkey">
          <span className={styles.passkeySet} aria-hidden="true">
            <Icon name="key" size={18} />
          </span>
          <span className={styles.rowMain}>
            <span className={styles.rowTitle}>{a.section}</span>
            <span className={styles.rowMeta}>{a.opens({ whombats: Math.max(whombats, 1), homes })}</span>
          </span>
          <Button
            variant="secondary"
            size="sm"
            aria-label={a.manageLabel}
            data-your-passkey-manage=""
            onClick={() => openAccountPage('passkey')}
          >
            {a.manage}
          </Button>
        </div>
      </div>
    </section>
  );
}
