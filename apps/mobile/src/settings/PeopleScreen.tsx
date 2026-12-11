/**
 * Settings → People on the phone, the owner's and admins' (Whombat members-channels.md; app members-channels.md): who
 * is on this Whombat and who is invited. Invite someone asks their name, their role (Member or Admin, the owner only),
 * what they may do with the assistant (Ask first; an admin offers Talk only and Ask) and the channels they will see,
 * then shows the link once — its QR code to scan, Share and Copy. An open invitation can be withdrawn; a member opens a
 * sheet with their devices and when they were last seen, and for the owner their role, channels, what they may do and
 * Remove with a confirmation; for an admin only their channels. Role and channels show only for a box that knows them.
 * Below the channels, the archived ones: the owner and admins bring one back, the owner deletes one for good.
 */
import { accessChoices, channelLabel, membersErrorText, membersWords, sortChannels } from '@whombat/client';
import {
  useChannelDelete,
  useChannelPeople,
  useChannels,
  useDeleteChannel,
  useInviteMember,
  useMembers,
  useRemoveMember,
  useSetMemberAccess,
  useSetMemberChannels,
  useSetMemberRole,
  useUpdateChannel,
  useWithdrawInvite,
} from '@whombat/client/react';
import {
  type Channel,
  DEFAULT_MEMBER_ACCESS,
  type Member,
  type MemberAccess,
  type MemberInvite,
  type MemberRole,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { formatAgo, formatDate } from '@whombat/core/text';
import { useEffect, useState } from 'react';
import { Alert, Share, View } from 'react-native';
import { PersonAvatar } from '../avatars/Avatars';
import { useBurrowBase } from '../data/BurrowProvider';
import {
  archivedChannelChoices,
  channelCheckRows,
  channelPeopleCount,
  inviteAccessOptions,
  inviteInput,
  withMemberPicked,
} from '../data/channelAccess';
import { joinName } from '../data/invite';
import { useChannelAccess, useManagesChannels, useRole } from '../data/role';
import { showToast } from '../data/toast';
import { useTheAgentHere } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { LinkPanel } from '../managed/CommunityLinks';
import { ErrorLine, Field, Note } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import { ChannelSettingsSheet, NewChannelSheet } from '../screens/ChannelSheets';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { AccessGroup, AccessRow, HashMark } from '../ui/accessRows';
import { copyToClipboard } from '../ui/clipboard';
import { Plus } from '../ui/icons';
import { PlaceCard, PlaceRow, PlaceSection } from '../ui/place';
import { Button, ErrorState, Loading, SectionLabel } from '../ui/primitives';
import { RadioCards } from '../ui/radioCards';
import { Sheet, useAfterSheet } from '../ui/sheet';
import { SettingsPage } from './SettingsPages';

export function PeopleScreen() {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const { timeZone, slug } = useBurrowBase();
  const words = membersWords(rawLocale);
  const assistant = useTheAgentHere()?.name ?? '';
  const choices = accessChoices(assistant, rawLocale);
  const role = useRole();
  // An admin manages members' channels and invites; the owner everything.
  const viewerAdmin = role.role === 'member' && role.admin;
  const channelAccess = useChannelAccess();
  const channels = useChannels(channelAccess ? slug : null).data?.channels ?? [];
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
  // An admin says so first: they see every channel.
  const roleWord = (r: MemberRole) => (r === 'admin' ? `${words.roles.admin.label} · ` : '');
  const inviteLine = (i: MemberInvite) =>
    `${roleWord(i.role)}${accessLabel(i.access)} · ${interpolate(words.invited, { date: formatDate(i.expiresAt, timeZone, { now }, rawLocale) })}`;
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
      <Note text={viewerAdmin ? t('people.noteAdmin') : t('people.note')} />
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
                line={`${roleWord(m.role)}${accessLabel(m.access)} · ${seenLine(m, now, timeZone, rawLocale, t)}`}
                label={t('people.manageFor', { name: m.name })}
                onPress={() => setManaging(m)}
              />
            ))}
          </PlaceCard>
        ) : (
          <Note text={t('people.none')} />
        )}
      </PlaceSection>
      <ChannelsSection />
      <InviteSheet
        visible={inviting}
        onClose={() => setInviting(false)}
        viewerAdmin={viewerAdmin}
        channelAccess={channelAccess}
        channels={channels}
      />
      <MemberSheet
        member={managing ? (members.find((m) => m.principalId === managing.principalId) ?? managing) : null}
        onClose={() => setManaging(null)}
        viewerAdmin={viewerAdmin}
        channelAccess={channelAccess}
        channels={channels}
      />
    </SettingsPage>
  );
}

