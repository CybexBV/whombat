/**
 * What a Home box's own pages stand on (docs/decisions/home.md), as a Home box opens on its own: where they start, and
 * a burrow of the person alone for the Home screens' name, clock and time zone. There is no Whombat client: every read
 * of a Home box goes through the Home box's own session (`HomeBoxScope`).
 */
import type { Bootstrap } from '@whombat/core';
import type { BurrowContexts } from '../data/BurrowProvider';
import { peopleFrom, viewerOf } from '../data/people';
import { createNowStore } from '../lib/now';
import { deviceTimeZone, resolveTimeZone } from '../lib/time';

/**
 * Where the Home-only pages start: adding a Home box (with an invite link), or one Home box's Home page (or its Settings
 * or People, over its Home page).
 */
export type HomeOnlyStart =
  | { screen: 'add'; invite?: string }
  | { screen: 'box'; box: string; page?: 'settings' | 'people' };

/** The first page of the Home-only pages, as the navigator names it. */
export function homeOnlyFirstRoute(
  start: HomeOnlyStart,
):
  | { name: 'HomeBoxAdd'; params: { invite?: string } | undefined }
  | { name: 'HomeBox'; params: { box: string } } {
  return start.screen === 'box'
    ? { name: 'HomeBox', params: { box: start.box } }
    : { name: 'HomeBoxAdd', params: start.invite ? { invite: start.invite } : undefined };
}

/** The pages the Home-only pages open with, the last on top: a Home box's Settings or People go over its Home page. */
export function homeOnlyRoutes(
  start: HomeOnlyStart,
): (
  | ReturnType<typeof homeOnlyFirstRoute>
  | { name: 'HomeBoxSettings' | 'HomeBoxPeople'; params: { box: string } }
)[] {
  const first = homeOnlyFirstRoute(start);
  if (start.screen !== 'box' || !start.page) return [first];
  return [
    first,
    { name: start.page === 'settings' ? 'HomeBoxSettings' : 'HomeBoxPeople', params: { box: start.box } },
  ];
}

/**
 * A burrow of the person alone, for the Home screens' name, clock and time zone: no agent, no conversations, the
 * phone's own time zone. The Home box's own pages say who the person is there from the Home box's session.
 */
export function homeOnlyBurrow(input: { name: string; clock?: () => Date; locale?: string }): BurrowContexts {
  const clock = input.clock ?? (() => new Date());
  const timeZone = resolveTimeZone([deviceTimeZone()]);
  const at = new Date(0).toISOString();
  const me = { id: 'prn_home_only', kind: 'person', handle: 'you', name: input.name, avatar: null };
  const bootstrap = {
    burrow: { id: 'brw_home_only', slug: 'home', name: input.name, timeZone, createdAt: at },
    me,
    principals: [me],
    sidebar: { branchRooms: [], dms: [] },
    preferences: { timeZone },
    serverTime: at,
    realtime: { path: '', topics: [] },
  } as unknown as Bootstrap;
  const people = peopleFrom(bootstrap.principals, input.locale);
  return {
    base: {
      slug: 'home',
      mode: 'managed',
      people,
      viewer: viewerOf(bootstrap),
      me: bootstrap.me,
      timeZone,
      clock,
      currentBootstrap: () => bootstrap,
    },
    bootstrap,
    now: createNowStore(clock),
  };
}
