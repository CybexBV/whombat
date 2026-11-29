/**
 * A chat's address (`/chats/<id>`, a `chat` link from a notification, a push, a search hit, a restored place; Whombat
 * chat-channel.md CHT-21; chat-channel.md AP-2457, one-layout-android.md AP-2640): a channel's id opens that channel in
 * Chat, at its thread and message when the link names them; for the owner the Feedback room's id opens Feedback and
 * anything else Chat, with the thread over it; a member only ever lands in the channels. Nothing is drawn while the
 * rooms load.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { channelLabel, chatLinkTarget } from '@whombat/client';
import { useChannels, useChatRooms } from '@whombat/client/react';
import { useEffect, useMemo } from 'react';
import { useBurrowBase } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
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
  const target = useMemo(
    () =>
      roomsKnown && channelsKnown
        ? chatLinkTarget({
            rooms,
            channels: list ?? null,
            member: !owner,
            id: conversationId,
            thread: thread ?? null,
            message: anchor ?? null,
          })
        : null,
    [roomsKnown, channelsKnown, rooms, list, owner, conversationId, thread, anchor],
  );
  const channel = target?.place === 'channel' ? list?.find((c) => c.id === target.id) : undefined;
  const back = channel ? channelLabel(channel.name, rawLocale) : undefined;
  useEffect(() => {
    if (!target) return;
    if (target.place === 'channel')
      navigation.popTo('Tabs', { screen: 'ChatRoom', params: { room: target.id } });
    else if (target.place === 'room' && target.room === 'feedback') navigation.replace('Feedback');
    else navigation.popTo('Tabs', { screen: 'ChatRoom' });
    if (target.place !== 'channels' && target.thread)
      navigation.navigate('Thread', {
        messageId: target.thread,
        ...(back ? { back } : {}),
        ...anchorParam(target.message),
      });
  }, [target, back, navigation]);
  return <Screen>{null}</Screen>;
}