type T = ReturnType<typeof useMobileT>['t'];

/**
 * The channels, for the owner and admins: each opens its settings, and New channel makes one and opens it in Chat.
 * Making a channel lives here rather than beside Chat's title, next to who may see what.
 */
function ChannelsSection() {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const { slug } = useBurrowBase();
  const navigation = useAppNavigation();
  const manages = useManagesChannels();
  const read = useChannels(manages ? slug : null);
  const all = read.data?.channels ?? null;
  const people = useChannelPeople(all ? slug : null).data?.people;
  const [making, setMaking] = useState(false);
  const afterMaking = useAfterSheet();
  const [settingUpId, setSettingUp] = useState<string | null>(null);
  if (!manages || !all) return null;
  const channels = sortChannels(all.filter((c) => !c.archived));
  const settingUp = all.find((c) => c.id === settingUpId) ?? null;
  const peopleLine = (c: Channel) => {
    const count = channelPeopleCount(c, people);
    return count > 0 ? t('channel.people', { count }) : null;
  };
  return (
    <>
      <PlaceSection title={membersWords(rawLocale).channels}>
        <PlaceCard>
          {channels.map((c, n) => (
            <PlaceRow
              key={c.id}
              first={n === 0}
              mark={<HashMark />}
              title={c.name}
              line={peopleLine(c)}
              label={`${channelLabel(c.name, rawLocale)}. ${t('channel.settings')}`}
              onPress={() => setSettingUp(c.id)}
            />
          ))}
          <PlaceRow
            first={channels.length === 0}
            icon={Plus}
            title={t('rooms.newChannel')}
            onPress={() => setMaking(true)}
          />
        </PlaceCard>
        <NewChannelSheet
          visible={making}
          first={channels.length === 0}
          onClose={() => setMaking(false)}
          onDismissed={afterMaking.onDismissed}
          onMade={(made) => {
            setMaking(false);
            // The new channel opens once the sheet is down: iOS shows no new screen under a sheet it still shows.
            afterMaking.later(() =>
              navigation.navigate('Tabs', { screen: 'ChatRoom', params: { room: made.id } }),
            );
          }}
        />
        <ChannelSettingsSheet
          channel={settingUp}
          onClose={() => setSettingUp(null)}
          onArchived={() => setSettingUp(null)}
        />
      </PlaceSection>
      <ArchivedChannels />
    </>
  );
}

/**
 * The archived channels, for the owner and admins, only when there are some: tapping one offers Bring back, and for the
 * owner on a box that deletes channels Delete…, which asks again before the channel goes for everyone.
 */
function ArchivedChannels() {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const { slug } = useBurrowBase();
  const role = useRole();
  const manages = useManagesChannels();
  const canDelete = useChannelDelete();
  const read = useChannels(manages ? slug : null, { archived: true });
  const update = useUpdateChannel(slug);
  const remove = useDeleteChannel(slug);
  const archived = sortChannels((read.data?.channels ?? []).filter((c) => c.archived));
  if (!manages || archived.length === 0) return null;
  const choices = archivedChannelChoices({ owner: role.role === 'owner', manages, canDelete });
  // A refusal, thrown or answered (not archived, still busy, the owner's), in the client's words.
  const refused = (e: unknown) => Alert.alert(membersErrorText(e, rawLocale));
  const answered = (result: { status: string }) => {
    if (result.status !== 'ok') refused('error' in result ? result.error : result);
  };
  const bringBack = (c: Channel) =>
    update.mutate({ conversationId: c.id, archived: false }, { onSuccess: answered, onError: refused });
  const askDelete = (c: Channel) =>
    Alert.alert(t('channel.deleteAsk', { name: c.name }), t('channel.deleteBody'), [
      { text: t('screens2.common.cancel'), style: 'cancel' },
      {
        text: t('channel.delete'),
        style: 'destructive',
        onPress: () => remove.mutate({ conversationId: c.id }, { onSuccess: answered, onError: refused }),
      },
    ]);
  const offer = (c: Channel) =>
    Alert.alert(channelLabel(c.name, rawLocale), undefined, [
      { text: t('channel.bringBack'), onPress: () => bringBack(c) },
      ...(choices.includes('delete')
        ? [{ text: t('channel.deleteMenu'), style: 'destructive' as const, onPress: () => askDelete(c) }]
        : []),
      { text: t('screens2.common.cancel'), style: 'cancel' as const },
    ]);
  return (
    <PlaceSection title={t('channel.archivedGroup')}>
      <PlaceCard>
        {archived.map((c, n) => (
          <PlaceRow
            key={c.id}
            first={n === 0}
            mark={<HashMark />}
            title={c.name}
            label={`${channelLabel(c.name, rawLocale)}. ${t('channel.archivedGroup')}`}
            onPress={() => {
              if (!update.isPending && !remove.isPending) offer(c);
            }}
          />
        ))}
      </PlaceCard>
    </PlaceSection>
  );
}

