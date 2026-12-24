/**
 * Routes (ARCHITECTURE "Web app"). Every screen is deep-linkable; panes and modals are URL state. Burrow screens have
 * no burrow in the path (ui-improvements L, AP-360…): the open burrow is the session's (managed: the open appliance's;
 * self-hosted: remembered per tab and browser, else the first membership; `routing/currentBurrow.ts`).
 *
 *   /mobile  /brand (logo package, unlinked)
 *   /onboarding                     ?burrow=&step= (resume)
 *   /connect-ai                     the claim's last step, Connect your AI (Whombat first-day.md), then /
 *   /                               → the last screen of this Whombat, or /chat
 *   /chat  /feedback                Chat and the Feedback room (AP-2401) ?thread=<msgId> (beside it) ?settled=1 (the
 *                                   settled threads, AP-6252)
 *   /channels  /channels/:id        the channels (members-channels.md): the first one, a channel's threads ?thread=
 *                                   ?settled=1 as Chat's; a member opens only these and /settings
 *   /code                           → /chat, the query kept: the old address of software work, which is Chat's now
 *   /servers  /connected            Servers and Connections, a list beside the page picked (servers-connections-places.md);
 *                                   /servers?add=1 Add a server (and its sign-in fields), ?repoint=1 Point them here
 *   /connections                    ?connection=… a connection's page or Add a connection (`add`); without one, the
 *                                   Overview's old address → /connected, or /servers for ?add= ?repoint= ?tab=servers
 *   /dashboard                      the same as /connections without a page
 *   /watch                          Watch (AP-1259)
 *   /chats  /chats/:id  /chats/new  old chat addresses → /chat or /feedback (AP-2403)
 *   /things/:thing                  a server, connection or device (`server:pve-02`; the things screens, AP-1258);
 *                                   /things/servers?view=guests every guest of every server, /things/servers otherwise
 *                                   → /servers with its query
 *   /skills                         → /settings?tab=skills
 *   /done                           Everything Whombat did, with Undo (AP-1263)
 *   /protected                      What's protected: where each thing's data is copied, and restore tests
 *   /pr/:number                     ?repo=owner/name (several repos can have a PR #1; AP-496)  ?tab=files
 *                                   ?thread=<msgId>[&focus=1]  ?plan=…&step=…
 *   /runs/:number
 *   /inbox                          ?item=<id> (the Inbox, inbox.md IBX-01); /needs-you and /watch → /inbox
 *   /deploys                        the environments board and the history (work-removal.md AP-850; was WE-17's tab)
 *   /work  /work/deploys            the Work view's old addresses (AP-851): /work[?section=] → /inbox,
 *                                   /work/deploys → /deploys (`workPath`)
 *   /canvases  /canvases/:slug
 *   /log                            ?actor=&kind=&who=&open=
 *   /search                         ?q=&type=
 *   /automations                    /automations/:id
 *   /finance  /finance/:tab         Finance (Whombat finance.md), the owner's only: the overview, then to do,
 *                                   documents, bank, reports, and import (a page without a tab) · ?admin=<fad_…|staging>
 *                                   &reason= (the Inbox's questions) &filter= &q= &report= &period= &account= &kind=
 *                                   &from=todo; /finance/questions opens To do, /finance/journal Reports' All bookings
 *   /finance/documents/:dossierId   one document's dossier
 *   /home  /home/:tab               Home (docs/decisions/home.md), while a Home box is paired: Rooms, then devices
 *                                   (?maker=&differs=true&find=), energy, compare (?day=YYYY-MM-DD: an earlier day's
 *                                   report); /home/rooms opens /home
 *   /home/rooms/:room  /home/devices/:device
 *                                   a room's page, a device's page
 *   /home/bring-in  /home/compare/setup
 *                                   Bring in from Home Assistant, Set up Compare (owners)
 *   /vault                          ?entry=<vlt_…> (an open entry; AP-671, was /settings?tab=vault)
 *   /projects  /projects/:id        → /chat: the Projects place's old addresses (software work is Chat's)
 *   /files                          the conversations with files (files-space.md AP-773)
 *   /files/dm/chat|feedback  /files/direct/:id  /files/pr/:number[?repo=]
 *                                   one conversation's Files, ?folder=A/B (AP-774)
 *   /files/finance[/:business[/:year[/:folder]]]
 *                                   Finance's documents in Files (owner only; `staging` for those waiting for a business)
 *   /automation-runs/:number
 *   /reports                        Your reports to the Whombat Team (Whombat team-reports.md); ?draft= → /reports/new
 *   /reports/new                    a new report, ?draft=<id> the assistant's draft (its card's Edit)
 *   /reports/:reportId              one report (`tr_…`), ?sent=1 right after Send; the box's Inbox item and push open it
 *   /settings/whats-new             What's new: the plain-language changelog (docs/changelog.md)
 *   /settings/agent                 → the assistant's page, an older `?part=` and `?key=` landing where they are now
 *                                   (the agent's link, AgentLink)
 *   /settings                       the list of Settings' pages (docs/decisions/settings-pages.md) · ?tab=<page> one
 *                                   page (Profile beside the list on a wide screen) · &part=<detail> a detail page
 *                                   (Memory, Running…) · ?tab=screens [&part=lock|night|talk] [&screen=] ·
 *                                   ?tab=may [&key=] · ?tab=backups [&finish=restore|&restore=again] ·
 *                                   ?tab=advanced&part=spend Usage; every older address redirects
 *                                   (`settingsRedirect`)
 *   /settings/screens/:id/layout    a screen's layout editor (Whombat desk-display.md DK-143, AP-5950)
 *   /settings/feedback/new          ?step=reports|widget (New integration, AP-400)
 *   /settings/feedback/:id          ?step=install (right after Create) — an integration's page
 *   any burrow page                 ?approval=<number> (approval modal)
 *                                   ?burrow=<slug>: open that burrow (a member's), then the same page without it
 *   /<burrow>/<any of the above>    the old form (every link the servers make): switches to <burrow> when the person
 *                                   belongs to it and replaces the address with /<rest>, search and hash kept;
 *                                   otherwise Not found. A path that is a burrow screen as it stands is never the old
 *                                   form (`/inbox` is the Inbox); `/inbox/c/general` is (AP-362, `splitBurrowPath`).
 *
 * In managed mode `ManagedRoot` owns its own paths first (`/auth/verify`, `/appliances…`, `/claim`, `/connect/google`,
 * `/billing`, `/signup`, `/waitlist`, `/invitations/accept`, `/account/delete`, `/legal/…`); every other path is this
 * router's.
 *
 * Screens live in `src/features/<feature>/` and take plain props, so a feature can be replaced
 * without touching this file.
 */
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  notFound,
  Outlet,
  type ParsedLocation,
  type RouterHistory,
  redirect,
  useLocation,
  useNavigate,
  useParams,
  useSearch,
} from '@tanstack/react-router';
import {
  chatLinkPath,
  chatLinkTarget,
  chatLinkUnknown,
  chatRoomsOf,
  myRoleIn,
  sortChannels,
  splitBurrowPath,
  workPath,
} from '@whombat/client';
import type { FinanceView } from '@whombat/client/finance/views';
import { MessageId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { validateFeedbackIntegrationSearch, validateFeedbackNewSearch } from '../features/feedback/search';
import { type FinanceSearch, guardFinanceTab, validateFinanceSearch } from '../features/finance/search';
import { homeBoxRoutes, homeJoinRoute } from '../features/homeBoxApp/routes';
import {
  isTeamReportId,
  validateTeamReportFormSearch,
  validateTeamReportSearch,
} from '../features/teamReports/search';
import { internetPage, securityPage } from '../features/things/placeRoutes';
import { chooseBurrow } from './routing/currentBurrow';
import { ErrorPage, NotFoundPage } from './routing/fallbacks';
import { lastPlace } from './routing/lastPlace';
import {
  AuditLogScreen,
  AutomationRunScreen,
  AutomationScreen,
  AutomationsScreen,
  BranchRoomScreen,
  BrandPage,
  CanvasesScreen,
  CanvasScreen,
  ChannelRoomScreen,
  ChatRoomScreen,
  ConnectAiScreen,
  ConnectionsPages,
  DeploysScreen,
  DoneScreen,
  FeedbackIntegrationPage,
  FeedbackNewIntegrationPage,
  FilesScreen,
  FilesSpaceScreen,
  FinanceFilesScreen,
  FinanceScreen,
  FixtureScreenMode,
  MobileInfoPage,
  NeedsYouScreen,
  NewTeamReportScreen,
  OnboardingScreen,
  PlaceScreen,
  ProtectedScreen,
  RunScreen,
  ScreenEditorPage,
  ScreensPage,
  SearchScreen,
  SettingsScreen,
  TeamReportScreen,
  TeamReportsScreen,
  ThingScreen,
  VaultScreen,
  WhatsNewScreen,
  withScreens,
} from './routing/lazyScreens';
import { useSearchUpdate } from './routing/navigation';
import { useOpenBurrow } from './routing/openBurrow';
import { resumeReading } from './routing/readingPosition';
import {
  currentSettingsPage,
  isUsageAddress,
  overviewGoneHref,
  type RoomSearch,
  settingsRedirect,
  validateAutomationsSearch,
  validateBranchSearch,
  validateBurrowSearch,
  validateConversationSearch,
  validateFilesSearch,
  validateLogSearch,
  validateOnboardingSearch,
  validateRoomSearch,
  validateSearchSearch,
  validateSettingsSearch,
  validateVaultSearch,
} from './routing/search';
import type { AppServices } from './services';
import { BurrowShell } from './shell/BurrowShell';
import { firstRoom, warmBurrow } from './shell/firstReads';
import { INBOX_PATH } from './shell/location';
import { ShellPending } from './shell/ShellLayout';

export interface RouterContext {
  services: AppServices;
}

/* Screens are declared lazily in `./routing/lazyScreens.ts` (`withScreens`). */

/**
 * Who this is and their burrows (`me.get`): the session's account. A box admits only enrolled devices, so there is no
 * signed-out page here — a session that can't be had is the root's to say (hermes-engine-app.md AP-5321).
 */
function requireSession({ services }: RouterContext, _href?: string) {
  return services.queryClient.ensureQueryData(services.queries.me.get());
}

function loadBootstrap({ services }: RouterContext, burrow: string) {
  return services.queryClient.ensureQueryData(
    services.queries.conversations.bootstrap({ params: { burrow } }),
  );
}

function parseNumberParam(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw notFound();
  return n;
}

/* Root ------------------------------------------------------------------------------------------ */

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: NotFoundPage,
  errorComponent: ErrorPage,
});

const onboardingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/onboarding',
  validateSearch: validateOnboardingSearch,
  beforeLoad: async ({ context, location }) => ({
    session: await requireSession(context, location.href),
  }),
  component: withScreens([OnboardingScreen], function OnboardingRoute() {
    const navigate = useNavigate();
    const { burrow, step } = onboardingRoute.useSearch();
    const { session } = onboardingRoute.useRouteContext();
    return (
      <OnboardingScreen
        personName={session.account.name}
        onDone={(burrow) => navigate({ to: '/', search: { burrow } })}
        onSkip={() => navigate({ to: '/' })}
        resumeBurrow={burrow}
        resumeStep={step}
      />
    );
  }),
});

/**
 * Connect your AI (Whombat first-day.md): the claim's last step, where the hosted claim and the box's setup go next;
 * outside the shell, as the claim's other steps are. Without a burrow there is nothing to connect yet: on to the
 * Whombat (on the box's page its onboarding asks Set up your AI there).
 */
const connectAiRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/connect-ai',
  beforeLoad: async ({ context, location }) => {
    const session = await requireSession(context, location.href);
    const burrow = chooseBurrow(session.memberships, context.services.burrowMemory.get());
    if (!burrow) throw redirect({ to: '/', replace: true });
    // On the box's own page this step ends the box's setup: it carries on that count.
    const page = context.services.managed?.page;
    const afterBoxSetup =
      page?.kind === 'box'
        ? {
            atAddress: page.atAddress ?? false,
            fromLink: page.fromLink ?? false,
            knowsAccount: page.knowsAccount ?? false,
          }
        : null;
    return { burrow, afterBoxSetup };
  },
  component: withScreens([ConnectAiScreen], function ConnectAiRoute() {
    const navigate = useNavigate();
    const { burrow, afterBoxSetup } = connectAiRoute.useRouteContext();
    return (
      <ConnectAiScreen
        burrow={burrow}
        afterBoxSetup={afterBoxSetup}
        onDone={() => navigate({ to: '/', replace: true })}
      />
    );
  }),
});

/**
 * `/mobile`: with a Whombat open it is Settings → Sign-in and security → Phone app, inside the app; its own page
 * in the sign-in frame stays for where there is none (fixture mode signed out, the self-hosted server; ManagedRoot has
 * its own for a box's account without a Whombat open). `/mobile?app=home` is Whombat Home's and never becomes the open
 * Whombat's phone page: it keeps its own page, which signs the Home app in to the account only.
 */
const mobileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/mobile',
  validateSearch: (raw: Record<string, unknown>): { app?: 'home' } =>
    raw.app === 'home' ? { app: 'home' } : {},
  beforeLoad: ({ context, search }) => {
    if (context.services.managed && search.app !== 'home')
      throw redirect({ to: '/settings', search: { tab: 'security', part: 'phone' }, replace: true } as never);
  },
  component: withScreens([MobileInfoPage], function MobileRoute() {
    const { app } = mobileRoute.useSearch();
    return <MobileInfoPage app={app ?? 'whombat'} />;
  }),
});

/**
 * A device as a screen in fixture mode (desk-display-web.md AP-5966): the screen page on the page's fake box, which a
 * box's own page and the hosted app open before anyone is signed in (`ScreenModeRoot`).
 */
const useAsScreenRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/use-as-screen',
  validateSearch: (raw: Record<string, unknown>): { as?: string } =>
    typeof raw.as === 'string' && /^[a-z]{1,20}$/.test(raw.as) ? { as: raw.as } : {},
  component: withScreens([FixtureScreenMode], function UseAsScreenRoute() {
    const { as } = useAsScreenRoute.useSearch();
    return <FixtureScreenMode as={as} />;
  }),
});

const brandRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/brand',
  component: withScreens([BrandPage], function BrandRoute() {
    return <BrandPage />;
  }),
});

/* Burrow ---------------------------------------------------------------------------------------- */

/**
 * The session and, when `slug` isn't among its memberships, the session asked again: the cached one may predate the
 * membership (a burrow just created in onboarding, an invite just accepted). Null when the person isn't a member.
 */
async function sessionWithMember(context: RouterContext, href: string, slug: string) {
  let session = await requireSession(context, href);
  const member = (s: typeof session) => s.memberships.some((m) => m.burrowSlug === slug);
  if (member(session)) return session;
  const { services } = context;
  session = await services.queryClient.fetchQuery({ ...services.queries.me.get(), staleTime: 0 });
  return member(session) ? session : null;
}

/** `?burrow=` as the search parser left it (an all-digit slug comes back as a number). */
function burrowParam(search: Record<string, unknown>): string | null {
  const v = search.burrow;
  return typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null;
}

/**
 * Every burrow screen (no path of its own, AP-360): picks the open burrow (AP-361) and puts it in the route context.
 * `?burrow=<slug>` switches to that burrow and is taken out of the address (replace).
 */
const burrowRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_burrow',
  validateSearch: validateBurrowSearch,
  beforeLoad: async ({ context, location }) => {
    const { burrowMemory, queryClient } = context.services;
    const asked = burrowParam(location.search as Record<string, unknown>);
    if (asked !== null) {
      if (!(await sessionWithMember(context, location.href, asked))) throw notFound();
      burrowMemory.set(asked);
      const { burrow: _, ...rest } = location.search as Record<string, unknown>;
      throw redirect({
        to: location.pathname,
        search: rest,
        hash: location.hash || undefined,
        replace: true,
      } as never);
    }
    const remembered = burrowMemory.get();
    // The remembered burrow's first reads and Chat's code go out beside the account's (open-speed.md AP-4404, AP-4405).
    if (remembered) warmBurrow(context.services, remembered, location.pathname);
    if (firstRoom(location.pathname)) void ChatRoomScreen.preload?.();
    const session = await requireSession(context, location.href);
    let burrow = chooseBurrow(session.memberships, remembered);
    if (remembered && burrow !== remembered) {
      // Remembered but not in the cached memberships: ask again once, then forget it if it is really gone.
      const fresh = await sessionWithMember(context, location.href, remembered);
      if (fresh) burrow = remembered;
      else burrowMemory.set(null);
    }
    if (!burrow) throw redirect({ to: '/onboarding' });
    // The one opened is remembered, so the next open can ask its reads at once (AP-4404).
    if (burrow !== burrowMemory.get()) burrowMemory.set(burrow);
    // A member has the channels and their own settings only (members-channels.md): any other address opens the
    // channels, so no screen asks for what their session doesn't have.
    const member = myRoleIn(session, burrow).role === 'member';
    if (location.pathname === '/') {
      const place = lastPlace(queryClient, location.searchStr, location.hash);
      if (place && (!member || memberPath(place.split('?')[0] ?? '')))
        throw redirect({ href: place, replace: true, state: resumeReading(queryClient, place) });
    }
    if (member && !memberPath(location.pathname))
      throw redirect({ href: `/channels${location.searchStr}`, replace: true });
    warmBurrow(context.services, burrow, location.pathname);
    return { burrow, member };
  },
  loader: ({ context }) => loadBootstrap(context, context.burrow),
  pendingComponent: ShellPending,
  // Show the shell skeleton immediately instead of waiting out the router's default 1 s blank pending delay,
  // and replace it on the first frame real data is ready.
  pendingMs: 0,
  pendingMinMs: 0,
  component: BurrowShell,
});

/**
 * The old form, `/<burrow>/<rest>` (AP-363): what every link the servers make looks like. A burrow the person belongs
 * to is opened and the address becomes `/<rest>` (replace), search and hash kept; anything else is Not found. The
 * router tries the burrow-less routes first, so this only sees paths none of them is.
 */
const oldFormRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$',
  beforeLoad: async ({ context, location }) => {
    const split = splitBurrowPath(location.pathname);
    if (split?.form !== 'old') throw notFound();
    if (!(await sessionWithMember(context, location.href, split.burrow))) throw notFound();
    context.services.burrowMemory.set(split.burrow);
    throw redirect({
      href: `${split.path}${location.searchStr}${location.hash ? `#${location.hash}` : ''}`,
      replace: true,
    });
  },
  component: () => null,
});

/**
 * The addresses a member may open (members-channels.md): the channels, their own settings, the legal pages, a chat
 * address, which a link to a channel names and which opens the channels, and Home, which everyone on the Whombat sees.
 */
function memberPath(pathname: string): boolean {
  return (
    pathname === '/channels' ||
    pathname.startsWith('/channels/') ||
    pathname.startsWith('/chats/') ||
    pathname === '/settings' ||
    pathname === '/settings/whats-new' ||
    pathname === '/home' ||
    pathname.startsWith('/home/')
  );
}

/**
 * `/channels`: the first channel by name (members-channels.md), the member's home; with none, the empty page that says
 * so. The owner without channels goes to Chat.
 */
const channelsRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'channels',
  beforeLoad: async ({ context, location }) => {
    const { services } = context;
    const list = await services.queryClient
      .ensureQueryData({
        ...services.queries.endpoint(api.channels.list, { params: { burrow: context.burrow }, query: {} }),
        retry: false,
      })
      .catch(() => null);
    const first = sortChannels(list?.channels ?? []).find((c) => !c.archived);
    if (first) throw redirect({ href: `/channels/${first.id}${location.searchStr}`, replace: true });
    if (!context.member) throw redirect({ href: `/chat${location.searchStr}`, replace: true });
  },
  component: withScreens([ChannelRoomScreen], function ChannelsRoute() {
    const burrow = useOpenBurrow();
    return <ChannelRoomScreen burrow={burrow} channelId={null} />;
  }),
});

