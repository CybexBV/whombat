/**
 * The page an invitation opens on the box (`/join#s=…&p=…`; docs/app/decisions/members-channels.md, Whombat
 * members-channels.md MC-02): it asks the box who the invitation is from and for which Whombat
 * (`enroll.invite.check`), then offers the name the owner typed, to keep or change, and Join
 * (`enroll.invite.accept`), which makes this browser a device of the new member. A used, withdrawn or expired
 * invitation says so in plain words, with the way back. Modelled on the device link's page (`DeviceLinkScreen`).
 */
import { membersErrorText } from '@whombat/client';
import { type ApplianceSession, sessionOps } from '@whombat/client/session';
import type { EnrollInviteCheckOutput } from '@whombat/protocol/session';
import { type FormEvent, useEffect, useState } from 'react';
import { AuthLayout } from '../app/auth/AuthLayout';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { COMMUNITY_TEXT } from '../i18n/clientWords';
import { COPY } from '../i18n/managed';
import { useWebI18n } from '../i18n/provider';
import { browserLabel } from './keys';
import styles from './managed.module.css';
import { ConnectionGate, ErrorLine, Field } from './screens';

/** A date as the page says it: “4 December”. */
function dayOf(iso: string, locale: string | undefined): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'long' });
  } catch {
    return iso.slice(0, 10);
  }
}

export function InviteJoinScreen({
  session,
  secret,
  onEnrolled,
  onBack,
}: {
  session: ApplianceSession;
  secret: string;
  onEnrolled: (accountId: string | null) => void;
  onBack: () => void;
}) {
  const { t, tag } = useWebI18n();
  const [invite, setInvite] = useState<EnrollInviteCheckOutput | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    sessionOps.inviteCheck(session, secret).then(
      (out) => {
        if (!live) return;
        setInvite(out);
        setName(out.name);
      },
      (err) => live && setRefused(membersErrorText(err, tag)),
    );
    return () => {
      live = false;
    };
  }, [session, secret, tag]);

  const back = (
    <Button variant="primary" size="lg" onClick={onBack}>
      {COPY.connection.back}
    </Button>
  );
  if (refused) return <ConnectionGate title={refused} text="" actions={back} />;
  if (!invite)
    return (
      <AuthLayout kicker={COMMUNITY_TEXT.welcome.kicker} title={t('mc.join.checking')} tip="">
        <span />
      </AuthLayout>
    );

  const trimmed = name.trim();
  const join = async (e: FormEvent) => {
    e.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const done = await sessionOps.inviteAccept(session, {
        secret,
        name: trimmed,
        endpoint: { label: browserLabel(), platform: 'web' },
      });
      onEnrolled(done.accountId);
    } catch (err) {
      setError(membersErrorText(err, tag));
      setBusy(false);
    }
  };
  return (
    <AuthLayout
      kicker={COMMUNITY_TEXT.welcome.kicker}
      title={t('mc.join.title', { whombat: invite.whombatName })}
      sub={t('mc.join.line', { owner: invite.ownerName })}
      tip={t('mc.join.until', { date: dayOf(invite.expiresAt, tag) })}
    >
      <form className={styles.form} onSubmit={(e) => void join(e)} data-invite-join="">
        <Field label={t('mc.join.name')} hint={t('mc.join.nameHint')}>
          {(id) => (
            <Input
              id={id}
              size="lg"
              value={name}
              maxLength={80}
              autoComplete="name"
              onChange={(e) => setName(e.target.value)}
              data-join-name=""
            />
          )}
        </Field>
        <ErrorLine text={error} />
        <div className={styles.actions}>
          <Button variant="primary" size="lg" type="submit" disabled={busy || !trimmed} data-join="">
            {busy ? t('mc.join.joining') : t('mc.join.join')}
          </Button>
          <Button variant="link" onClick={onBack}>
            {COPY.connection.back}
          </Button>
        </div>
      </form>
    </AuthLayout>
  );
}
