/**
 * Session-minor compatibility and reply text guards for Whombat Home connector questions.
 */
import { type Message, type PillCard, type RealtimeEvent, splitEndLines } from '@whombat/core';
import { HOME_CONNECTOR_HELP_MINOR } from '@whombat/protocol/session';

/** Whether an app at `protocolMinor` understands connector `help` questions on a thread root. */
export function knowsHomeConnectorHelp(protocolMinor: number | undefined): boolean {
  return protocolMinor === undefined || protocolMinor >= HOME_CONNECTOR_HELP_MINOR;
}

/**
 * Removes `homeConnectorRequest` from a `help` root pill when an older app reads it. Before minor 145,
 * `HomeConnectorRequest` is a strict object without the `help` intent or `help` field, so tolerant decoding
 * would fail on the unrecognized key; stripping it lets the older app draw the plain Home pill and thread.
 */
export function pillCardForMinor(card: PillCard, protocolMinor: number | undefined): PillCard {
  if (knowsHomeConnectorHelp(protocolMinor)) return card;
  if (card.homeConnectorRequest?.intent !== 'help') return card;
  const { homeConnectorRequest: _, ...rest } = card;
  return rest;
}

/** Filters a message so an app at `protocolMinor` can decode and draw it. */
export function messageForMinor(message: Message, protocolMinor: number | undefined): Message {
  if (message.card?.kind !== 'pill') return message;
  const card = pillCardForMinor(message.card, protocolMinor);
  return card === message.card ? message : { ...message, card };
}

/** Filters a realtime message event for a subscriber at `protocolMinor`. */
export function eventForMinor(event: RealtimeEvent, protocolMinor: number | undefined): RealtimeEvent {
  if (event.type !== 'message.created' && event.type !== 'message.updated') return event;
  const message = messageForMinor(event.message, protocolMinor);
  return message === event.message ? event : { ...event, message };
}

/**
 * Whether a Home thread reply carries visible text after stripping trailing `MORE:` / `REPLIES:` lines.
 */
export function hasHomeReplyText(text: string): boolean {
  return splitEndLines(text).text.trim().length > 0;
}

/**
 * Whether a connector card reply carries at least one real sentence in `text`, never an empty body,
 * punctuation stub or lone label.
 */
export function hasConnectorReplyWords(text: string): boolean {
  const body = splitEndLines(text).text.trim();
  if (!body) return false;
  const words = body.split(/\s+/).filter((word) => /\p{L}/u.test(word));
  return words.length >= 2 || body.replace(/[^\p{L}]/gu, '').length >= 8;
}
