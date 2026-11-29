/**
 * The owner's channel sheets on the phone (Whombat members-channels.md MC-10, MC-21): New channel — a name (the first
 * one offered as “general”/“algemeen”) and an optional topic — and a channel's settings: its name and topic, whether the
 * assistant answers everything there, and Archive with a confirmation. Refusals say so under the fields.
 */
import { firstChannelName, membersErrorText } from '@whombat/client';
import { useCreateChannel, useUpdateChannel } from '@whombat/client/react';
import { CHANNEL_NAME_MAX, CHANNEL_TOPIC_MAX, type Channel, ChannelName } from '@whombat/core';
import { useEffect, useState } from 'react';
import { Alert, Switch, View } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import { showToast } from '../data/toast';
import { useTheAgentHere } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { ErrorLine, Field, Note } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { Sheet } from '../ui/sheet';
import { switchColors } from '../ui/switchColors';

/** A refused change in words: the members' refusals, else what the commit said. */
function refusal(result: unknown, locale: string | null | undefined): string {
  const error =
    result && typeof result === 'object' && 'error' in result ? (result as { error: unknown }).error : result;
  return membersErrorText(error, locale);
}

/** New channel: its name and topic; made, it opens. */
export function NewChannelSheet({
  visible,
  first,
  onClose,
  onMade,
}: {
  visible: boolean;
  /** The Whombat has no channel yet: the name starts as “general”. */
  first: boolean;
  onClose: () => void;
  onMade: (channel: Channel) => void;
}) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const { slug } = useBurrowBase();
  const create = useCreateChannel(slug);
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!visible) return;
    setName(first ? firstChannelName(rawLocale) : '');
    setTopic('');
    setError(null);
  }, [visible, first, rawLocale]);
  const valid = ChannelName.safeParse(name).success;
  const make = () => {
    if (!valid) return;
    setError(null);
    create.mutate(
      { name: name.trim(), ...(topic.trim() ? { topic: topic.trim() } : {}) },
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
    <Sheet visible={visible} onClose={onClose} label={t('rooms.newChannel')} title={t('rooms.newChannel')}>
      <View style={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
        <Note text={t('channel.everyone')} />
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
        <ErrorLine text={error} />
        <Button
          label={create.isPending ? t('channel.making') : t('channel.make')}
          size="lg"
          disabled={!valid}
          busy={create.isPending}
          onPress={make}
        />
      </View>
    </Sheet>
  );
}

/** A channel's settings, the owner's: name, topic, the assistant answering everything, Archive. */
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
  const update = useUpdateChannel(slug);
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
    Alert.alert(t('channel.archiveAsk', { name: channel.name }), t('channel.archiveBody'), [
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
    ]);
  const all = channel.assistantListens === 'all';
  const listensLabel = t('channel.listensAll', { assistant });
  const listensHint = t('channel.listensAllHint', { assistant });
  return (
    <View style={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
      <Field label={t('channel.name')} value={name} onChangeText={setName} maxLength={CHANNEL_NAME_MAX} />
      <Field
        label={t('channel.topic')}
        hint={t('channel.topicHint')}
        value={topic}
        onChangeText={setTopic}
        maxLength={CHANNEL_TOPIC_MAX}
      />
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
    </View>
  );
}