/** A channel (members-channels.md): its threads as Chat's, every message there shared with everyone. */
const channelRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'channels/$id',
  validateSearch: validateRoomSearch,
  beforeLoad: messageOpensThread,
  component: withScreens([ChannelRoomScreen], function ChannelRoute() {
    const burrow = useOpenBurrow();
    const { id } = channelRoute.useParams();
    return <ChannelRoomScreen key={id} burrow={burrow} channelId={id} />;
  }),
});

/** Without a remembered place, start in Chat. Keep a burrow-wide `?approval=`. */
const burrowIndexRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: '/',
  beforeLoad: ({ location }) => {
    throw redirect({ href: `/chat${location.searchStr}`, replace: true });
  },
  component: () => null,
});

/** Whether an address of `/connections` is one of the connections' pages (Add a connection, a sign-in's answer). */
function connectionPageOf(raw: Record<string, unknown>): boolean {
  return !!(raw.connection || raw.connected || raw.connect_error);
}

/**
 * The connections' own pages (settings-groups.md): Add a connection and each connection's page. Without one it is the
 * Overview's old address, which opens Connections (or Servers, for Add a server) (servers-connections-places.md).
 */
const connectionsRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'connections',
  beforeLoad: ({ location }) => {
    const raw = location.search as Record<string, unknown>;
    if (!connectionPageOf(raw)) throw redirect({ href: overviewGoneHref(raw), replace: true });
  },
  component: withScreens([ConnectionsPages], function ConnectionsRoute() {
    const burrow = useOpenBurrow();
    const raw = useLocation({ select: (l) => l.search as Record<string, unknown> });
    return (
      <ConnectionsPages burrow={burrow} search={validateSettingsSearch({ ...raw, tab: 'connections' })} />
    );
  }),
});

/**
 * Servers and Connections, places of their own (servers-connections-places.md): `/servers` and `/connected`
 * (`/connections` holds the connections' own pages). A wide window opens the page looked at last there; a narrow one
 * shows the list.
 */
const serversRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'servers',
  component: withScreens([PlaceScreen, ThingScreen], function ServersRoute() {
    const burrow = useOpenBurrow();
    return <PlaceScreen burrow={burrow} place="servers" />;
  }),
});

/** Open to the internet and Security, pages of the Servers place. */
const internetRoute = createRoute({ getParentRoute: () => burrowRoute, ...internetPage });
const securityRoute = createRoute({ getParentRoute: () => burrowRoute, ...securityPage });

const connectedRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'connected',
  component: withScreens([PlaceScreen, ThingScreen], function ConnectedRoute() {
    const burrow = useOpenBurrow();
    return <PlaceScreen burrow={burrow} place="connections" />;
  }),
});

/** The Dashboard's address, in older messages and bookmarks: where the Overview's goes. */
const dashboardRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'dashboard',
  beforeLoad: ({ location }) => {
    throw redirect({ href: overviewGoneHref(location.search as Record<string, unknown>), replace: true });
  },
  component: () => null,
});

/**
 * A message's own link in a room of threads (`/chat#msg_…`, what Copy link makes for a first message, and older
 * notifications): every first message there is a thread, so its thread opens. A reply's link names its thread already.
 */
function messageOpensThread({ location }: { location: ParsedLocation }): void {
  const message = MessageId.safeParse(location.hash).data;
  if (!message || (location.search as RoomSearch).thread) return;
  const { pathname, searchStr } = location;
  const query = `${searchStr ? `${searchStr}&` : '?'}thread=${encodeURIComponent(message)}`;
  throw redirect({ href: `${pathname}${query}`, replace: true });
}

/** Chat (CHT-01, CHT-02; AP-2404): the person's room with their assistant, every question a thread beside it. */
const chatRoomRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'chat',
  validateSearch: validateRoomSearch,
  beforeLoad: messageOpensThread,
  component: withScreens([ChatRoomScreen], function ChatRoomRoute() {
    const burrow = useOpenBurrow();
    return <ChatRoomScreen key="chat" burrow={burrow} room="chat" />;
  }),
});

/**
 * Code's old address, in older messages, pushes and bookmarks: software work is in Chat, so its thread and its Settled
 * open there (`?thread=`, `?settled=1` kept).
 */
const codeRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'code',
  beforeLoad: ({ location }) => {
    throw redirect({ href: `/chat${location.searchStr}`, replace: true });
  },
  component: () => null,
});

/** The Feedback room (CHT-03; AP-2410): website reports and assessing automations, each a thread. */
const feedbackRoomRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'feedback',
  validateSearch: validateRoomSearch,
  beforeLoad: messageOpensThread,
  component: withScreens([ChatRoomScreen], function FeedbackRoomRoute() {
    const burrow = useOpenBurrow();
    return <ChatRoomScreen key="feedback" burrow={burrow} room="feedback" />;
  }),
});

/**
 * A chat address (`/chats`, `/chats/<id>`, `/chats/new`; CHT-21, AP-2403), what every `chat` link names: a channel's id
 * opens that channel at its thread and message, the Feedback room's id `/feedback`, anything else `/chat`; a member
 * only ever lands in the channels. A `?thread=` and a `#msg_…` stay with it.
 */
async function chatsRedirect(
  context: RouterContext & { burrow: string; member: boolean },
  id: string | null,
  thread: unknown,
  hash: string,
  approval?: number,
): Promise<void> {
  await loadBootstrap(context, context.burrow);
  const { services } = context;
  const params = { params: { burrow: context.burrow }, query: {} };
  const channelsQuery = { ...services.queries.endpoint(api.channels.list, params), retry: false };
  let channels = id ? await services.queryClient.ensureQueryData(channelsQuery).catch(() => null) : null;
  // A member's session has no `chats.list`: the owner's rooms aren't theirs to open.
  const list =
    id && !context.member
      ? await services.queryClient.ensureQueryData(services.queries.chats.list(params)).catch(() => null)
      : null;
  const rooms = chatRoomsOf(list?.chats);
  // A channel made a moment ago (a push for it) isn't in a list read just before: read it again, even if still fresh.
  if (chatLinkUnknown({ rooms, channels: channels?.channels, id }))
    channels = await services.queryClient
      .fetchQuery({ ...channelsQuery, staleTime: 0 })
      .catch(() => channels);
  const message = hash.replace(/^#/, '');
  const target = chatLinkTarget({
    rooms,
    channels: channels?.channels ?? null,
    member: context.member,
    id,
    thread: typeof thread === 'string' && thread ? thread : null,
    message: message.startsWith('msg_') ? message : null,
  });
  const href = chatLinkPath(target);
  throw redirect({ href: approval ? `${href.split(/[?#]/)[0]}?approval=${approval}` : href, replace: true });
}

const validateInboxSearch = (raw: Record<string, unknown>): { item?: string } =>
  typeof raw.item === 'string' && raw.item ? { item: raw.item } : {};

/**
 * The Inbox (inbox.md IBX-01; needs-you-list.md NYL-01, NYL-05): the one list of what needs the person, in its groups;
 * `?item=` marks one (a push, a link). The sidebar's Inbox row opens it.
 */
const inboxRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'inbox',
  validateSearch: validateInboxSearch,
  component: withScreens([NeedsYouScreen], function InboxRoute() {
    const burrow = useOpenBurrow();
    return <NeedsYouScreen burrow={burrow} />;
  }),
});