/** When a member was last seen (“Last seen 2 hours ago”), or that they weren't yet. */
function seenLine(m: Member, now: Date, timeZone: string, locale: string | null | undefined, t: T): string {
  return m.lastSeenAt
    ? t('people.lastSeen', { when: formatAgo(m.lastSeenAt, now, timeZone, locale) })
    : t('people.notSeen');
}

/** What the viewer may do in People, and the channels to pick from. */
interface Managing {
  /** The viewer is an admin: invites members at Talk only or Ask, and sets members' channels; nothing else. */
  viewerAdmin: boolean;
  /** The box knows roles and picked channels. */
  channelAccess: boolean;
  channels: readonly Channel[];
}

/** Invite someone: their name, role, what they may do and their channels; then the link, once. */
function InviteSheet({
  visible,
  onClose,
  viewerAdmin,
  channelAccess,
  channels,
}: { visible: boolean; onClose: () => void } & Managing) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const words = membersWords(rawLocale);
  const assistant = useTheAgentHere()?.name ?? '';
  const invite = useInviteMember();
  const [name, setName] = useState('');
  const [access, setAccess] = useState<MemberAccess>(DEFAULT_MEMBER_ACCESS);
  const [role, setRole] = useState<MemberRole>('member');
  const [picked, setPicked] = useState<string[]>([]);
  const [made, setMade] = useState<{ name: string; link: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!visible) return;
    setName('');
    setAccess(DEFAULT_MEMBER_ACCESS);
    setRole('member');
    setPicked([]);
    setMade(null);
    setError(null);
  }, [visible]);
  const valid = joinName(name);
  const make = () => {
    if (!valid || invite.isPending) return;
    setError(null);
    invite.mutate(inviteInput({ name: valid, access, role, channelIds: picked, channelAccess }), {
      onSuccess: (out) => setMade({ name: out.invite.name, link: out.link }),
      onError: (e) => setError(membersErrorText(e, rawLocale)),
    });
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
          {channelAccess && !viewerAdmin ? (
            <RoleChoice label={t('people.role')} value={role} onChange={setRole} />
          ) : null}
          <RadioCards
            label={t('people.access', { assistant })}
            options={inviteAccessOptions(accessChoices(assistant, rawLocale), viewerAdmin).map((c) => ({
              value: c.access,
              title: c.label,
              line: c.hint,
            }))}
            value={access}
            onChange={setAccess}
          />
          {channelAccess && channels.length ? (
            <ChannelChecklist
              label={words.channels}
              note={role === 'admin' ? t('people.channelsAdminNote') : t('people.channelsNote')}
              channels={channels}
              role={role}
              picked={picked}
              onPick={(id, on) => setPicked((ids) => withMemberPicked(ids, id, on))}
              switchLabel={(channel) => channelLabel(channel, rawLocale)}
            />
          ) : null}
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

/**
 * A member: their devices and when last seen; for the owner their role, channels, what they may do and Remove with a
 * confirmation; for an admin only a member's channels.
 */
function MemberSheet({
  member,
  onClose,
  ...managing
}: { member: Member | null; onClose: () => void } & Managing) {
  const { t } = useMobileT();
  const title = member ? t('people.manageFor', { name: member.name }) : t('people.manage');
  return (
    <Sheet visible={member !== null} onClose={onClose} label={title} title={member?.name ?? title}>
      {member ? <MemberForm member={member} onClose={onClose} {...managing} /> : null}
    </Sheet>
  );
}

function MemberForm({
  member,
  onClose,
  viewerAdmin,
  channelAccess,
  channels,
}: { member: Member; onClose: () => void } & Managing) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const { timeZone } = useBurrowBase();
  const words = membersWords(rawLocale);
  const assistant = useTheAgentHere()?.name ?? '';
  const setAccess = useSetMemberAccess();
  const setRole = useSetMemberRole();
  const setChannels = useSetMemberChannels();
  const remove = useRemoveMember();
  const [error, setError] = useState<string | null>(null);
  const devices = words.devices(member.devices);
  const failed = (e: unknown) => setError(membersErrorText(e, rawLocale));
  const change = (access: MemberAccess) => {
    if (access === member.access) return;
    setError(null);
    setAccess.mutate({ principalId: member.principalId, access }, { onError: failed });
  };
  const changeRole = (role: MemberRole) => {
    if (role === member.role) return;
    setError(null);
    setRole.mutate({ principalId: member.principalId, role }, { onError: failed });
  };
  const shownRole = setRole.isPending && setRole.variables ? setRole.variables.role : member.role;
  const shownChannels =
    setChannels.isPending && setChannels.variables ? setChannels.variables.channelIds : member.channelIds;
  const pick = (id: string, on: boolean) => {
    setError(null);
    setChannels.mutate(
      { principalId: member.principalId, channelIds: withMemberPicked(shownChannels, id, on) },
      { onError: failed },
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
            onError: failed,
          }),
      },
    ]);
  const shown = setAccess.isPending && setAccess.variables ? setAccess.variables.access : member.access;
  const owner = !viewerAdmin;
  const busy = setAccess.isPending || setRole.isPending || remove.isPending;
  return (
    <View style={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
      <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
        {`${devices} · ${seenLine(member, new Date(), timeZone, rawLocale, t)}`}
      </Text>
      {owner && channelAccess ? (
        <RoleChoice
          label={t('people.roleFor', { name: member.name })}
          value={shownRole}
          disabled={busy}
          onChange={changeRole}
        />
      ) : null}
      {channelAccess && channels.length ? (
        <ChannelChecklist
          label={t('people.channelsFor', { name: member.name })}
          note={shownRole === 'admin' ? t('people.channelsAdminNote') : t('channel.switchOffNote')}
          channels={channels}
          role={shownRole}
          picked={shownChannels}
          onPick={pick}
          disabled={setChannels.isPending || shownRole === 'admin'}
          switchLabel={(channel) => t('channel.seesIt', { name: member.name, channel })}
        />
      ) : null}
      {owner ? (
        <RadioCards
          label={t('people.accessFor', { name: member.name })}
          options={accessChoices(assistant, rawLocale).map((c) => ({
            value: c.access,
            title: c.label,
            line: c.hint,
          }))}
          value={shown}
          disabled={busy}
          onChange={change}
        />
      ) : null}
      <ErrorLine text={error} />
      {owner ? (
        <Button
          label={t('people.remove', { name: member.name })}
          variant="secondary"
          size="lg"
          busy={remove.isPending}
          onPress={askRemove}
        />
      ) : null}
    </View>
  );
}

