/**
 * Fixture pages of the biz-support group: Freshdesk and Freshservice, their Summary in slots as the server builds it
 * (`apps/server/src/things/kinds/business/freshworks-*.ts`). Each entry shows in the web's and the phone's fixture
 * mode at `/things/<thing>` and in the sidebar; its shape and an example are in `types.ts`.
 */
import type {
  NoticeNature,
  ThingLine,
  ThingPage,
  ThingPageButton,
  ThingPageItem,
  ThingPageNotice,
  ThingPagePanel,
} from '@whombat/core/domain';
import type { FixtureService, FixtureServiceCtx, FixtureServicePage } from './types.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LOOK_ONLY = 'Look only: changes are off for this connection.';
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The page's head, as the server sends it for a cloud service (no machine). */
function head(
  ctx: FixtureServiceCtx,
  p: {
    id: `connection:${string}`;
    catalogId: string;
    name: string;
    status: ThingPage['status'];
    badge: string;
    facts: ThingLine[];
    address: string;
    open: string;
    verdict: string;
    panels: ThingPagePanel[];
  },
): ThingPage {
  return {
    id: p.id,
    kind: 'connection',
    connectionId: p.id.slice('connection:'.length) as ThingPage['connectionId'],
    catalogId: p.catalogId,
    name: p.name,
    icon: p.catalogId,
    status: p.status,
    badge: p.badge,
    facts: p.facts,
    address: p.address,
    open: { label: `Open ${p.name}`, url: p.open },
    runsOn: null,
    settings: true,
    actions: [],
    readAt: ctx.ago(4_000),
    verdict: p.verdict,
    tabs: [{ key: 'overview', label: 'Summary', panels: p.panels }],
  };
}

const strong = (b: string, rest: string): ThingLine => [{ text: b, strong: true }, { text: rest }];

/** A button as the page offers it: refused on Look only. */
const buttonOf =
  (ctx: FixtureServiceCtx) =>
  (b: Omit<ThingPageButton, 'allowed'>): ThingPageButton =>
    ctx.lookOnly ? { ...b, allowed: false, reason: LOOK_ONLY } : { ...b, allowed: true };

/** A Worth a look line with its kind and check; Ignore only for who may quiet it. */
const notice = (
  ctx: FixtureServiceCtx,
  n: ThingPageNotice,
  nature: NoticeNature,
  check: string,
  words: string,
): ThingPageNotice => ({
  ...n,
  nature,
  check,
  ...(ctx.lookOnly ? {} : { ignore: { lifts: 'fixed' as const, words } }),
});

const strip = (items: ThingPageNotice[]): ThingPagePanel[] =>
  items.length ? [{ kind: 'notices', id: 'worth', place: 'top', title: 'Worth a look', items }] : [];

/** The last 7 days' timestamps and words, today last. */
function week(ctx: FixtureServiceCtx): { timestamps: string[]; labels: string[] } {
  const days = Array.from({ length: 7 }, (_, i) => new Date(ctx.now() - (6 - i) * DAY));
  return {
    timestamps: days.map((d) => d.toISOString()),
    labels: days.map((d, i) => (i === 6 ? 'Today' : (WEEKDAYS[d.getDay()] ?? ''))),
  };
}

/** Trend: new tickets per day this week with the change on the week before. */
function newTickets(ctx: FixtureServiceCtx, values: number[], change: string): ThingPagePanel {
  const total = values.reduce((a, b) => a + b, 0);
  return {
    kind: 'chart',
    id: 'week',
    place: 'chart',
    span: 1,
    title: 'This week',
    meta: 'New tickets per day',
    style: 'bars',
    ...week(ctx),
    series: [{ key: 'values', label: 'New tickets', values, color: 'blue' }],
    figure: { value: String(total), rest: 'new tickets this week' },
    stats: [[{ text: change, strong: true }, { text: ' on last week' }]],
    axis: { min: 0 },
  };
}

/** A line of Inventory: its count large on the right with what changed under it. */
const count = (p: {
  id: string;
  title: string;
  icon?: ThingPageItem['icon'];
  detail?: string;
  value: string;
  note?: string;
  noteTone?: 'ok' | 'warn' | 'bad';
  tone?: ThingPageItem['tone'];
  url?: string;
}): ThingPageItem => ({
  id: p.id,
  title: p.title,
  ...(p.icon ? { icon: p.icon } : {}),
  ...(p.detail ? { detail: p.detail } : {}),
  ...(p.tone ? { tone: p.tone } : {}),
  right: p.value,
  figure: {
    value: p.value,
    ...(p.note ? { note: p.note } : {}),
    ...(p.noteTone ? { tone: p.noteTone } : {}),
  },
  ...(p.url ? { url: p.url } : {}),
});

