/**
 * Settings → People on the phone, the owner's (Whombat members-channels.md; app members-channels.md): who
 * is on this Whombat and who is invited. Invite someone asks their name and what they may do with the assistant (Ask
 * first), then shows the link once — its QR code to scan, Share and Copy. An open invitation can be withdrawn; a member
 * opens a sheet with what they may do, their devices and when they were last seen, and Remove with a confirmation.
 */
import { accessChoices, membersErrorText, membersWords } from '@whombat/client';
import {
  useInviteMember,
  useMembers,
  useRemoveMember,
  useSetMemberAccess,
  useWithdrawInvite,
} from '@whombat/client/react';
import { DEFAULT_MEMBER_ACCESS, type Member, type MemberAccess, type MemberInvite } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { formatAgo, formatDate } from '@whombat/core/text';
import { useEffect, useState } from 'react';
import { Alert, Share, View } from 'react-native';
import { PersonAvatar } from '../avatars/Avatars';
import { useBurrowBase } from '../data/BurrowProvider';
import { joinName } from '../data/invite';
import { showToast } from '../data/toast';
import { useTheAgentHere } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { LinkPanel } from '../managed/CommunityLinks';
import { ErrorLine, Field, Note } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { copyToClipboard } from '../ui/clipboard';
import { PlaceCard, PlaceRow, PlaceSection } from '../ui/place';
import { Button, ErrorState, Loading } from '../ui/primitives';
import { RadioCards } from '../ui/radioCards';
import { Sheet } from '../ui/sheet';
import { SettingsPage } from './SettingsPages';

export function PeopleScreen() {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const { timeZone } = useBurrowBase();
  const words = membersWords(rawLocale);
  const assistant = useTheAgentHere()?.name ?? '';
  const choices = accessChoices(assistant, rawLocale);
  const list = useMembers();
  const withdraw = useWithdrawInvite();
  const [inviting, setInviting] = useState(false);
  const [managing, setManaging] = useState<Member | null>(null);
  const accessLabel = (a: MemberAccess) => choices.find((c) => c.access === a)?.label ?? a;
  const title = t('people.title');
  if (list.isError)
    return (
      <SettingsPage title={title}>
        <ErrorState text={t('people.failed')} onRetry={() => void list.refetch()} />
      </SettingsPage>
    );
  if (!list.data)
    return (
      <SettingsPage title={title}>
        <Loading />
      </SettingsPage>
    );
  const { members, invites, max } = list.data;
  const full = members.length + invites.length >= max;
  const now = new Date();
  const inviteLine = (i: MemberInvite) =>
    `${accessLabel(i.access)} · ${interpolate(words.invited, { date: formatDate(i.expiresAt, timeZone, { now }, rawLocale) })}`;
  const askWithdraw = (i: MemberInvite) =>
    Alert.alert(t('people.withdrawAsk', { name: i.name }), t('people.withdrawBody'), [
      { text: t('screens2.common.cancel'), style: 'cancel' },
      {
        text: t('people.withdraw'),
        style: 'destructive',
        onPress: () => withdraw.mutate(i.id, { onError: (e) => Alert.alert(membersErrorText(e, rawLocale)) }),
      },
    ]);
  return (
    <SettingsPage title={title} refreshing={list.isRefetching} onRefresh={() => void list.refetch()}>
      <Note text={t('people.note')} />
      <Button label={t('people.invite')} size="lg" disabled={full} onPress={() => setInviting(true)} />
      {full ? <Note text={interpolate(words.full, { max })} /> : null}
      {invites.length ? (
        <PlaceSection title={t('people.invites')}>
          <PlaceCard>
            {invites.map((i, n) => (
              <PlaceRow
                key={i.id}
                first={n === 0}
                title={i.name}
                line={inviteLine(i)}
                label={`${i.name}, ${inviteLine(i)}. ${t('people.withdraw')}`}
                onPress={() => askWithdraw(i)}
              />
            ))}
          </PlaceCard>
        </PlaceSection>
      ) : null}
      <PlaceSection title={t('people.members')}>
        {members.length ? (
          <PlaceCard>
            {members.map((m, n) => (
              <PlaceRow
                key={m.principalId}
                first={n === 0}
                mark={<PersonAvatar person={m} size={28} />}
                title={m.name}
                line={`${accessLabel(m.access)} · ${seenLine(m, now, timeZone, rawLocale, t)}`}
                label={t('people.manageFor', { name: m.name })}
                onPress={() => setManaging(m)}
              />
            ))}
          </PlaceCard>
        ) : (
          <Note text={t('people.none')} />
        )}
      </PlaceSection>
      <InviteSheet visible={inviting} onClose={() => setInviting(false)} />
      <MemberSheet
        member={managing ? (members.find((m) => m.principalId === managing.principalId) ?? managing) : null}
        onClose={() => setManaging(null)}
      />
    </SettingsPage>
  );
}

type T = ReturnType<typeof useMobileT>['t'];

