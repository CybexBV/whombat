/**
 * A channel's menu, everyone's who sees it (Whombat members-channels.md MC-46): what they hear about it, their own
 * choice, and for the owner and admins the way to its settings.
 *
 * The channel sheets of the owner and admins on the phone (Whombat members-channels.md): New channel — a name (the first
 * one offered as “general”/“algemeen”), an optional topic and who can see it — and a channel's settings: its name and
 * topic, who can see it, whether the assistant answers everything there, and Archive with a confirmation. Who can see it
 * is Everyone or People you pick, with the people under it (the owner and admins always, a member by a switch); it shows
 * only for a box that knows picked channels. Refusals say so under the fields.
 */
import { firstChannelName, membersErrorText, membersWords } from '@whombat/client';
import {
  useChannelPeople,
  useCreateChannel,
  useSetChannelNotify,
  useUpdateChannel,
} from '@whombat/client/react';
import {
  CHANNEL_NAME_MAX,
  CHANNEL_TOPIC_MAX,
  type Channel,
  ChannelName,
  type ChannelPerson,
  type ChannelVisibility,
  type NotifyLevel,
} from '@whombat/core';
import { useEffect, useState } from 'react';
import { Alert, Switch, View } from 'react-native';
import { ChatDestination, useChatBox } from '../all/ChatDestination';
import { PersonAvatar } from '../avatars/Avatars';
import { useBurrowBase } from '../data/BurrowProvider';
import { channelPeopleRows, pickedFromEveryone, withMemberPicked } from '../data/channelAccess';
import { notifyBody, notifyOptions } from '../data/notify';
import { useChannelAccess } from '../data/role';
import { showToast } from '../data/toast';
import { useTheAgentHere } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { ErrorLine, Field, Note } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { AccessGroup, AccessRow } from '../ui/accessRows';
import { Settings } from '../ui/icons';
import { Button, SectionLabel } from '../ui/primitives';
import { RadioCards } from '../ui/radioCards';
import { Sheet, SheetScrollView, useAfterSheet } from '../ui/sheet';
import { switchColors } from '../ui/switchColors';
import { MenuLinkRow, NotifyChoices } from './ConversationMenu';
import { useDecisionFeedback } from './feedback';

/**
 * Who can see a channel: Everyone or People you pick, then the people — the owner and admins “Always”, a member
 * “Everyone” while it is open to all, else a switch. Under it the plain line of what switching someone off does.
 */
export function WhoSeesPart({
  visibility,
  memberIds,
  people,
  channelName,
  onVisibility,
  onPick,
  disabled = false,
}: {
  visibility: ChannelVisibility;
  memberIds: readonly string[];
  people: readonly ChannelPerson[];
  /** The channel's name for the switches' labels (“Sam sees # ops”); empty while a new one has none. */
  channelName: string;
  onVisibility: (visibility: ChannelVisibility) => void;
  onPick: (principalId: string, on: boolean) => void;
  disabled?: boolean;
}) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const words = membersWords(rawLocale);
  const rows = channelPeopleRows({ visibility, memberIds }, people);
  const roleLine = (p: ChannelPerson) =>
    p.role === 'owner' ? words.owner : p.admin ? words.roles.admin.label : words.roles.member.label;
  return (
    <View style={{ gap: 14 }}>
      <View style={{ gap: 2 }}>
        <SectionLabel>{t('channel.whoSees').toUpperCase()}</SectionLabel>
        <RadioCards
          label={t('channel.whoSees')}
          options={(['everyone', 'picked'] as const).map((v) => ({
            value: v,
            title: words.visibility[v].label,
            line: words.visibility[v].hint,
          }))}
          value={visibility}
          disabled={disabled}
          onChange={onVisibility}
        />
      </View>
      {rows.length ? (
        <AccessGroup
          label={t('channel.peopleLabel')}
          note={visibility === 'picked' ? t('channel.switchOffNote') : null}
        >
          {rows.map((row, i) => (
            <AccessRow
              key={row.person.id}
              first={i === 0}
              mark={<PersonAvatar person={row.person} size={28} />}
              title={row.person.name}
              line={roleLine(row.person)}
              fixed={
                row.kind === 'always'
                  ? words.always
                  : row.kind === 'everyone'
                    ? words.visibility.everyone.label
                    : null
              }
              on={row.kind === 'switch' && row.on}
              disabled={disabled}
              onChange={(on) => onPick(row.person.id, on)}
              label={t('channel.seesIt', { name: row.person.name, channel: channelName })}
            />
          ))}
        </AccessGroup>
      ) : null}
    </View>
  );
}

/** A refused change in words: the members' refusals, else what the commit said. */
function refusal(result: unknown, locale: string | null | undefined): string {
  const error =
    result && typeof result === 'object' && 'error' in result ? (result as { error: unknown }).error : result;
  return membersErrorText(error, locale);
}

