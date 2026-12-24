import { type ParsedLocation, redirect } from '@tanstack/react-router';
import { MessageId } from '@whombat/core';
import type { RoomSearch } from './search';

/**
 * A message's own link in a room of threads (`/chat#msg_…`, what Copy link makes for a first message, and older
 * notifications): every first message there is a thread, so its thread opens. A reply's link names its thread already.
 */
export function messageOpensThread({ location }: { location: ParsedLocation }): void {
  const message = MessageId.safeParse(location.hash).data;
  if (!message || (location.search as RoomSearch).thread) return;
  const { pathname, searchStr } = location;
  const query = `${searchStr ? `${searchStr}&` : '?'}thread=${encodeURIComponent(message)}`;
  throw redirect({ href: `${pathname}${query}`, replace: true });
}
