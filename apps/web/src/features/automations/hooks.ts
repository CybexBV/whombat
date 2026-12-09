/** Query hooks and small shared helpers of the automations screens. */
import type { QueryClient } from '@tanstack/react-query';
import type { WhombatQueries } from '@whombat/client/query';
import {
  queryHook,
  useCatalogConnections,
  useChannels,
  useChatRooms,
  useConnectors,
  useTheAgent,
} from '@whombat/client/react';
import { type ChatRoom, chatThreadHref, type PlanNames } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { useMemo } from 'react';
import { CHAT_WORDS } from '../../i18n/shared';

export { useAutomation, useAutomationRun, useAutomationRuns, useAutomations } from '@whombat/client/react';

/** Recent issues, pull requests and reports to try an automation on (`automations.samples`). */
export const useAutomationSamples = queryHook(api.automations.samples);

/** The tracker report a run started from, read live (0.69, `tracker.item`; AP-1024). */
export const useTrackerItem = queryHook(api.tracker.item);

/** A room an automation answers in: Chat, or the Feedback room. */
export interface AutomationRoom {
  id: string;
  title: string;
  room: ChatRoom;
}

/** A tracker connection by its label. */
export interface AutomationTrackerConnection {
  id: string;
  label: string;
}

/**
 * The burrow's shared tracker connections (Settings → Connections; AP-1017), by label; empty when the list is refused.
 * `ready` once it is known.
 */
export function useTrackerConnections(
  burrow: string,
  enabled = true,
): { connections: readonly AutomationTrackerConnection[]; ready: boolean } {
  const { data, isPending, isError } = useCatalogConnections(enabled ? { params: { burrow } } : null, {
    retry: false,
  });
  const connections = useMemo(
    () =>
      (data?.connections ?? [])
        .filter((c) => c.catalogId === 'tracker')
        .map((c) => ({ id: c.id, label: c.label })),
    [data],
  );
  return { connections, ready: !enabled || !isPending || isError };
}

/** Paths of the automations screens (burrow-less, AP-360). */
export const automationPaths = {
  list: () => '/automations',
  one: (id: string) => `/automations/${encodeURIComponent(id)}`,
  run: (number: number) => `/automation-runs/${number}`,
};

/** The list's read as the Automations screen asks it: every automation, summed up. */
export function automationsListInput(burrow: string) {
  return { params: { burrow }, query: { view: 'summary' as const } };
}

/** An automation's page's read. */
export function automationInput(burrow: string, id: string) {
  return { params: { burrow, id } };
}

/** An automation's recent runs as its page lists them: the last ten, summed up. */
export function automationRunsInput(burrow: string, id: string) {
  return { params: { burrow }, query: { automation: id, limit: 10, summary: true } };
}

/**
 * Automations' first reads before it opens: the automations and the assistant's own schedules, side by side. What is
 * fresh isn't read again.
 */
export function readAutomationsList(qc: QueryClient, queries: WhombatQueries, burrow: string): void {
  void qc.prefetchQuery({
    ...queries.endpoint(api.automations.list, automationsListInput(burrow)),
    retry: false,
  });
  void qc.prefetchQuery({ ...queries.endpoint(api.schedules.list, { params: { burrow } }), retry: false });
}

/**
 * An automation's page's reads, side by side: the automation and its recent runs. The page asks both as it opens too,
 * so its runs never wait for the automation to answer first.
 */
export function readAutomationPage(
  qc: QueryClient,
  queries: WhombatQueries,
  burrow: string,
  id: string,
): void {
  void qc.prefetchQuery({
    ...queries.endpoint(api.automations.get, automationInput(burrow, id)),
    retry: false,
  });
  void qc.prefetchQuery({
    ...queries.endpoint(api.automations.runs, automationRunsInput(burrow, id)),
    retry: false,
  });
}

/**
 * The person's own rooms an automation answers in (Whombat one-agent.md OA-04; app one-agent.md AP-4931): their Chat
 * and, once it exists, their Feedback room. Channels are `useAutomationChannels`. `known` once `chats.list` has answered.
 */
export function useAutomationRooms(
  burrow: string,
  enabled = true,
): { rooms: AutomationRoom[]; known: boolean } {
  const { chat, feedback, known } = useChatRooms(burrow, enabled);
  const rooms = useMemo(
    () => [chat, feedback].flatMap((r) => (r ? [{ id: r.id, title: CHAT_WORDS[r.room], room: r.room }] : [])),
    [chat, feedback],
  );
  return { rooms, known };
}

/**
 * The channels an automation can post in (Whombat members-channels.md), archived ones too: a run that was there still
 * names it. Each as its list shows it (“# reports”).
 */
export function useAutomationChannels(burrow: string): { id: string; title: string }[] {
  const open = useChannels(burrow);
  const archived = useChannels(burrow, { archived: true });
  return useMemo(
    () =>
      [...(open.data?.channels ?? []), ...(archived.data?.channels ?? [])].map((c) => ({
        id: c.id,
        title: `# ${c.name}`,
      })),
    [open.data, archived.data],
  );
}

/** The link to a thread of an automation's room: Chat, Feedback or a channel; null for a room this app doesn't show. */
export function automationThreadHref(
  rooms: readonly AutomationRoom[],
  channels: readonly { id: string }[],
  conversationId: string,
  rootId: string,
): string | null {
  const room = rooms.find((r) => r.id === conversationId);
  if (room) return chatThreadHref(room.room, rootId);
  if (channels.some((c) => c.id === conversationId))
    return `/channels/${encodeURIComponent(conversationId)}?thread=${encodeURIComponent(rootId)}`;
  return null;
}

/**
 * The names an automation's words need (core `PlanNames`, automation-page.md): the agent's, the rooms' and channels'
 * titles and the tracker connections' labels, from what this app already reads. Unknown ones read as core's stand-ins.
 */
export function useAutomationNames(burrow: string): PlanNames {
  const { words } = useTheAgent(burrow);
  const { rooms } = useAutomationRooms(burrow);
  const channels = useAutomationChannels(burrow);
  const { connections } = useTrackerConnections(burrow);
  const connectors = useConnectors({}, { retry: false });
  return useMemo(
    () => ({
      agent: words.name,
      conversationTitle: (id: string) =>
        rooms.find((r) => r.id === id)?.title ?? channels.find((c) => c.id === id)?.title,
      connectionLabel: (id: string) =>
        connections.find((c) => c.id === id)?.label ??
        connectors.data?.connections.find((c) => c.id === id)?.email,
    }),
    [words.name, rooms, channels, connections, connectors.data],
  );
}
