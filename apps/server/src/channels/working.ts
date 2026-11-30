/**
 * A channel's sign that the assistant works there (`Channel.working`, docs/decisions/members-channels.md): true while a
 * turn of it is queued or running in one of the channel's threads. Everyone who sees the channel hears
 * `channels.changed` when that starts and when it ends, so their sidebars read the list again.
 *
 * Every change of a turn is already a `dispatch.updated` frame, so this listens to those instead of hooking each place
 * a turn starts, ends or is cancelled. It looks only at frames of a thread, remembers which conversations aren't
 * channels, and tells people only when the channel's sign actually changed.
 */
import { topics } from '@whombat/core';
import { workingRooms } from '../chats/thread-state';
import { loadConversationRow } from '../read/conversations';
import type { Services } from '../services';
import { channelAudience } from './access';

/** How many conversations the watcher remembers before it starts over (one box has far fewer). */
const REMEMBERED_MAX = 10_000;

/** Starts telling people when the assistant starts or stops working in a channel; returns the stop. */
export function watchChannelWorking(services: Services): () => void {
  /** Conversations known not to be channels: a conversation's kind never changes. */
  const notChannels = new Set<string>();
  /** Each channel's sign as people were last told (unknown after a restart: told once again). */
  const told = new Map<string, boolean>();

  const check = async (conversationId: string) => {
    const row = await loadConversationRow(services.db, conversationId);
    if (row?.kind !== 'channel') {
      if (notChannels.size > REMEMBERED_MAX) notChannels.clear();
      notChannels.add(conversationId);
      return;
    }
    const working = (await workingRooms(services.db, [row.id])).has(row.id);
    if (told.get(row.id) === working) return;
    if (told.size > REMEMBERED_MAX) told.clear();
    told.set(row.id, working);
    const at = services.clock().toISOString();
    for (const person of await channelAudience(services.db, row))
      services.bus.publish({
        topic: topics.me(person.id),
        event: { type: 'channels.changed', conversationId: row.id },
        eventId: null,
        at,
        outboxId: null,
      });
  };

  return services.bus.onFrame((frame) => {
    const event = frame.event;
    if (event.type !== 'dispatch.updated' || !event.dispatch.threadRootId) return;
    const id = event.dispatch.conversationId;
    if (notChannels.has(id)) return;
    // One channel's checks in order, so the last one told is the newest state.
    services.background.serial(`channel-working:${id}`, 'channel working sign', () => check(id));
  });
}