/**
 * The Inbox's older addresses: Needs you's (`NEEDS_YOU_HREF`, which pushes, links and older phones still name) and
 * Watch's (ONE-07), with the item they name.
 */
const needsYouRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'needs-you',
  beforeLoad: ({ location }) => {
    throw redirect({ href: `${INBOX_PATH}${location.searchStr}`, replace: true });
  },
  component: () => null,
});

const watchRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'watch',
  beforeLoad: ({ location }) => {
    throw redirect({ href: `${INBOX_PATH}${location.searchStr}`, replace: true });
  },
  component: () => null,
});

/** Everything Whombat did (ONE-08; AP-1263): Done recently's whole list, with Undo. */
const doneRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'done',
  component: withScreens([DoneScreen], function DoneRoute() {
    const burrow = useOpenBurrow();
    return <DoneScreen burrow={burrow} />;
  }),
});

/** What's protected (backup-trust.md): what holds data, where its copies are, and the restore tests. */
const protectedRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'protected',
  component: withScreens([ProtectedScreen], function ProtectedRoute() {
    const burrow = useOpenBurrow();
    return <ProtectedScreen burrow={burrow} />;
  }),
});

/** The old list of every chat (HR-21; home-redesign.md AP-2215): Chat. */
const chatsRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'chats',
  beforeLoad: ({ context }) => chatsRedirect(context, null, null, ''),
  component: () => null,
});

/** An old task chat (ONE-06; AP-1260), `new` too: Chat or Feedback (AP-2403). */
const chatRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'chats/$id',
  params: {
    parse: (p) => {
      if (p.id !== 'new' && !/^cnv_[A-Za-z0-9_-]{1,76}$/.test(p.id)) throw notFound();
      return { id: p.id };
    },
    stringify: (p) => ({ id: p.id }),
  },
  validateSearch: validateConversationSearch,
  beforeLoad: ({ context, params, search, location }) =>
    chatsRedirect(
      context,
      params.id === 'new' ? null : params.id,
      search.thread,
      location.hash,
      search.approval,
    ),
  component: () => null,
});

/**
 * A server, connection or device (AP-1258); the things screens are stream WT's (`features/things`). `/things/servers`
 * is the Servers list's old address: it goes there with its query (Add a server and its fields), except the view of
 * every guest (`?view=guests`).
 */
const thingRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'things/$thing',
  beforeLoad: ({ params, location }) => {
    const search = location.search as Record<string, unknown>;
    if (params.thing === 'servers' && search.view !== 'guests')
      throw redirect({ href: overviewGoneHref({ ...search, tab: 'servers' }), replace: true });
  },
  component: withScreens([ThingScreen], function ThingRoute() {
    const burrow = useOpenBurrow();
    const { thing } = thingRoute.useParams();
    // Not keyed by the thing: the place's list beside the page stays as it is (its scroll, focus) while a row is
    // picked; each page is keyed inside.
    return <ThingScreen burrow={burrow} thing={thing} />;
  }),
});

/**
 * Skills was a page of its own before it was Settings': old links, bookmarks and the phone's text open Settings →
 * Skills and prompts, anchor kept.
 */
const skillsRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'skills',
  beforeLoad: ({ location }) => {
    throw redirect({
      to: '/settings',
      search: { tab: 'skills' },
      hash: location.hash,
      replace: true,
    } as never);
  },
});

const prRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'pr/$number',
  params: {
    parse: (p) => ({ number: parseNumberParam(p.number) }),
    stringify: (p) => ({ number: String(p.number) }),
  },
  validateSearch: validateBranchSearch,
  component: withScreens([BranchRoomScreen], function PrRoute() {
    const burrow = useOpenBurrow();
    const { number } = prRoute.useParams();
    const { repo, tab, thread, file } = prRoute.useSearch();
    const updateSearch = useSearchUpdate();
    return (
      <BranchRoomScreen
        key={`${repo ?? ''}#${number}`}
        burrow={burrow}
        number={number}
        repo={repo}
        tab={tab ?? 'conversation'}
        file={file}
        threadId={thread}
        onTabChange={(next) =>
          updateSearch((s) => ({ ...s, tab: next === 'files' ? 'files' : undefined, file: undefined }), {
            replace: true,
          })
        }
      />
    );
  }),
});

const runRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'runs/$number',
  params: {
    parse: (p) => ({ number: parseNumberParam(p.number) }),
    stringify: (p) => ({ number: String(p.number) }),
  },
  component: withScreens([RunScreen], function RunRoute() {
    const burrow = useOpenBurrow();
    const { number } = runRoute.useParams();
    return <RunScreen key={number} burrow={burrow} number={number} />;
  }),
});

/**
 * The Work view's old addresses (work-removal.md AP-851): there is no Work view any more, so `/work` opens the Inbox
 * (`?section=needs_you` its Needs you) and `/work/deploys` opens Deploys, replacing the address. Links in old messages,
 * emails and pushes, and the servers' `{ type: 'work' }` links, keep working (`workPath`, shared with the phone).
 */
const workRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'work',
  beforeLoad: ({ location }) => {
    throw redirect({ href: workPath((location.search as Record<string, unknown>).section), replace: true });
  },
});

const workDeploysRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'work/deploys',
  beforeLoad: () => {
    throw redirect({ href: workPath('deploys'), replace: true });
  },
});

/** Deploys (work-removal.md AP-850; web-efficiency.md WE-17): what runs where, and every recorded deploy. */
const deploysRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'deploys',
  component: withScreens([DeploysScreen], function DeploysRoute() {
    const burrow = useOpenBurrow();
    return <DeploysScreen burrow={burrow} />;
  }),
});

/** What's new as a page (`/settings/whats-new`), for links; the app's own buttons open it over the page (`?whatsNew=1`). */
const whatsNewRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'settings/whats-new',
  component: withScreens([WhatsNewScreen], function WhatsNewRoute() {
    return <WhatsNewScreen />;
  }),
});