/** A ticket that needs someone, as Live words it. */
interface Needing {
  id: string;
  subject: string;
  who: string;
  /** Freshservice's kind of ticket. */
  type?: string;
  major?: boolean;
  urgent?: boolean;
  high?: boolean;
  /** “Overdue by 18 h”, “First reply 2 h late”. */
  late?: string;
  overdue?: boolean;
  /** “Open 19 h” when nothing is late. */
  open?: string;
  nobody?: boolean;
}

/** What still needs someone once `taken` were taken here: a ticket only nobody was on drops off. */
function stillNeeding(tickets: readonly Needing[], taken: ReadonlySet<string>): Needing[] {
  return tickets
    .map((t) => (taken.has(t.id) ? { ...t, nobody: false } : t))
    .filter((t) => t.major || t.urgent || t.high || t.late || t.nobody);
}

/** Live's row of a ticket, with Take it while nobody is on it. */
function ticketRow(
  base: string,
  t: Needing,
  button: (b: Omit<ThingPageButton, 'allowed'>) => ThingPageButton,
): ThingPageItem {
  return {
    id: `ticket-${t.id}`,
    title: t.subject,
    detail: [
      t.who,
      t.type ?? null,
      t.urgent ? 'Urgent' : t.high ? 'High' : null,
      t.late ?? t.open ?? null,
      t.nobody ? 'Nobody on it' : null,
    ]
      .filter(Boolean)
      .join(' · '),
    icon: t.major || t.urgent ? 'warn' : t.late ? 'clock' : 'log',
    ...(t.major ? { tone: 'bad' as const } : t.urgent || t.late ? { tone: 'warn' as const } : {}),
    url: `${base}/a/tickets/${t.id}`,
    ...(t.nobody ? { actions: [button({ action: 'take', target: t.id, label: 'Take it' })] } : {}),
  };
}

/** Take it: gives a ticket Live offers to the key's agent. */
function take(
  name: string,
  tickets: readonly Needing[],
  taken: Set<string>,
): NonNullable<FixtureService['action']> {
  return ({ action, target }) => {
    if (action !== 'take' || typeof target !== 'string' || taken.has(target)) return null;
    if (!tickets.some((t) => t.id === target && t.nobody)) return null;
    taken.add(target);
    return { message: `It’s yours now in ${name}.`, recorded: true };
  };
}

/* Freshdesk ---------------------------------------------------------------------------------------------------------- */

const FRESHDESK = 'https://example.freshdesk.com';

const DESK_TICKETS: Needing[] = [
  {
    id: '1041',
    subject: 'Webshop checkout fails',
    who: 'Sara Mulder',
    urgent: true,
    late: 'First reply 2 h late',
    nobody: true,
  },
  {
    id: '1030',
    subject: 'Refund for a broken kettle',
    who: 'Jan Smit',
    late: 'Overdue by 18 h',
    overdue: true,
  },
  {
    id: '1046',
    subject: 'Can’t log in to the customer portal',
    who: 'Lotte Bakker',
    late: 'First reply 30 min late',
  },
  { id: '1044', subject: 'Invoice shows the wrong VAT', who: 'Pieter de Wit', high: true, open: 'Open 19 h' },
  { id: '1038', subject: 'How do I change my address?', who: 'Anna Jansen', open: 'Open 45 h', nobody: true },
];