/** Member or Admin, each with what it means. */
function RoleChoice({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: MemberRole;
  onChange: (role: MemberRole) => void;
  disabled?: boolean;
}) {
  const { rawLocale } = useI18n();
  const roles = membersWords(rawLocale).roles;
  return (
    <View style={{ gap: 2 }}>
      <SectionLabel>{label.toUpperCase()}</SectionLabel>
      <RadioCards
        label={label}
        options={(['member', 'admin'] as const).map((r) => ({
          value: r,
          title: roles[r].label,
          line: roles[r].hint,
        }))}
        value={value}
        disabled={disabled}
        onChange={onChange}
      />
    </View>
  );
}

/**
 * The channels someone sees, by name: a switch for each channel only the people picked see; one open to everyone says
 * so, and for an admin every one says “Always”.
 */
function ChannelChecklist({
  label,
  note,
  channels,
  role,
  picked,
  onPick,
  switchLabel,
  disabled = false,
}: {
  label: string;
  note: string;
  channels: readonly Channel[];
  role: MemberRole;
  picked: readonly string[];
  onPick: (channelId: string, on: boolean) => void;
  /** What a screen reader hears for a channel's switch, from its name. */
  switchLabel: (channelName: string) => string;
  disabled?: boolean;
}) {
  const { rawLocale } = useI18n();
  const words = membersWords(rawLocale);
  return (
    <AccessGroup label={label} note={note}>
      {channelCheckRows(channels, role, picked).map((row, i) => (
        <AccessRow
          key={row.channel.id}
          first={i === 0}
          mark={<HashMark />}
          title={row.channel.name}
          line={row.channel.topic || null}
          fixed={row.fixed ? (role === 'admin' ? words.always : words.openToEveryone) : null}
          on={row.on}
          disabled={disabled}
          onChange={(on) => onPick(row.channel.id, on)}
          label={switchLabel(row.channel.name)}
        />
      ))}
    </AccessGroup>
  );
}