/**
 * The agent's own address (`AgentLink`, `/settings/agent`): Settings → the assistant's page; an older part (`?part=`)
 * lands where it is now, a key row (`?key=`, a skill's “Turn on …”) kept on What it may do.
 */
const settingsAgentRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'settings/agent',
  beforeLoad: ({ location }) => {
    const search = location.search as Record<string, unknown>;
    // Its parts land where they are now, as the older Settings → Agent addresses do.
    const next = settingsRedirect(
      validateSettingsSearch({ tab: 'agent', part: search.part, key: search.key }),
    ) ?? { to: '/settings', search: { tab: 'assistant' } };
    throw redirect({ to: next.to, search: next.search, hash: next.hash, replace: true } as never);
  },
});

const canvasesRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'canvases',
  component: withScreens([CanvasesScreen], function CanvasesRoute() {
    const burrow = useOpenBurrow();
    return <CanvasesScreen burrow={burrow} />;
  }),
});

const canvasRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'canvases/$slug',
  component: withScreens([CanvasScreen], function CanvasRoute() {
    const burrow = useOpenBurrow();
    const { slug } = canvasRoute.useParams();
    return <CanvasScreen key={slug} burrow={burrow} slug={slug} />;
  }),
});

const logRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'log',
  validateSearch: validateLogSearch,
  component: withScreens([AuditLogScreen], function LogRoute() {
    const burrow = useOpenBurrow();
    const search = logRoute.useSearch();
    const updateSearch = useSearchUpdate();
    return (
      <AuditLogScreen
        burrow={burrow}
        actor={search.actor ?? 'everyone'}
        kind={search.kind ?? 'all'}
        who={search.who}
        open={search.open}
        onChange={(next) =>
          updateSearch(
            (s) =>
              validateLogSearch({
                ...s,
                ...next,
              }) as Record<string, unknown>,
            { replace: !('who' in next) },
          )
        }
      />
    );
  }),
});

const settingsRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'settings',
  validateSearch: validateSettingsSearch,
  // Older Settings addresses (the server's links, older apps, bookmarks) open the page their setting is on now, in
  // place of the old entry; what left Settings (the Vault, Connections' pages) opens its own place.
  beforeLoad: ({ search, location }) => {
    const next = settingsRedirect(search, location.hash);
    if (next) throw redirect({ to: next.to, search: next.search, hash: next.hash, replace: true } as never);
  },
  component: withScreens([SettingsScreen], function SettingsRoute() {
    const burrow = useOpenBurrow();
    const search = settingsRoute.useSearch();
    const navigate = useNavigate();
    const updateSearch = useSearchUpdate();
    return (
      <SettingsScreen
        burrow={burrow}
        page={currentSettingsPage(search.tab)}
        usage={isUsageAddress(search)}
        part={search.part}
        agentKey={search.key}
        screen={search.screen}
        // Screens' parts: the address is replaced.
        onScreenPartChange={(next) =>
          void updateSearch((s) => ({ ...s, part: next === 'shows' || next === 'bar' ? undefined : next }), {
            replace: true,
          })
        }
        // A screen's page is a step the browser's Back undoes; the editor a page of its own.
        onScreenChange={(next) => void updateSearch((s) => ({ ...s, screen: next, part: undefined }))}
        onEditLayout={(next) =>
          void navigate({ to: '/settings/screens/$id/layout', params: { id: next } } as never)
        }
      />
    );
  }),
});

/**
 * Settings → Screens → a screen → *Edit layout* (Whombat desk-display.md DK-143; desk-display-web.md AP-5950): the
 * editor, a page of its own; *‹ Screens* goes back to the list.
 */
const screenLayoutRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'settings/screens/$id/layout',
  params: {
    parse: (p) => {
      if (!/^(box|out_[a-z0-9-]{1,40}|scr_[A-Za-z0-9_-]{8,40})$/.test(p.id)) throw notFound();
      return { id: p.id };
    },
    stringify: (p) => ({ id: p.id }),
  },
  component: withScreens([ScreenEditorPage], function ScreenLayoutRoute() {
    const burrow = useOpenBurrow();
    const { id } = screenLayoutRoute.useParams();
    const navigate = useNavigate();
    return (
      <ScreenEditorPage
        key={id}
        burrow={burrow}
        id={id}
        onBack={() => void navigate({ to: '/settings', search: { tab: 'screens' } } as never)}
      />
    );
  }),
});

/** Settings → Connections → Website feedback's pages (AP-400, SS-05): New integration in steps, and an integration's own page. */
const feedbackNewRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'settings/feedback/new',
  validateSearch: validateFeedbackNewSearch,
  component: withScreens([FeedbackNewIntegrationPage], function FeedbackNewRoute() {
    const burrow = useOpenBurrow();
    const { step } = feedbackNewRoute.useSearch();
    const updateSearch = useSearchUpdate();
    return (
      <FeedbackNewIntegrationPage
        burrow={burrow}
        step={step ?? 'site'}
        onStepChange={(next, options) =>
          updateSearch((s) => ({ ...s, step: next === 'site' ? undefined : next }), options)
        }
      />
    );
  }),
});

const feedbackIntegrationRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'settings/feedback/$id',
  params: {
    parse: (p) => {
      if (!/^fbi_[A-Za-z0-9_-]{1,76}$/.test(p.id)) throw notFound();
      return { id: p.id };
    },
    stringify: (p) => ({ id: p.id }),
  },
  validateSearch: validateFeedbackIntegrationSearch,
  component: withScreens([FeedbackIntegrationPage], function FeedbackIntegrationRoute() {
    const burrow = useOpenBurrow();
    const { id } = feedbackIntegrationRoute.useParams();
    const { step } = feedbackIntegrationRoute.useSearch();
    return <FeedbackIntegrationPage key={id} burrow={burrow} id={id} setup={step === 'install'} />;
  }),
});

const searchRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'search',
  validateSearch: validateSearchSearch,
  component: withScreens([SearchScreen], function SearchRoute() {
    const burrow = useOpenBurrow();
    const { q, type, from, in: inId, after, before } = searchRoute.useSearch();
    const updateSearch = useSearchUpdate();
    return (
      <SearchScreen
        burrow={burrow}
        q={q ?? ''}
        type={type ?? 'all'}
        filters={{ from, in: inId, after, before }}
        onChange={(next) =>
          updateSearch((s) => validateSearchSearch({ ...s, ...next }) as Record<string, unknown>, {
            replace: true,
          })
        }
      />
    );
  }),
});