/** When a member was last seen (“Last seen 2 hours ago”), or that they weren't yet. */
function seenLine(m: Member, now: Date, timeZone: string, locale: string | null | undefined, t: T): string {
  return m.lastSeenAt
    ? t('people.lastSeen', { when: formatAgo(m.lastSeenAt, now, timeZone, locale) })
    : t('people.notSeen');
}

/** Invite someone: their name and what they may do; then the link, once. */
function InviteSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const assistant = useTheAgentHere()?.name ?? '';
  const invite = useInviteMember();
  const [name, setName] = useState('');
  const [access, setAccess] = useState<MemberAccess>(DEFAULT_MEMBER_ACCESS);
  const [made, setMade] = useState<{ name: string; link: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!visible) return;
    setName('');
    setAccess(DEFAULT_MEMBER_ACCESS);
    setMade(null);
    setError(null);
  }, [visible]);
  const valid = joinName(name);
  const make = () => {
    if (!valid || invite.isPending) return;
    setError(null);
    invite.mutate(
      { name: valid, access },
      {
        onSuccess: (out) => setMade({ name: out.invite.name, link: out.link }),
        onError: (e) => setError(membersErrorText(e, rawLocale)),
      },
    );
  };
  const title = made ? t('people.linkTitle', { name: made.name }) : t('people.invite');
  return (
    <Sheet visible={visible} onClose={onClose} label={title} title={title}>
      {made ? (
        <LinkPanel link={made.link} label={t('people.qrLabel')} note={t('people.linkNote')}>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Button
                label={t('people.share')}
                size="lg"
                onPress={() => void Share.share({ message: made.link, url: made.link })}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                label={t('people.copy')}
                variant="secondary"
                size="lg"
                onPress={() => void copyToClipboard(made.link, t('people.copied'), rawLocale)}
              />
            </View>
          </View>
          <Button label={t('people.done')} variant="quiet" onPress={onClose} />
        </LinkPanel>
      ) : (
        <View style={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
          <Field
            label={t('people.name')}
            value={name}
            onChangeText={setName}
            maxLength={80}
            autoFocus
            autoCapitalize="words"
            returnKeyType="done"
          />
          <RadioCards
            label={t('people.access', { assistant })}
            options={accessChoices(assistant, rawLocale).map((c) => ({
              value: c.access,
              title: c.label,
              line: c.hint,
            }))}
            value={access}
            onChange={setAccess}
          />
          <ErrorLine text={error} />
          <Button
            label={invite.isPending ? t('people.making') : t('people.makeLink')}
            size="lg"
            disabled={!valid}
            busy={invite.isPending}
            onPress={make}
          />
        </View>
      )}
    </Sheet>
  );
}

/** A member: what they may do, their devices and when last seen, and Remove with a confirmation. */
function MemberSheet({ member, onClose }: { member: Member | null; onClose: () => void }) {
  const { t } = useMobileT();
  const title = member ? t('people.manageFor', { name: member.name }) : t('people.manage');
  return (
    <Sheet visible={member !== null} onClose={onClose} label={title} title={member?.name ?? title}>
      {member ? <MemberForm member={member} onClose={onClose} /> : null}
    </Sheet>
  );
}

function MemberForm({ member, onClose }: { member: Member; onClose: () => void }) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const { timeZone } = useBurrowBase();
  const words = membersWords(rawLocale);
  const assistant = useTheAgentHere()?.name ?? '';
  const setAccess = useSetMemberAccess();
  const remove = useRemoveMember();
  const [error, setError] = useState<string | null>(null);
  const devices = words.devices(member.devices);
  const change = (access: MemberAccess) => {
    if (access === member.access) return;
    setError(null);
    setAccess.mutate(
      { principalId: member.principalId, access },
      { onError: (e) => setError(membersErrorText(e, rawLocale)) },
    );
  };
  const askRemove = () =>
    Alert.alert(t('people.removeAsk', { name: member.name }), t('people.removeBody'), [
      { text: t('screens2.common.cancel'), style: 'cancel' },
      {
        text: t('people.remove', { name: member.name }),
        style: 'destructive',
        onPress: () =>
          remove.mutate(member.principalId, {
            onSuccess: () => {
              showToast(t('people.removed', { name: member.name }));
              onClose();
            },
            onError: (e) => setError(membersErrorText(e, rawLocale)),
          }),
      },
    ]);
  const shown = setAccess.isPending && setAccess.variables ? setAccess.variables.access : member.access;
  return (
    <View style={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
      <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
        {`${devices} · ${seenLine(member, new Date(), timeZone, rawLocale, t)}`}
      </Text>
      <RadioCards
        label={t('people.accessFor', { name: member.name })}
        options={accessChoices(assistant, rawLocale).map((c) => ({
          value: c.access,
          title: c.label,
          line: c.hint,
        }))}
        value={shown}
        disabled={setAccess.isPending || remove.isPending}
        onChange={change}
      />
      <ErrorLine text={error} />
      <Button
        label={t('people.remove', { name: member.name })}
        variant="secondary"
        size="lg"
        busy={remove.isPending}
        onPress={askRemove}
      />
    </View>
  );
}
