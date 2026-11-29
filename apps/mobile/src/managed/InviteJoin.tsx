/**
 * Joining a shared Whombat by an invitation on the phone (Whombat members-channels.md; app members-channels.md):
 * read where a device link is read (a scanned QR code, a pasted link), over the same enrollment session pinned to the
 * box the link names. First it asks who invites the person to which Whombat (`enroll.invite.check`) and shows it with
 * until when the invitation works; the name field holds the name the owner gave them; Join (`enroll.invite.accept`)
 * lets this phone in as the member, and the member's app opens. A used, withdrawn or expired invitation says so.
 */

import { membersErrorText } from '@whombat/client';
import { type ApplianceSession, type EnrollInviteCheckOutput, sessionOps } from '@whombat/client/session';
import { formatDate } from '@whombat/core/text';
import { useEffect, useState } from 'react';
import { joinName } from '../data/invite';
import { useI18n, useMobileT } from '../i18n';
import { deviceTimeZone } from '../lib/time';
import { Button, Loading } from '../ui/primitives';
import { PHONE_PLATFORM, phoneLabel } from './env';
import { ErrorLine, Field, Frame, Note } from './ui';

export function InviteJoinScreen({
  session,
  secret,
  back,
  onBack,
  onJoined,
}: {
  session: ApplianceSession;
  secret: string;
  back: string;
  onBack: () => void;
  onJoined: (accountId: string) => void;
}) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const [check, setCheck] = useState<EnrollInviteCheckOutput | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    sessionOps.inviteCheck(session, secret).then(
      (out) => {
        if (!live) return;
        setCheck(out);
        setName(out.name);
      },
      (e) => live && setRefused(membersErrorText(e, rawLocale)),
    );
    return () => {
      live = false;
    };
  }, [session, secret, rawLocale]);
  const backTo = { label: back, onPress: onBack };
  if (refused)
    return (
      <Frame kicker={t('join.kicker')} title={refused} back={backTo}>
        <Button label={back} variant="secondary" size="lg" onPress={onBack} />
      </Frame>
    );
  if (!check)
    return (
      <Frame kicker={t('join.kicker')} title={t('join.checking')} back={backTo}>
        <Loading />
      </Frame>
    );
  const valid = joinName(name);
  const join = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const joined = await sessionOps.inviteAccept(session, {
        secret,
        name: valid,
        endpoint: { label: phoneLabel(rawLocale), platform: PHONE_PLATFORM },
      });
      onJoined(joined.accountId);
    } catch (e) {
      setError(membersErrorText(e, rawLocale));
      setBusy(false);
    }
  };
  return (
    <Frame
      kicker={t('join.kicker')}
      title={t('join.title', { owner: check.ownerName, whombat: check.whombatName })}
      sub={t('join.sub')}
      back={backTo}
    >
      <Field
        label={t('join.name')}
        hint={t('join.nameHint')}
        value={name}
        onChangeText={setName}
        maxLength={80}
        autoCapitalize="words"
        returnKeyType="join"
        onSubmitEditing={() => void join()}
      />
      <Note
        text={t('join.until', {
          date: formatDate(check.expiresAt, deviceTimeZone(), { now: new Date() }, rawLocale),
        })}
      />
      <ErrorLine text={error} />
      <Button
        label={busy ? t('join.joining') : t('join.join')}
        size="lg"
        busy={busy}
        disabled={!valid}
        onPress={() => void join()}
      />
    </Frame>
  );
}