/** New channel: its name and topic; made, it opens. */
export function NewChannelSheet({
  destination,
  canSubmit,
  visible,
  first,
  onClose,
  onMade,
  onDismissed,
}: {
  visible: boolean;
  destination?: string;
  canSubmit?: () => boolean;
  /** The Whombat has no channel yet: the name starts as “general”. */
  first: boolean;
  onClose: () => void;
  onMade: (channel: Channel) => void;
  /** Once it is down: a screen opened for the new channel waits for that. */
  onDismissed?: () => void;
}) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const { slug } = useBurrowBase();
  const create = useCreateChannel(slug);
  const access = useChannelAccess();
  const people = useChannelPeople(access && visible ? slug : null).data?.people ?? [];
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [visibility, setVisibility] = useState<ChannelVisibility>('everyone');
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!visible) return;
    setName(first ? firstChannelName(rawLocale) : '');
    setTopic('');
    setVisibility('everyone');
    setMemberIds([]);
    setError(null);
  }, [visible, first, rawLocale]);
  const title = destination ? `${t('rooms.newChannel')} · ${destination}` : t('rooms.newChannel');
  const valid = ChannelName.safeParse(name).success;
  const make = () => {
    if (!valid || create.isPending) return;
    if (canSubmit && !canSubmit()) return onClose();
    setError(null);
    create.mutate(
      {
        name: name.trim(),
        ...(topic.trim() ? { topic: topic.trim() } : {}),
        // Only a box that knows picked channels gets them: an older one would open the channel to everyone.
        ...(access ? { visibility, memberIds: visibility === 'picked' ? memberIds : [] } : {}),
      },
      {
        onSuccess: (result) => {
          if (result.status === 'ok') onMade(result.data.channel);
          else setError(refusal(result, rawLocale));
        },
        onError: (e) => setError(membersErrorText(e, rawLocale)),
      },
    );
  };
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      label={title}
      title={title}
      {...(onDismissed ? { onDismissed } : {})}
    >
      <SheetScrollView contentContainerStyle={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
        <Note text={t('channel.purpose')} />
        {access ? null : <Note text={t('channel.everyone')} />}
        <Field
          label={t('channel.name')}
          value={name}
          onChangeText={setName}
          maxLength={CHANNEL_NAME_MAX}
          autoFocus
          returnKeyType="next"
        />
        <Field
          label={t('channel.topic')}
          hint={t('channel.topicHint')}
          value={topic}
          onChangeText={setTopic}
          maxLength={CHANNEL_TOPIC_MAX}
          onSubmitEditing={make}
        />
        {access ? (
          <WhoSeesPart
            visibility={visibility}
            memberIds={memberIds}
            people={people}
            channelName={name.trim()}
            onVisibility={setVisibility}
            onPick={(id, on) => setMemberIds((ids) => withMemberPicked(ids, id, on))}
          />
        ) : null}
        <ErrorLine text={error} />
        <Button
          label={create.isPending ? t('channel.making') : t('channel.make')}
          size="lg"
          disabled={!valid}
          busy={create.isPending}
          onPress={make}
        />
      </SheetScrollView>
    </Sheet>
  );
}

/** A channel's settings, the owner's and admins': name, topic, who can see it, the assistant answering everything, Archive. */
/**
 * A channel's menu, from the ⋯ beside its name: All, Mentions or Nothing for what the viewer hears about it (only on a
 * Whombat that lets each person choose), and Channel settings for the owner and admins (`onSettings`), which opens once
 * this sheet is down.
 */
export function ChannelMenuSheet({
  channel,
  notify,
  onClose,
  onSettings,
}: {
  channel: Channel | null;
  /** The Whombat lets each person choose what they hear about a channel (`useChannelNotifyChoice`). */
  notify: boolean;
  onClose: () => void;
  onSettings: ((channelId: string) => void) | null;
}) {
  const { t } = useMobileT();
  const { rawLocale, tClient } = useI18n();
  const { slug } = useBurrowBase();
  const feedback = useDecisionFeedback();
  const setNotify = useSetChannelNotify(slug);
  const box = useChatBox();
  // The settings wait until this sheet is down: iOS shows no new sheet under one it still shows.
  const after = useAfterSheet();
  const pick = (level: NotifyLevel) => {
    if (!channel) return;
    setNotify.mutate(
      { conversationId: channel.id, notify: notifyBody('channel', level) },
      { onSuccess: feedback.onResult, onError: feedback.onError },
    );
  };
  return (
    <Sheet
      visible={channel !== null}
      onClose={onClose}
      onDismissed={after.onDismissed}
      label={t('channel.menu')}
    >
      {channel && box ? <ChatDestination box={box} channel={channel.name} /> : null}
      {channel && notify ? (
        <NotifyChoices
          options={notifyOptions({ kind: 'channel', notify: channel.notify }, rawLocale)}
          onPick={pick}
        />
      ) : null}
      {channel && onSettings ? (
        <MenuLinkRow
          label={t('channel.settings')}
          icon={Settings}
          onPress={() => {
            const id = channel.id;
            onClose();
            after.later(() => onSettings(id));
          }}
        />
      ) : null}
      <View style={{ paddingHorizontal: 22, paddingTop: 12 }}>
        <Button label={tClient('schedules.end.done')} variant="secondary" onPress={onClose} />
      </View>
    </Sheet>
  );
}

