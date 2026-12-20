import { defaultStringifySearch } from '@tanstack/react-router';
import type { InboxFilter } from '@whombat/client';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import type { AgentLook, BurrowAccent } from '@whombat/core';
import { ConversationId, MessageId } from '@whombat/core/ids';
import { createContext, useContext } from 'react';
import type { AppServices } from '../../app/services';
import type { UnifiedSwitch } from './unifiedSwitch';

/** One Whombat in All Whombats (unified-app.md): what its rows need to say where they are and to act there. */
export interface AllBox {
  device: string;
  name: string;
  accent: BurrowAccent | null;
  status: WhombatPoolSnapshot['status'];
  /** Its burrow, once its session said it. */
  burrow: string | null;
  /** Its assistant's name as it last said it. */
  assistant: string;
  /** Its assistant's look as it last said it; null until known (its pictures show Dusty until then). */
  look: AgentLook | null;
  /** Its data over the app's session to it; null while there is none. */
  services: AppServices | null;
}

/** A Whombat whose rows can be read now. */
export type ReadyBox = AllBox & { burrow: string; services: AppServices };

export function isReady(box: AllBox): box is ReadyBox {
  return box.burrow !== null && box.services !== null;
}

export interface AllWhombatsValue {
  boxes: readonly AllBox[];
  unified: UnifiedSwitch;
  /**
   * The Whombat the person last clicked or focused something of. A link that leads out of All Whombats (a server, a
   * run, Settings) opens in it.
   */
  active: { current: string | null };
  /** The Whombat whose language, theme and account menu the page uses. */
  lead: ReadyBox;
  /** Where a new chat goes this visit. Only the person's own choices are saved for next time. */
  newChatBox: string;
  setNewChatBox(device: string, remember?: boolean): void;
}

export const AllWhombatsContext = createContext<AllWhombatsValue | null>(null);

/** Only live owner sessions can supply private pages. A disconnected owner's name is for notices only. */
export const OwnerBoxesContext = createContext<{
  ready: readonly ReadyBox[];
  offline: readonly Pick<AllBox, 'device' | 'name'>[];
}>({ ready: [], offline: [] });

export function useOwnerBoxes() {
  return useContext(OwnerBoxesContext);
}

export function useAllWhombats(): AllWhombatsValue {
  const value = useContext(AllWhombatsContext);
  if (!value) throw new Error('useAllWhombats must be used inside All Whombats');
  return value;
}

/** The DOM attribute that says which Whombat a part of All Whombats belongs to. */
export const BOX_ATTR = 'data-box';

/** The Whombat of the element an event happened in, by its nearest `data-box`. */
export function boxOfEvent(target: EventTarget | null): string | null {
  return target instanceof Element ? (target.closest(`[${BOX_ATTR}]`)?.getAttribute(BOX_ATTR) ?? null) : null;
}

/** All Whombats' Chat, Inbox, Automations, and Search (the paths its own router serves). */
export const ALL_CHAT_PATH = '/all';
export const ALL_INBOX_PATH = '/all/inbox';
export const ALL_AUTOMATIONS_PATH = '/all/automations';
export const ALL_SEARCH_PATH = '/all/search';

/** Whether a path is one of All Whombats' (`/all`, `/all/inbox`, `/all/automations`, `/all/search`). */
export function isAllPath(pathname: string): boolean {
  return pathname === ALL_CHAT_PATH || pathname.startsWith(`${ALL_CHAT_PATH}/`);
}

export type WhombatSource = Pick<AllBox, 'device' | 'name' | 'accent'>;

/** A source names the Whombat serving this thread or shared channel, not the scope of the list. */
export function allChatHref(device: string, channel?: string, thread?: string): string {
  return ALL_CHAT_PATH + defaultStringifySearch({ source: device, channel, thread });
}

export interface ThreadAddress {
  device: string;
  rootId: string;
}

/** A scoped list stays on its Whombat even after closing the thread or starting a new chat. */
export function privateChatHref(scope: string | null, filter: InboxFilter = 'all', thread?: ThreadAddress) {
  return (
    ALL_CHAT_PATH +
    defaultStringifySearch({
      private: scope ?? undefined,
      filter: filter === 'all' ? undefined : filter,
      source: thread?.device,
      thread: thread?.rootId,
    })
  );
}

/** Keep older in-app ?box= links working. Conflicting or repeated destinations identify no Whombat. */
export function chatSource({ source, box }: Record<string, unknown>): string | null {
  if (source !== undefined && box !== undefined && source !== box) return null;
  const device = source === undefined ? box : source;
  return typeof device === 'string' && device ? device : null;
}

export interface ChatDestination {
  scope: string | null;
  device: string | null;
  channel: string | null;
  thread: string | null;
  fresh: boolean;
  settled: boolean;
  filter: InboxFilter;
}

/** An invalid address must never quietly become the aggregate list and its default composer. */
export function chatDestination(search: Record<string, unknown>): ChatDestination | null {
  const { private: scope, channel, thread, new: fresh, settled, filter } = search;
  const source = chatSource(search);
  if ((search.source !== undefined || search.box !== undefined) && !source) return null;
  if (scope !== undefined && (typeof scope !== 'string' || !scope)) return null;
  if (scope && (channel !== undefined || (source && source !== scope))) return null;
  if (channel !== undefined && (!source || !ConversationId.safeParse(channel).success)) return null;
  if (thread !== undefined && (!source || !MessageId.safeParse(thread).success)) return null;
  if (source && !scope && !channel && !thread) return null;
  if (fresh !== undefined && (fresh !== 1 || channel || thread)) return null;
  if (settled !== undefined && (settled !== 1 || !channel || thread)) return null;
  return {
    scope: scope ?? null,
    device: scope ?? source,
    channel: typeof channel === 'string' ? channel : null,
    thread: typeof thread === 'string' ? thread : null,
    fresh: fresh === 1,
    settled: settled === 1,
    filter:
      filter === 'waiting' || filter === 'working' || filter === 'done' || filter === 'unread'
        ? filter
        : 'all',
  };
}