/** The Vault (docs/decisions/vault.md; a page of its own since AP-671). */
const vaultRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'vault',
  validateSearch: validateVaultSearch,
  component: withScreens([VaultScreen], function VaultRoute() {
    const burrow = useOpenBurrow();
    const { entry, add } = vaultRoute.useSearch();
    const updateSearch = useSearchUpdate();
    return (
      <VaultScreen
        burrow={burrow}
        entry={entry}
        onEntryChange={(next) => updateSearch((s) => ({ ...s, entry: next }), { replace: true })}
        adding={!!add}
        onAddingChange={(open) =>
          updateSearch((s) => ({ ...s, add: open ? 1 : undefined }), { replace: true })
        }
      />
    );
  }),
});

/**
 * Screens in the app (Whombat desk-display.md DK-217; desk-display-web.md AP-10150…): the Whombat's screens as they
 * show now, the box's own first; a screen's own at `/screens/<id>`. Off, it opens Settings → Screens.
 */
const screensRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'screens',
  component: withScreens([ScreensPage], function ScreensRoute() {
    const burrow = useOpenBurrow();
    return <ScreensPage burrow={burrow} />;
  }),
});

const screenRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'screens/$id',
  params: {
    parse: (p) => {
      if (!/^(box|out_[a-z0-9-]{1,40}|scr_[A-Za-z0-9_-]{8,40})$/.test(p.id)) throw notFound();
      return { id: p.id };
    },
    stringify: (p) => ({ id: p.id }),
  },
  component: withScreens([ScreensPage], function ScreenRoute() {
    const burrow = useOpenBurrow();
    const { id } = screenRoute.useParams();
    return <ScreensPage burrow={burrow} screen={id} />;
  }),
});

/**
 * The Projects place's old addresses (`/projects`, a project's page and its settings), in older pushes and bookmarks: the
 * place is gone and software work is in Chat, so they open Chat.
 */
const projectsRetiredRoutes = ['projects', 'projects/$id', 'projects/$id/settings'].map((path) =>
  createRoute({
    getParentRoute: () => burrowRoute,
    path,
    beforeLoad: () => {
      throw redirect({ href: '/chat', replace: true });
    },
    component: () => null,
  }),
);

/** Files (docs/decisions/files-space.md AP-773, AP-774): the Chat's files, then another conversation's. */
const filesRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'files',
  validateSearch: validateFilesSearch,
  component: withScreens([FilesScreen], function FilesRoute() {
    const burrow = useOpenBurrow();
    const { folder } = filesRoute.useSearch();
    return <FilesScreen burrow={burrow} folder={folder ?? ''} />;
  }),
});

const filesDmRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'files/dm/$room',
  validateSearch: validateFilesSearch,
  component: withScreens([FilesSpaceScreen], function FilesDmRoute() {
    const burrow = useOpenBurrow();
    const { room } = filesDmRoute.useParams();
    const { folder } = filesDmRoute.useSearch();
    // The person's Chat or Feedback room (FilesPlace `dm`); any other name is not here.
    const place = room === 'chat' || room === 'feedback' ? ({ type: 'dm', room } as const) : null;
    return <FilesSpaceScreen key={room} burrow={burrow} place={place} folder={folder ?? ''} />;
  }),
});

const filesDirectRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'files/direct/$id',
  validateSearch: validateFilesSearch,
  component: withScreens([FilesSpaceScreen], function FilesDirectRoute() {
    const burrow = useOpenBurrow();
    const { id } = filesDirectRoute.useParams();
    const { folder } = filesDirectRoute.useSearch();
    return <FilesSpaceScreen key={id} burrow={burrow} place={{ type: 'direct', id }} folder={folder ?? ''} />;
  }),
});

const filesPrRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'files/pr/$number',
  params: {
    parse: (p) => ({ number: parseNumberParam(p.number) }),
    stringify: (p) => ({ number: String(p.number) }),
  },
  validateSearch: validateFilesSearch,
  component: withScreens([FilesSpaceScreen], function FilesPrRoute() {
    const burrow = useOpenBurrow();
    const { number } = filesPrRoute.useParams();
    const { folder, repo } = filesPrRoute.useSearch();
    return (
      <FilesSpaceScreen
        key={`${repo ?? ''}#${number}`}
        burrow={burrow}
        place={repo ? { type: 'pr', number, repo } : { type: 'pr', number }}
        folder={folder ?? ''}
      />
    );
  }),
});

// Finance's documents in Files: the businesses, then a business's years, a year's folders and a folder's documents.
const filesFinancePage = withScreens([FinanceFilesScreen], function FilesFinancePage() {
  const burrow = useOpenBurrow();
  const { business, year, folder } = useParams({ strict: false }) as {
    business?: string;
    year?: string;
    folder?: string;
  };
  const parts = [business, year, folder].filter((p): p is string => !!p);
  return <FinanceFilesScreen burrow={burrow} parts={parts} />;
});

const filesFinanceRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'files/finance',
  component: filesFinancePage,
});

const filesFinanceBusinessRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'files/finance/$business',
  component: filesFinancePage,
});

const filesFinanceYearRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'files/finance/$business/$year',
  component: filesFinancePage,
});

const filesFinanceFolderRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'files/finance/$business/$year/$folder',
  component: filesFinancePage,
});

// Supervised automations (docs/decisions/automation-chat.md): the overview, one automation, a run.
const automationsRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'automations',
  validateSearch: validateAutomationsSearch,
  component: withScreens([AutomationsScreen], function AutomationsRoute() {
    const burrow = useOpenBurrow();
    const search = automationsRoute.useSearch();
    const updateSearch = useSearchUpdate();
    return (
      <AutomationsScreen
        burrow={burrow}
        asking={!!search.new}
        onAsked={() => updateSearch((s) => ({ ...s, new: undefined }), { replace: true })}
      />
    );
  }),
});

const automationRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'automations/$id',
  component: withScreens([AutomationScreen], function AutomationRoute() {
    const burrow = useOpenBurrow();
    const { id } = automationRoute.useParams();
    return <AutomationScreen key={id} burrow={burrow} id={id} />;
  }),
});

const automationRunRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'automation-runs/$number',
  params: {
    parse: (p) => ({ number: parseNumberParam(p.number) }),
    stringify: (p) => ({ number: String(p.number) }),
  },
  component: withScreens([AutomationRunScreen], function AutomationRunRoute() {
    const burrow = useOpenBurrow();
    const { number } = automationRunRoute.useParams();
    return <AutomationRunScreen key={number} burrow={burrow} number={number} />;
  }),
});