function freshdesk(ctx: FixtureServiceCtx, taken: ReadonlySet<string>): ThingPage {
  const button = buttonOf(ctx);
  const rows = stillNeeding(DESK_TICKETS, taken);
  const nobody = rows.filter((t) => t.nobody).length;
  const overdue = rows.filter((t) => t.overdue).length;
  return head(ctx, {
    id: 'connection:con_freshdesk',
    catalogId: 'freshdesk',
    name: 'Freshdesk',
    // Its three checks start off, so a new connection shows no Worth a look.
    status: 'ok',
    badge: '12 open',
    facts: [strong('12', ' open tickets'), strong('1', ' overdue')],
    address: 'example.freshdesk.com',
    open: FRESHDESK,
    verdict: `12 tickets are open in Freshdesk: 1 overdue${
      nobody ? ` and ${nobody} with nobody on ${nobody === 1 ? 'it' : 'them'}` : ''
    }.`,
    panels: [
      {
        kind: 'list',
        id: 'needs',
        place: 'chart',
        span: 2,
        title: 'Needs someone',
        meta: [
          `${rows.length} ${rows.length === 1 ? 'ticket' : 'tickets'}`,
          overdue ? `${overdue} overdue` : null,
          nobody ? `${nobody} with nobody on it` : null,
        ]
          .filter(Boolean)
          .join(' · '),
        link: { kind: 'url', label: 'Open Freshdesk', url: FRESHDESK },
        items: rows.map((t) => ticketRow(FRESHDESK, t, button)),
        empty: 'Every open ticket has someone and is on time.',
      },
      {
        kind: 'list',
        id: 'tickets',
        place: 'chart',
        span: 1,
        look: 'counts',
        title: 'Tickets',
        items: [
          count({
            id: 'open',
            title: 'Open',
            icon: 'log',
            detail: 'Waiting for your team',
            value: '12',
            url: FRESHDESK,
          }),
          count({
            id: 'pending',
            title: 'Pending',
            icon: 'clock',
            detail: 'Waiting for the customer',
            value: '4',
            url: FRESHDESK,
          }),
          count({
            id: 'other',
            title: 'Your own statuses',
            icon: 'log',
            detail: 'Waiting on Customer, Waiting on Third Party',
            value: '3',
            url: FRESHDESK,
          }),
          count({
            id: 'unassigned',
            title: 'Nobody on it',
            icon: 'warn',
            detail: 'Open, not given to anyone',
            value: String(nobody),
            ...(nobody ? { tone: 'warn' as const } : {}),
            url: FRESHDESK,
          }),
          count({
            id: 'overdue',
            title: 'Overdue',
            icon: 'clock',
            detail: 'Open past its due time',
            value: '1',
            tone: 'warn',
            url: FRESHDESK,
          }),
          count({
            id: 'new',
            title: 'New',
            icon: 'log',
            detail: 'Last 7 days',
            value: '28',
            note: '+3 today',
            noteTone: 'ok',
            url: FRESHDESK,
          }),
          count({
            id: 'resolved',
            title: 'Resolved',
            icon: 'log',
            detail: 'Last 7 days',
            value: '24',
            url: FRESHDESK,
          }),
        ],
      },
      newTickets(ctx, [4, 6, 5, 2, 1, 7, 3], '+12 %'),
    ],
  });
}

/* Freshservice ------------------------------------------------------------------------------------------------------- */

const FRESHSERVICE = 'https://example.freshservice.com';

const SERVICE_TICKETS: Needing[] = [
  {
    id: '498',
    subject: 'Laptop won’t start',
    who: 'Pieter de Wit',
    type: 'Incident',
    late: 'Overdue by 1 h',
    overdue: true,
    nobody: true,
  },
  {
    id: '495',
    subject: 'VPN drops every hour',
    who: 'Sara Mulder',
    type: 'Incident',
    high: true,
    open: 'Open 3 days',
  },
  {
    id: '490',
    subject: 'New monitor for Noor',
    who: 'Noor de Graaf',
    type: 'Service request',
    open: 'Open 2 days',
    nobody: true,
  },
];

const MAJOR: Needing = {
  id: '501',
  subject: 'Email is down for the whole office',
  who: 'Lotte Bakker',
  type: 'Major incident',
  major: true,
  urgent: true,
  open: 'Open 2 h',
};

