/**
 * A channel's thread in the shell's pane (docs/app/decisions/members-channels.md): the thread pane of Chat, in the
 * channel's own way — read, marked unread and settled through the channel, every message with its author's name and
 * face, the `@` list in the reply box and the line that says who answers there — with “← # name” back to the channel.
 */
import { channelLabel } from '@whombat/client';
import { useChannels, useMyRole, useTheAgent } from '@whombat/client/react';
import { useWebI18n } from '../../i18n/provider';
import { ThreadPane } from '../messaging/ThreadPane';
import { channelHint, channelHref } from './ChannelRoomScreen';

export function ChannelThreadPane({
  burrow,
  threadId,
  channel: channelId,
  onClose,
}: {
  burrow: string;
  threadId: string;
  channel: string;
  onClose: () => void;
}) {
  const { t, tag } = useWebI18n();
  const { data } = useChannels(burrow);
  const channel = data?.channels.find((c) => c.id === channelId);
  const role = useMyRole(burrow);
  const { words } = useTheAgent(burrow);
  const listens = channel?.assistantListens ?? 'mentions';
  const label = channel ? channelLabel(channel.name, tag) : '#';
  return (
    <ThreadPane
      burrow={burrow}
      threadId={threadId}
      onClose={onClose}
      focus
      back={{ label, href: channelHref(channelId), onBack: onClose }}
      replyPlaceholder={t('mc.channels.reply')}
      channel={{
        id: channelId,
        listens,
        hint: channelHint(t, words.name, listens, role.role === 'member' ? role.access : null),
        member: role.role === 'member',
      }}
    />
  );
}
