/**
 * Your passkey in Sign-in and security → PASSKEYS (Whombat one-passkey.md): one row, “Your passkey · Opens every
 * Whombat you’re in”, with Remove (`passkey.remove`: from this Whombat only, it keeps opening the others); or “Set up your
 * passkey”, the person's own passkey first and a new one only when they picked none. Only the caller's own: a member
 * sees and manages only theirs. In the box passkeys' card for the Whombat's person (`BoxPasskeysSection`), and a section
 * of its own for a member (`YourPasskeySection`).
 */
import { ago, isPersonalPasskey, passkeyErrorText, passkeyMeta } from '@whombat/client/managed';
import { type ApplianceSession, type PasskeysList, sessionOps } from '@whombat/client/session';
import { useCallback, useEffect, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/SectionLabel';
import { useToast } from '../../components/Toast';
import { OWN_ADDRESS_TEXT, PASSKEY_COPY, PERSONAL_PASSKEY_TEXT } from '../../i18n/clientWords';
import { personalPasskeyHere, usePersonalPasskeySetup } from '../../managed/personalPasskey';
import styles from './SettingsScreen.module.css';

/** The account this session acts as on the Whombat. */
function accountOf(session: ApplianceSession): string | null {
  const s = session.state();
  return s.status === 'open' ? (s.info.account?.id ?? null) : null;
}

/** Whether this page can set your passkey up: a Whombat's own address, in a browser with WebAuthn. */
export function usePersonalPasskeyPage(): boolean {
  const { managed } = useAppServices();
  return personalPasskeyHere(managed?.page?.atAddress ? managed.page.host : null);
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
  const { session, managed } = useAppServices();
  const toast = useToast();
  const P = PERSONAL_PASSKEY_TEXT.settings;
  const here = usePersonalPasskeyPage();
  const [note, setNote] = useState<string | null>(null);
  const ps = usePersonalPasskeySetup({
    session,
    appliance: managed?.appliancePeerId ?? '',
    endpoint: managed?.devicePeerId ?? null,
    armBackups: !member,
    onDone: () => {
      setNote(PERSONAL_PASSKEY_TEXT.done.linked);
      onChanged();
    },
  });
  const mine = myPersonalPasskeys(session, list);
  const remove = async (id: string) => {
    if (!window.confirm(P.removeConfirm)) return;
    try {
      await sessionOps.passkeyRemove(session, id);
      toast.show(P.removed);
    } catch (error) {
      setNote(passkeyErrorText(error) ?? OWN_ADDRESS_TEXT.settings.failed);
    }
    onChanged();
  };
  if (mine.length > 0)
    return (
      <>
        {mine.map((p) => (
          <div key={p.id} className={styles.row} data-row="personal-passkey">
            <span className={styles.passkeySet} aria-hidden="true">
              <Icon name="key" size={18} />
            </span>
            <span className={styles.rowMain}>
              <span className={styles.rowTitle}>{P.title}</span>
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
      </>
    );
  if (!here) return null;
  const make = ps.way === 'make';
  return (
    <div className={styles.row} data-row="personal-passkey" data-personal-passkey={ps.way}>
      <span className={styles.passkeySet} aria-hidden="true">
        <Icon name="key" size={18} />
      </span>
      <span className={styles.rowMain}>
        <span className={styles.rowTitle}>{P.none}</span>
        <span className={styles.rowMeta}>{make ? PERSONAL_PASSKEY_TEXT.here.noneText : P.noneMeta}</span>
        {ps.prompt || ps.problem || note ? (
          <span className={styles.rowMeta} role="status">
            {ps.problem ?? ps.prompt ?? note}
          </span>
        ) : null}
      </span>
      {make ? (
        <Button variant="link" disabled={ps.busy} onClick={ps.again}>
          {PERSONAL_PASSKEY_TEXT.setup.again}
        </Button>
      ) : null}
      <Button variant="secondary" size="sm" disabled={ps.busy || !list} onClick={() => void ps.run()}>
        {make ? PERSONAL_PASSKEY_TEXT.here.make : P.setUp}
      </Button>
    </div>
  );
}

/** A member's PASSKEYS on a Whombat's own page: their own passkey only. */
export function YourPasskeySection() {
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
        <YourPasskeyRows list={list} onChanged={load} member />
      </div>
    </section>
  );
}