export function ChannelSettingsSheet({
  channel,
  onClose,
  onArchived,
}: {
  channel: Channel | null;
  onClose: () => void;
  onArchived: () => void;
}) {
  const { t } = useMobileT();
  return (
    <Sheet
      visible={channel !== null}
      onClose={onClose}
      label={t('channel.settings')}
      title={t('channel.settings')}
    >
      {channel ? <ChannelSettingsForm channel={channel} onClose={onClose} onArchived={onArchived} /> : null}
    </Sheet>
  );
}

function ChannelSettingsForm({
  channel,
  onClose,
  onArchived,
}: {
  channel: Channel;
  onClose: () => void;
  onArchived: () => void;
}) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const { slug } = useBurrowBase();
  const assistant = useTheAgentHere()?.name ?? '';
  const box = useChatBox();
  const update = useUpdateChannel(slug);
  const access = useChannelAccess();
  const people = useChannelPeople(access ? slug : null).data?.people ?? [];
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setName(channel.name);
    setTopic(channel.topic);
    setError(null);
  }, [channel]);
  const valid = ChannelName.safeParse(name).success;
  const changed = name.trim() !== channel.name || topic.trim() !== channel.topic;
  const send = (body: {
    name?: string;
    topic?: string;
    assistantListens?: 'mentions' | 'all';
    archived?: boolean;
    visibility?: ChannelVisibility;
    memberIds?: string[];
  }) =>
    new Promise<boolean>((done) => {
      setError(null);
      update.mutate(
        { conversationId: channel.id, ...body },
        {
          onSuccess: (result) => {
            if (result.status !== 'ok') setError(refusal(result, rawLocale));
            done(result.status === 'ok');
          },
          onError: (e) => {
            setError(membersErrorText(e, rawLocale));
            done(false);
          },
        },
      );
    });
  const save = async () => {
    if (!valid || !changed) return;
    if (await send({ name: name.trim(), topic: topic.trim() })) onClose();
  };
  const archive = () =>
    Alert.alert(
      t('channel.archiveAsk', { name: channel.name }),
      [box?.name, t('channel.archiveBody')].filter(Boolean).join(' · '),
      [
        { text: t('screens2.common.cancel'), style: 'cancel' },
        {
          text: t('channel.archive'),
          style: 'destructive',
          onPress: async () => {
            if (!(await send({ archived: true }))) return;
            showToast(t('channel.archived'));
            onArchived();
          },
        },
      ],
    );
  // Who sees it changes at once, as the switch beside it: what is being sent shows until the box answers.
  const sentAccess = update.isPending && update.variables?.visibility ? update.variables : null;
  const visibility = sentAccess?.visibility ?? channel.visibility;
  const memberIds = sentAccess?.memberIds ?? channel.memberIds;
  const changeVisibility = (next: ChannelVisibility) => {
    if (next === visibility) return;
    // Changing to People you pick keeps everyone who sees it now, so nobody loses it until switched off.
    void send(
      next === 'picked'
        ? { visibility: next, memberIds: pickedFromEveryone(people) }
        : { visibility: next, memberIds: [] },
    );
  };
  const pick = (id: string, on: boolean) =>
    void send({ visibility: 'picked', memberIds: withMemberPicked(memberIds, id, on) });
  const all = channel.assistantListens === 'all';
  const listensLabel = t('channel.listensAll', { assistant });
  const listensHint = t('channel.listensAllHint', { assistant });
  return (
    <SheetScrollView contentContainerStyle={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
      {box ? <ChatDestination box={box} channel={channel.name} /> : null}
      <Field label={t('channel.name')} value={name} onChangeText={setName} maxLength={CHANNEL_NAME_MAX} />
      <Field
        label={t('channel.topic')}
        hint={t('channel.topicHint')}
        value={topic}
        onChangeText={setTopic}
        maxLength={CHANNEL_TOPIC_MAX}
      />
      {access ? (
        <WhoSeesPart
          visibility={visibility}
          memberIds={memberIds}
          people={people}
          channelName={channel.name}
          onVisibility={changeVisibility}
          onPick={pick}
          disabled={update.isPending}
        />
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text size={15} weight={600}>
            {listensLabel}
          </Text>
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {listensHint}
          </Text>
        </View>
        <Switch
          value={
            update.isPending && update.variables?.assistantListens
              ? update.variables.assistantListens === 'all'
              : all
          }
          disabled={update.isPending}
          onValueChange={(on) => void send({ assistantListens: on ? 'all' : 'mentions' })}
          accessibilityLabel={listensLabel}
          accessibilityHint={listensHint}
          accessibilityRole="switch"
          {...switchColors(theme, all)}
          style={{ minHeight: 44 }}
        />
      </View>
      <ErrorLine text={error} />
      <Button
        label={t('channel.save')}
        size="lg"
        disabled={!valid || !changed}
        busy={update.isPending && update.variables?.name !== undefined}
        onPress={() => void save()}
      />
      <Button label={t('channel.archive')} variant="quiet" onPress={archive} />
    </SheetScrollView>
  );
}
