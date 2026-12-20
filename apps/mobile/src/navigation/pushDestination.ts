import type { PushOpen } from '@whombat/client/managed';
import type { PushTap } from './pushTapUrl';
import {
  anchorParam,
  appScreenOfLink,
  pushTapFallback,
  routeForLink,
  type SidebarLookup,
  stripLinkedActionParams,
} from './routes';

/** A tapped notification can open a page. It never submits a decision or guesses which unread item was meant. */
export type PushPage = { name: string; params?: object };

export function pushDestination(input: {
  answer: PushOpen;
  tap: PushTap;
  slug: string;
  sidebar: SidebarLookup;
  owner: boolean;
  back: string;
  origins: readonly string[];
  parse(url: string): PushPage | null;
}): PushPage | 'offline' | 'missing' {
  const { answer, tap, slug, owner, back, sidebar } = input;
  if (answer.to === 'inbox' && !answer.missing) return 'offline';
  if (answer.to === 'link') {
    if (answer.burrow !== slug) return 'missing';
    const link = answer.link;
    // The Chat address opens the room by resetting the stack. A notification knows its thread already:
    // keep the current page underneath it, including All Whombats or a member's open channel.
    if (link.type === 'message' && link.in.type !== 'pr') {
      return {
        name: 'Thread',
        params: {
          messageId: link.threadRootId ?? link.messageId,
          ...anchorParam(link.messageId),
          back,
        },
      };
    }
    const route = routeForLink(link, sidebar, back, { deployments: true });
    if (route && route.name !== 'Tabs' && route.name !== 'Chat') return route;
    const url = appScreenOfLink(link, input.origins);
    const page = url ? input.parse(url) : null;
    if (page && page.name !== 'Tabs' && page.name !== 'Chat')
      return stripLinkedActionParams({ routes: [page] }).routes[0] ?? 'missing';
  }
  if (owner && (pushTapFallback(tap.kind) === 'whombat' || tap.kind === 'update' || tap.kind === 'backup'))
    return { name: 'Whombat' };
  return 'missing';
}