function freshservice(ctx: FixtureServiceCtx, taken: ReadonlySet<string>): ThingPage {
  const button = buttonOf(ctx);
  const rest = stillNeeding(SERVICE_TICKETS, taken);
  const inTwoDays = new Intl.DateTimeFormat('en-GB', { weekday: 'long' }).format(
    new Date(ctx.now() + 2 * DAY),
  );
  return head(ctx, {
    id: 'connection:con_freshservice',
    catalogId: 'freshservice',
    name: 'Freshservice',
    status: 'bad',
    badge: 'A major incident is open',
    facts: [strong('3', ' open incidents'), strong('1', ' major incident')],
    address: 'example.freshservice.com',
    open: FRESHSERVICE,
    verdict: 'A major incident is open in Freshservice.',
    panels: [
      // Late incidents and approvals start off; a major incident starts on.
      ...strip([
        notice(
          ctx,
          {
            id: 'major_incident-501',
            tone: 'bad',
            icon: 'warn',
            title: `Major incident: “${MAJOR.subject}”`,
            detail: 'Open for 2 h, reported by Lotte Bakker.',
            link: { kind: 'url', label: 'Open in Freshservice', url: `${FRESHSERVICE}/a/tickets/501` },
            subject: { id: 'ticket:501', name: MAJOR.subject },
          },
          'you',
          'freshservice.major_incident',
          'Until it’s resolved.',
        ),
      ]),
      {
        kind: 'list',
        id: 'needs',
        place: 'chart',
        span: 2,
        title: 'Needs someone',
        meta: [
          '1 major incident',
          '2 approvals for you',
          rest.some((t) => t.overdue) ? '1 overdue' : null,
          `${rest.length} need someone`,
        ]
          .filter(Boolean)
          .join(' · '),
        link: { kind: 'url', label: 'Open Freshservice', url: FRESHSERVICE },
        items: [
          ticketRow(FRESHSERVICE, MAJOR, button),
          {
            id: 'approval-31',
            title: 'New monitor for Noor',
            detail: 'Waits for your approval · asked 44 h ago',
            icon: 'shield',
            url: `${FRESHSERVICE}/a/tickets/490`,
          },
          {
            id: 'approval-44',
            title: 'Move the mail server to the new rack',
            detail: 'Waits for your approval · asked 23 h ago',
            icon: 'shield',
            url: `${FRESHSERVICE}/a/changes/12`,
          },
          ...rest.map((t) => ticketRow(FRESHSERVICE, t, button)),
        ],
        empty: 'Nothing waits: every open ticket has someone and is on time.',
      },
      {
        kind: 'list',
        id: 'desk',
        place: 'chart',
        span: 1,
        look: 'counts',
        title: 'Service desk',
        items: [
          count({
            id: 'incidents',
            title: 'Open incidents',
            icon: 'warn',
            detail: '1 major incident among them',
            value: '3',
            tone: 'bad',
            url: FRESHSERVICE,
          }),
          count({
            id: 'requests',
            title: 'Open requests',
            icon: 'log',
            detail: 'Someone asked for something',
            value: '2',
            url: FRESHSERVICE,
          }),
          count({
            id: 'approvals',
            title: 'Your approvals',
            icon: 'shield',
            detail: 'Waiting for your yes or no',
            value: '2',
            url: FRESHSERVICE,
          }),
          count({
            id: 'changes',
            title: 'Changes',
            icon: 'update',
            detail: 'Starting in the next 7 days',
            value: '2',
            url: FRESHSERVICE,
          }),
          count({
            id: 'problems',
            title: 'Open problems',
            icon: 'info',
            detail: 'Causes still being looked into',
            value: '2',
            url: FRESHSERVICE,
          }),
        ],
      },
      newTickets(ctx, [3, 4, 1, 2, 5, 3, 2], '+11 %'),
      {
        kind: 'list',
        id: 'changes',
        place: 'main',
        title: 'Coming changes',
        meta: '2 in the next 7 days',
        link: { kind: 'url', label: 'Open Freshservice', url: FRESHSERVICE },
        items: [
          {
            id: 'change-13',
            title: 'Update the office Wi-Fi',
            detail: 'Starts tomorrow 07:00 · Pending release',
            icon: 'update',
            url: `${FRESHSERVICE}/a/changes/13`,
          },
          {
            id: 'change-12',
            title: 'Move the mail server to the new rack',
            detail: `Starts ${inTwoDays} 19:00 · Awaiting approval · High risk`,
            icon: 'update',
            tone: 'warn',
            url: `${FRESHSERVICE}/a/changes/12`,
          },
        ],
        empty: 'No changes start in the next 7 days.',
      },
    ],
  });
}

export const BIZ_SUPPORT_PAGES: FixtureServicePage[] = [
  {
    thing: 'connection:con_freshdesk',
    catalogId: 'freshdesk',
    name: 'Freshdesk',
    fields: { url: FRESHDESK },
    make: (ctx) => {
      const taken = new Set<string>();
      return {
        page: () => freshdesk(ctx, taken),
        row: () => ({
          line: '12 open · 1 overdue',
          facts: [
            { label: 'Open tickets', value: '12' },
            { label: 'Overdue', value: '1' },
          ],
        }),
        action: take('Freshdesk', DESK_TICKETS, taken),
        checks: [
          { check: 'freshdesk.overdue', name: 'Tickets past their due time', nature: 'you', perItem: true },
          {
            check: 'freshdesk.first_reply',
            name: 'Tickets waiting too long for a first reply',
            nature: 'you',
            perItem: true,
          },
          {
            check: 'freshdesk.urgent_nobody',
            name: 'Urgent tickets with nobody on them',
            nature: 'you',
            perItem: true,
          },
        ],
      };
    },
  },
  {
    thing: 'connection:con_freshservice',
    catalogId: 'freshservice',
    name: 'Freshservice',
    fields: { url: FRESHSERVICE },
    make: (ctx) => {
      const taken = new Set<string>();
      return {
        page: () => freshservice(ctx, taken),
        row: () => ({
          line: 'A major incident is open · 3 open incidents',
          facts: [
            { label: 'Open incidents', value: '3' },
            { label: 'Overdue incidents', value: '1' },
          ],
        }),
        action: take('Freshservice', SERVICE_TICKETS, taken),
        checks: [
          {
            check: 'freshservice.major_incident',
            name: 'A major incident is open',
            nature: 'you',
            perItem: true,
          },
          {
            check: 'freshservice.overdue',
            name: 'Incidents past their due time',
            nature: 'you',
            perItem: true,
          },
          { check: 'freshservice.approval', name: 'Approvals waiting for you', nature: 'you', perItem: true },
        ],
      };
    },
  },
];
