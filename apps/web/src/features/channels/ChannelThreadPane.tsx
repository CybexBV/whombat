/**
 * A channel's thread in the shell's pane (docs/app/decisions/members-channels.md): the thread pane of Chat, in the
 * channel's own way — read, marked unread and settled through the channel, every message with its author's name and
 * face, the `@` list in the reply box and the line that says who answers there — with “← # name” back to the channel.
 */
import { channelLabel } from '@whombat/client';
import { useChannels, useMyRole, useTheAgent } from '@whombat/client/react';
import { channelGroupWords } from '@whombat/client/unified';
import { useWebI18n } from '../../i18n/provider';
import { ThreadPane } from '../messaging/ThreadPane';
import type { WhombatSource } from '../unified/allContext';
import { WhombatTag } from '../unified/WhombatMark';
import { channelHint, channelHref } from './ChannelRoomScreen';

export function ChannelThreadPane({
  burrow,
  threadId,
  channel: channelId,
  source,
  onClose,
}: {
  burrow: string;
  threadId: string;
  channel: string;
  source?: WhombatSource;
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
      back={{ label, href: channelHref(channelId, undefined, source?.device), onBack: onClose }}
      whombat={source && <WhombatTag device={source.device} name={source.name} accent={source.accent} />}
      replyPlaceholder={t('mc.channels.reply')}
      destination={
        source && channel ? channelGroupWords(tag).channelOn(channel.name, source.name) : undefined
      }
      channel={{
        id: channelId,
        listens,
        hint: channelHint(t, words.name, listens, role.role === 'member' ? role.access : null),
        member: role.role === 'member',
      }}
    />
  );
}
