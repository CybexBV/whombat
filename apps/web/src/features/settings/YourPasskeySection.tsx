/**
 * Your passkey in Sign-in and security → PASSKEYS (Whombat one-passkey.md): one row, “Your passkey · Opens every
 * Whombat you’re in”, with Remove (`passkey.remove`: from this Whombat only, it keeps opening the others); or “Set up your
 * passkey”, the person's own passkey first and a new one only when they picked none. Only the caller's own: a member
 * sees and manages only theirs. In the box passkeys' card for the Whombat's person (`BoxPasskeysSection`), and a section
 * of its own for a member (`YourPasskeySection`).
 */
import {
  ago,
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
  personalPasskeyRpIdFor,
  protocolAtLeast,
  UNIFIED_APP_MINOR,
} from '@whombat/protocol/session';
import { useCallback, useEffect, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/SectionLabel';
import { useToast } from '../../components/Toast';
import { OWN_ADDRESS_TEXT, PASSKEY_COPY, PERSONAL_PASSKEY_TEXT } from '../../i18n/clientWords';
import { useWebI18n } from '../../i18n/provider';
import { personalPasskeyHere, usePersonalPasskeySetup } from '../../managed/personalPasskey';
import { useWebLinkEverywhere } from '../../managed/webLinkEverywhere';
import styles from './SettingsScreen.module.css';

/** The account this session acts as on the Whombat. */
function accountOf(session: ApplianceSession): string | null {
  const s = typeof session.state === 'function' ? session.state() : null;
  return s?.status === 'open' ? (s.info.account?.id ?? null) : null;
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
  if (!personalPasskeyHere(host)) return null;
  const rpId = personalPasskeyRpIdFor(host);
  if (rpId === HOSTED_APP_RP_ID && !protocolAtLeast(protocol, UNIFIED_APP_MINOR)) return null;
  return rpId;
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

export function YourPasskeyRows({
  list,
  onChanged,
  member = false,
}: {
  list: PasskeysList | null;
  /** The list changed: read it again. */
  onChanged: () => void;
  member?: boolean;
}) {
  const { session, managed, homeBoxes } = useAppServices();
  const { locale } = useWebI18n();
  const toast = useToast();
  const P = PERSONAL_PASSKEY_TEXT.settings;
  const signInWords = unifiedWords(locale).signIn;
  const pageRpId = usePersonalPasskeyPageRpId();
  const canCreateHere = pageRpId === HOSTED_APP_RP_ID;
  const [note, setNote] = useState<string | null>(null);
  const [yourKey, setYourKey] = useState<YourKeyHint | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    if (canCreateHere && managed?.control?.yourKey) {
      void managed.control.yourKey().then(
        (k) => live && setYourKey(k),
        () => live && setYourKey(null),
      );
    } else {
      setYourKey(null);
    }
    return () => {
      live = false;
    };
  }, [canCreateHere, managed?.control]);
  const ps = usePersonalPasskeySetup({
    session,
    appliance: managed?.appliancePeerId ?? '',
    endpoint: managed?.devicePeerId ?? null,
    armBackups: !member,
    hasExistingKey: yourKey === undefined ? null : yourKey !== null,
    credentialId: yourKey?.credentialId ?? null,
    control: managed?.control ?? null,
    onDone: () => {
      setNote(PERSONAL_PASSKEY_TEXT.done.linked);
      onChanged();
    },
  });
  const me = accountOf(session);
  const myAllPasskeys = (list?.passkeys ?? []).filter((p) => p.accountId === me);
  const classified = classifyBoxPasskeys(myAllPasskeys);
  const hasLegacyPasskeys = !member && canCreateHere && classified.allLegacy.length > 0;
  const mine = myPersonalPasskeys(session, list);
  const hasHere = pageRpId ? mine.some((p) => p.rpId === pageRpId) : mine.length > 0;
  const everywhere = useWebLinkEverywhere({
    ...(managed?.unified && { unified: managed.unified }),
    session,
    appliance: managed?.appliancePeerId ?? '',
    name: managed?.applianceName ?? null,
    endpoint: managed?.devicePeerId ?? null,
    owner: !member,
    linkedHere: pageRpId === HOSTED_APP_RP_ID && hasHere,
    control: managed?.control ?? managed?.personalPasskeys ?? null,
    hub: homeBoxes,
  });
  const missingNames = [
    ...everywhere.missing.map((m) => m.name ?? signInWords.unnamedWhombat),
    ...everywhere.homes.map((h) => h.name),
  ];
  const remove = async (id: string) => {
    if (!window.confirm(P.removeConfirm)) return;
    try {
      await sessionOps.passkeyRemove(session, id);
      if (yourKey?.credentialId === id && yourKey.appliancesCount <= 1) {
        void managed?.control?.clearYourKey?.().catch(() => {});
        setYourKey(null);
      }
      toast.show(P.removed);
    } catch (error) {
      setNote(passkeyErrorText(error) ?? OWN_ADDRESS_TEXT.settings.failed);
    }
    onChanged();
  };
  const make = ps.way === 'make';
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
          <span className={styles.rowMeta}>{make ? PERSONAL_PASSKEY_TEXT.here.noneText : P.noneMeta}</span>
          {ps.prompt || ps.problem || note ? (
            <span className={styles.rowMeta} role="status">
              {ps.problem ?? ps.prompt ?? note}
            </span>
          ) : null}
        </span>
        <Button variant="link" disabled={ps.busy} onClick={make ? ps.again : ps.makeNew}>
          {make ? PERSONAL_PASSKEY_TEXT.setup.again : PERSONAL_PASSKEY_TEXT.setup.makeInstead}
        </Button>
        <Button variant="secondary" size="sm" disabled={ps.busy || !list} onClick={() => void ps.run()}>
          {make ? PERSONAL_PASSKEY_TEXT.here.make : P.setUp}
        </Button>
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
          if (managed?.onMigrate) managed.onMigrate();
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
            <span className={styles.rowMeta}>{`${P.meta} · ${passkeyMeta(p, ago)}`}</span>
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
            aria-label={`${PASSKEY_COPY.remove} ${P.title}`}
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

/** A member's or owner's PASSKEYS section for personal passkeys. */
export function YourPasskeySection({
  member = true,
  onChanged,
}: {
  member?: boolean;
  onChanged?: () => void;
} = {}) {
  const { session } = useAppServices();
  const [list, setList] = useState<PasskeysList | null>(null);
  const load = useCallback(() => {
    sessionOps.passkeysList(session).then(setList, () => setList(null));
  }, [session]);
  useEffect(load, [load]);
  if (!usePersonalPasskeyPage() && myPersonalPasskeys(session, list).length === 0) return null;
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
