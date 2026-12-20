/**
 * A chat's address (`/chats/<id>`, a `chat` link from a notification, a push, a search hit, a restored place; Whombat
 * chat-channel.md CHT-21; chat-channel.md AP-2457, one-layout-android.md AP-2640): a channel's id opens that channel in
 * Chat, at its thread and message when the link names them; for the owner the Feedback room's id opens Feedback and
 * anything else Chat's Private, with the thread over it; a member only ever lands in the channels. Nothing is drawn
 * while the rooms load.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { channelLabel, chatLinkTarget, chatLinkUnknown } from '@whombat/client';
import { useChannels, useChatRooms } from '@whombat/client/react';
import { useEffect, useMemo, useState } from 'react';
import { useBurrowBase } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { PRIVATE_ROOM } from '../data/rooms';
import { useI18n } from '../i18n';
import { anchorParam, type RootStackParamList } from '../navigation/routes';
import { Screen } from '../ui/headers';

type Props = NativeStackScreenProps<RootStackParamList, 'Chat'>;

export function ChatScreen({ route, navigation }: Props) {
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const owner = useIsOwner();
  // A member's session has no `chats.list`: the owner's rooms aren't theirs to open.
  const rooms = useChatRooms(owner ? slug : null);
  const channels = useChannels(slug);
  const { conversationId, anchor, thread } = route.params;
  const roomsKnown = !owner || rooms.known || !!rooms.error;
  const channelsKnown = !!channels.data || !!channels.error;
  const list = channels.data?.channels;
  // A channel made a moment ago (a push for it) isn't in a list read just before: the channels are read once more
  // before the link falls back to Chat.
  const [reread, setReread] = useState<'no' | 'reading' | 'done'>('no');
  const unknown =
    roomsKnown && channelsKnown && chatLinkUnknown({ rooms, channels: list, id: conversationId });
  const { refetch } = channels;
  useEffect(() => {
    if (!unknown || reread !== 'no') return;
    setReread('reading');
    void refetch().finally(() => setReread('done'));
  }, [unknown, reread, refetch]);
  const ready = roomsKnown && channelsKnown && (!unknown || reread === 'done');
  const target = useMemo(
    () =>
      ready
        ? chatLinkTarget({
            rooms,
            channels: list ?? null,
            member: !owner,
            id: conversationId,
            thread: thread ?? null,
            message: anchor ?? null,
          })
        : null,
    [ready, rooms, list, owner, conversationId, thread, anchor],
  );
  const channel = target?.place === 'channel' ? list?.find((c) => c.id === target.id) : undefined;
  const back = channel ? channelLabel(channel.name, rawLocale) : undefined;
  useEffect(() => {
    if (!target) return;
    if (target.place === 'channel')
      navigation.popTo('Tabs', { screen: 'ChatRoom', params: { room: target.id } });
    else if (target.place === 'room' && target.room === 'feedback') navigation.replace('Feedback');
    else if (target.place === 'room')
      navigation.popTo('Tabs', { screen: 'ChatRoom', params: { room: PRIVATE_ROOM } });
    else navigation.popTo('Tabs', { screen: 'ChatRoom' });
    if (target.place !== 'channels' && target.thread)
      navigation.navigate('Thread', {
        messageId: target.thread,
        ...(target.place === 'channel' ? { channel: target.id } : {}),
        ...(back ? { back } : {}),
        ...anchorParam(target.message),
      });
  }, [target, back, navigation]);
  return <Screen>{null}</Screen>;
}