// Finance (Whombat finance.md): the overview, a tab, one document's dossier. Only the owner gets anything from the box;
// the screen says so to anyone else.
function FinancePage({ tab, dossierId, review }: { tab: FinanceView; dossierId?: string; review?: boolean }) {
  const burrow = useOpenBurrow();
  const search = useSearch({ strict: false }) as FinanceSearch;
  const updateSearch = useSearchUpdate();
  return (
    <FinanceScreen
      burrow={burrow}
      tab={tab}
      dossierId={dossierId}
      review={review}
      search={search}
      onSearch={(next) => updateSearch(() => ({ ...next }), { replace: true })}
    />
  );
}

const financeRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'finance',
  validateSearch: validateFinanceSearch,
  component: withScreens([FinanceScreen], function FinanceRoute() {
    return <FinancePage tab="overview" />;
  }),
});

const financeTabRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'finance/$tab',
  validateSearch: validateFinanceSearch,
  beforeLoad: ({ params, search }) => guardFinanceTab(params.tab, search as FinanceSearch),
  component: withScreens([FinanceScreen], function FinanceTabRoute() {
    const { tab } = financeTabRoute.useParams();
    return <FinancePage tab={tab as FinanceView} />;
  }),
});

// To do one card at a time: under To do, keeping the business picker.
const financeTodoReviewRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'finance/todo/review',
  validateSearch: validateFinanceSearch,
  component: withScreens([FinanceScreen], function FinanceTodoReviewRoute() {
    return <FinancePage tab="todo" review />;
  }),
});

const financeDossierRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'finance/documents/$dossierId',
  validateSearch: validateFinanceSearch,
  component: withScreens([FinanceScreen], function FinanceDossierRoute() {
    const { dossierId } = financeDossierRoute.useParams();
    return <FinancePage key={dossierId} tab="documents" dossierId={dossierId} />;
  }),
});

// Retired burrow-level `/home` addresses open the Inbox (shared Home boxes live at `/homebox/<key>`).
const homeRetiredRoutes = [
  'home',
  'home/$tab',
  'home/rooms/$room',
  'home/devices/$device',
  'home/bring-in',
  'home/compare/setup',
].map((path) =>
  createRoute({
    getParentRoute: () => burrowRoute,
    path,
    beforeLoad: () => {
      throw redirect({ href: INBOX_PATH, replace: true });
    },
    component: () => null,
  }),
);
// A shared Home box's pages: beside the Whombat's, with a frame of their own.
const homeBoxPageRoutes = homeBoxRoutes(() => rootRoute);
// An invite link to a Home box, opened on the web.
const homeJoinPageRoute = homeJoinRoute(() => rootRoute);

/**
 * Whombat House's old addresses (`/house`, `/house/setup`, a room's `?room=`): House is gone, and its old links and
 * bookmarks open the Inbox.
 */
const houseRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'house',
  beforeLoad: () => {
    throw redirect({ href: INBOX_PATH, replace: true });
  },
  component: () => null,
});

const houseSetupRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'house/setup',
  beforeLoad: () => {
    throw redirect({ href: INBOX_PATH, replace: true });
  },
  component: () => null,
});

// Reports to the Whombat Team (Whombat team-reports.md): the list, a new report, one report.
const teamReportsRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'reports',
  validateSearch: validateTeamReportFormSearch,
  // The assistant's draft may be linked here (`?draft=`): it opens in the form.
  beforeLoad: ({ search }) => {
    if (search.draft) throw redirect({ to: '/reports/new', search: { draft: search.draft }, replace: true });
  },
  component: withScreens([TeamReportsScreen], function TeamReportsRoute() {
    const burrow = useOpenBurrow();
    return <TeamReportsScreen burrow={burrow} />;
  }),
});

const newTeamReportRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'reports/new',
  validateSearch: validateTeamReportFormSearch,
  component: withScreens([NewTeamReportScreen], function NewTeamReportRoute() {
    const burrow = useOpenBurrow();
    const { draft } = newTeamReportRoute.useSearch();
    return <NewTeamReportScreen key={draft ?? ''} burrow={burrow} draftId={draft} />;
  }),
});

const teamReportRoute = createRoute({
  getParentRoute: () => burrowRoute,
  path: 'reports/$reportId',
  validateSearch: validateTeamReportSearch,
  beforeLoad: ({ params }) => {
    if (!isTeamReportId(params.reportId)) throw notFound();
  },
  component: withScreens([TeamReportScreen], function TeamReportRoute() {
    const burrow = useOpenBurrow();
    const { reportId } = teamReportRoute.useParams();
    const { sent } = teamReportRoute.useSearch();
    return <TeamReportScreen key={reportId} burrow={burrow} reportId={reportId} sent={sent === 1} />;
  }),
});

export const routeTree = rootRoute.addChildren([
  onboardingRoute,
  connectAiRoute,
  mobileRoute,
  brandRoute,
  useAsScreenRoute,
  homeBoxPageRoutes,
  homeJoinPageRoute,
  burrowRoute.addChildren([
    burrowIndexRoute,
    channelsRoute,
    channelRoute,
    connectionsRoute,
    serversRoute,
    internetRoute,
    securityRoute,
    connectedRoute,
    dashboardRoute,
    chatRoomRoute,
    codeRoute,
    feedbackRoomRoute,
    needsYouRoute,
    watchRoute,
    doneRoute,
    protectedRoute,
    chatsRoute,
    chatRoute,
    thingRoute,
    skillsRoute,
    prRoute,
    runRoute,
    workRoute,
    workDeploysRoute,
    inboxRoute,
    deploysRoute,
    whatsNewRoute,
    settingsAgentRoute,
    canvasesRoute,
    canvasRoute,
    logRoute,
    searchRoute,
    settingsRoute,
    screenLayoutRoute,
    feedbackNewRoute,
    feedbackIntegrationRoute,
    automationsRoute,
    automationRoute,
    automationRunRoute,
    financeRoute,
    financeTabRoute,
    financeTodoReviewRoute,
    financeDossierRoute,
    ...homeRetiredRoutes,
    houseRoute,
    houseSetupRoute,
    vaultRoute,
    screensRoute,
    screenRoute,
    ...projectsRetiredRoutes,
    filesRoute,
    filesDmRoute,
    filesDirectRoute,
    filesPrRoute,
    filesFinanceRoute,
    filesFinanceBusinessRoute,
    filesFinanceYearRoute,
    filesFinanceFolderRoute,
    teamReportsRoute,
    newTeamReportRoute,
    teamReportRoute,
  ]),
  oldFormRoute,
]);

export interface CreateAppRouterOptions {
  services: AppServices;
  /** Memory history in tests and Storybook; browser history by default. */
  history?: RouterHistory;
}

export function createAppRouter({ services, history }: CreateAppRouterOptions) {
  return createRouter({
    routeTree,
    context: { services },
    ...(history && { history }),
    defaultPreload: 'intent',
    // Route data comes from the TanStack Query cache; the router should not cache loaders itself.
    defaultPreloadStaleTime: 0,
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}
