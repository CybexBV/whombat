/**
 * How many sessions opened per way in and per app build (docs/decisions/open-route.md), so the maintainers can see when
 * nobody reaches boxes at their own address any more and the door can go. In memory only: one line in the log once a
 * day with the day's counts, and the root socket reads the day so far and the last whole day.
 *
 * Nothing about who: no addresses, PeerIds, account or endpoint ids, only the way and the build the app said in its
 * hello. A device that hasn't enrolled is any visitor, so its build is never kept, only its platform: a stranger can't
 * fill the list of builds or put words of its own in the log. Builds are trimmed to plain characters and only so many
 * are kept apart; the rest count together as `other`.
 */
import type { ClientInfo } from '@whombat/protocol/session';
import type { SessionTransport } from '../direct/transport';

/** The ways in: the local network, Tailscale, the box's own address, the open route, the relay with a ticket. */
export const SESSION_ROUTES = ['lan', 'tailscale', 'door', 'open', 'relay'] as const;
export type SessionRoute = (typeof SESSION_ROUTES)[number];

/** Builds kept apart in one day; more count as `other`. */
export const ROUTE_COUNT_BUILDS_MAX = 64;
/** The day the log line covers. */
export const ROUTE_COUNT_DAY_MS = 24 * 3600_000;
const OTHER = 'other';

/** The way a session came in: development's loopback counts as the local network. */
export function sessionRoute(transport: SessionTransport | undefined): SessionRoute {
  if (transport?.via !== 'direct') return 'relay';
  if (transport.network === 'door') return transport.door === 'open' ? 'open' : 'door';
  return transport.network === 'tailscale' ? 'tailscale' : 'lan';
}

/** `android 3.359.0 (3590)`: the platform and the build as the app said them, trimmed to plain characters. */
function buildKey(client: Pick<ClientInfo, 'platform' | 'build'>): string {
  const build = client.build.replace(/[^A-Za-z0-9 ._()+-]/g, '').slice(0, 64);
  return build.toLowerCase().startsWith(client.platform) ? build : `${client.platform} ${build}`;
}

export type RouteTally = Record<SessionRoute, number>;

export interface RouteCountsDay {
  /** When this day's counting began, and ended (null: still counting). */
  since: string;
  until: string | null;
  /** Sessions opened per way in. */
  routes: RouteTally;
  /** The same per app build. */
  builds: Record<string, Partial<RouteTally>>;
}

function emptyTally(): RouteTally {
  return { lan: 0, tailscale: 0, door: 0, open: 0, relay: 0 };
}

export class SessionRouteCounts {
  private since: number;
  private routes = emptyTally();
  private builds = new Map<string, Partial<RouteTally>>();
  private last: RouteCountsDay | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly log: { info(obj: object, msg: string): void },
    private readonly now: () => number = Date.now,
  ) {
    this.since = now();
  }

  /**
   * A session opened (its welcome went out) on `route`, from an app of this build. `enrolled` false: a device the box
   * doesn't know yet, counted under its platform alone.
   */
  opened(route: SessionRoute, client: Pick<ClientInfo, 'platform' | 'build'>, enrolled = true): void {
    this.routes[route] += 1;
    let key = enrolled ? buildKey(client) : `${client.platform} (not enrolled)`;
    if (!this.builds.has(key) && this.builds.size >= ROUTE_COUNT_BUILDS_MAX) key = OTHER;
    const tally = this.builds.get(key) ?? {};
    tally[route] = (tally[route] ?? 0) + 1;
    this.builds.set(key, tally);
  }

  /** The day so far. */
  today(): RouteCountsDay {
    return {
      since: new Date(this.since).toISOString(),
      until: null,
      routes: { ...this.routes },
      builds: Object.fromEntries([...this.builds].map(([k, v]) => [k, { ...v }])),
    };
  }

  /** The last whole day, once one ended. */
  lastDay(): RouteCountsDay | null {
    return this.last;
  }

  /** Ends the day: its one line goes to the log, and counting starts again. */
  rollover(): RouteCountsDay {
    const day = { ...this.today(), until: new Date(this.now()).toISOString() };
    this.log.info(
      { since: day.since, until: day.until, routes: day.routes, builds: day.builds },
      'sessions opened per way in',
    );
    this.last = day;
    this.since = this.now();
    this.routes = emptyTally();
    this.builds = new Map();
    return day;
  }

  /** Logs a line once a day until `stop`. */
  start(dayMs = ROUTE_COUNT_DAY_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.rollover(), dayMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

const counts = new WeakMap<object, SessionRouteCounts>();

/** The runtime's counts, for the root socket. */
export function setSessionRouteCountsFor(services: object, value: SessionRouteCounts): void {
  counts.set(services, value);
}

export function sessionRouteCountsOf(services: object): SessionRouteCounts | null {
  return counts.get(services) ?? null;
}
