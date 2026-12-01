import {
  type CatalogEntryInput,
  DELETES_ASK,
  REQUEST_TOOL_NAME,
  type SensitiveRule,
  urlField,
} from './shared.js';

/** A request the person is asked about first, whatever the connection's tiers. */
const asks = (methods: string[], path: string, reason: string): SensitiveRule => ({
  tools: [REQUEST_TOOL_NAME],
  methods,
  path,
  reason,
});

/** A requester, made or changed. */
const REQUESTER = '^/api/v2/requesters(/[^/]+)?/?$';
const SEES_ALL = 'Lets someone see other people’s tickets';

/** The notes of a ticket, a change, a problem or a release: each can be public or emailed. */
const NOTES = '^/api/v2/(tickets|changes|problems|releases)/[^/]+/notes/?$';

/**
 * Freshservice, the IT service desk (docs/decisions/freshworks.md): its API v2 under the account's own
 * `<name>.freshservice.com` (never a custom domain), signed in with an agent's API key sent as basic auth with the key as
 * the username, as Freshdesk's.
 */
export const entry = {
  id: 'freshservice',
  name: 'Freshservice',
  category: 'business',
  description: 'Incidents, service requests, changes and assets in your Freshservice service desk.',
  tagline: 'IT service desk',
  signIn: [
    {
      kind: 'token',
      label: 'API key',
      auth: { type: 'basic_key', password: 'X' },
      secretLabel: 'API key',
      secretHelp:
        'In Freshservice: your picture (top right) → Profile settings → Your API key, below Change password. The key can do what its agent’s role can.',
      steps: [
        { text: 'In Freshservice, click your picture (top right) and open Profile settings.' },
        { text: 'Find Your API key below Change password, complete the check and copy the key.' },
        { text: 'Paste it here.' },
      ],
    },
  ],
  fields: [
    urlField(
      'https://yourcompany.freshservice.com',
      'Your Freshservice’s own address, as it shows in the browser. A custom domain doesn’t work with the API.',
      {
        validation: {
          pattern: 'https://[A-Za-z0-9][A-Za-z0-9-]{0,62}\\.freshservice\\.com/?',
          message: 'Use your Freshservice address, like https://yourcompany.freshservice.com.',
        },
      },
    ),
  ],
  transport: 'rest',
  baseUrl: '{url}',
  mcpPath: null,
  mcpMissingHint: null,
  check: {
    kind: 'request',
    method: 'GET',
    path: '/api/v2/agents/me',
    failures: [
      {
        status: [403],
        bodyPattern: 'account_suspended',
        refused: false,
        text: 'Freshservice says this account is suspended.',
      },
      {
        status: [403],
        bodyPattern: 'require_feature',
        refused: false,
        text: 'Your Freshservice plan doesn’t include the API.',
      },
    ],
  },
  tools: [],
  request: {
    prefixes: ['/api/v2/'],
    // Lists that Freshservice takes as a POST: the audit log and the journeys' requests.
    readPaths: [
      { method: 'POST', path: '^/api/v2/audit_logs/?$' },
      { method: 'POST', path: '^/api/v2/journeys/requests/view/?$' },
    ],
  },
  guide:
    'Freshservice API v2. Tickets (incidents, service requests): GET /api/v2/tickets?updated_since=<ISO>&type=Incident&include=requester,stats&workspace_id=0 (only the last 30 days without updated_since; workspace_id=0 is every workspace, else the main one); GET /api/v2/tickets/<id>?include=conversations,requester,problem,changes. Filter: GET /api/v2/tickets/filter?query="priority:4 AND status:2" (quoted and URL-encoded; status, priority, impact, urgency, agent_id, group_id, tag, due_by, created_at, updated_at; 30 a page). Status 2 open, 3 pending, 4 resolved, 5 closed; priority 1 low to 4 urgent. PUT /api/v2/tickets/<id>; POST /api/v2/tickets/<id>/reply {body} emails the requester; POST /api/v2/tickets/<id>/notes {body, private}. Also problems, changes, releases, assets (?filter="…", ?search="name:\'…\'"), asset_types, approvals (?parent=ticket|change&status=requested), service_catalog/items (/<id>/place_request), requesters (a PUT unsets can_see_all_tickets_from_associated_departments unless sent true), agents (/agents/me), groups, departments, locations, vendors, contracts, purchase_orders, solutions, announcements, onboarding_requests, oncall, ams/alerts, status/pages, pm/projects. Lists: page and per_page (at most 100). One per-minute budget for the whole account; a 429 says Retry-After. Replies, public notes, giving a ticket to someone else, requester or agent changes, deletes, requests placed, announcements, status page posts, approvals and on-call always ask a person.',
  sensitive: [
    DELETES_ASK,
    asks(['POST'], '^/api/v2/tickets/[^/]+/(reply|communications)/?$', 'Writes to the requester'),
    // A note is private unless it says otherwise; a public one shows to the requester on the portal.
    {
      ...asks(['POST'], NOTES, 'Adds a note the requester can see'),
      body: { path: 'private', equals: false },
    },
    { ...asks(['POST'], NOTES, 'Emails the note to people'), body: { path: 'notify_emails' } },
    // A note or a ticket sent as a form can say it is public, or whose it is, in a way Whombat doesn't read: it asks.
    {
      ...asks(
        ['POST', 'PUT'],
        `${NOTES}|^/api/v2/tickets/[^/]+/?$`,
        'Adds a note or changes a ticket in a way Whombat can’t check',
      ),
      arg: 'headers',
      argValue: 'multipart|x-www-form-urlencoded',
    },
    // A ticket given to another requester, a request to someone else it is for, or another workspace (another client,
    // on an MSP account): they see all of it.
    {
      ...asks(
        ['PUT'],
        '^/api/v2/tickets/[^/]+/?$',
        'Gives a ticket to someone else, who then sees all of it',
      ),
      body: { path: 'requester_id', also: ['requested_for_id', 'email', 'phone', 'workspace_id'] },
    },
    asks(
      ['PUT'],
      '^/api/v2/tickets/[^/]+/move_workspace/?$',
      'Moves a ticket to another workspace or client',
    ),
    asks(
      ['PUT'],
      '^/api/v2/(conversations/[^/]+|(changes|problems|releases)/[^/]+/notes/[^/]+)/?$',
      'Changes a reply or a note someone may have seen',
    ),
    asks(
      ['POST'],
      '^/api/v2/(service_catalog/items/[^/]+/place_request|tickets/[^/]+/requested_items)/?$',
      'Places a service request',
    ),
    asks(
      ['POST', 'PUT', 'PATCH'],
      '^/api/v2/announcements(/.*)?$|^/api/v2/(.*/)?status/pages/',
      'Posts an announcement or on the status page',
    ),
    asks(
      ['POST', 'PUT', 'PATCH'],
      // Not `journeys/requests/view`: a list Freshservice takes as a POST.
      '^/api/v2/(onboarding_requests|offboarding_requests|journeys/requests)(/(?!view/?$)[^/]+(/cancel)?)?/?$',
      'Starts or changes an employee’s on- or offboarding',
    ),
    // Any change to a requester: Freshservice clears their access to their department's tickets unless it says true
    // again.
    asks(
      ['POST', 'PUT', 'PATCH'],
      '^/api/v2/(agents|groups|roles)(/.*)?$|^/api/v2/requesters/[^/]+(/(convert_to_agent|merge|reactivate))?/?$',
      'Changes agents, their groups or people’s accounts',
    ),
    // A requester who sees their department's or a workspace's tickets sees what colleagues wrote.
    {
      ...asks(['POST', 'PUT'], REQUESTER, SEES_ALL),
      body: { path: 'can_see_all_tickets_from_associated_departments', equals: true },
    },
    {
      ...asks(['POST', 'PUT'], REQUESTER, SEES_ALL),
      body: { path: 'can_see_all_tickets_from_associated_workspace_ids.*' },
    },
    asks(
      ['POST', 'PUT', 'PATCH'],
      '^/api/v2/(tickets|changes)/[^/]+/(approvals|approval-groups|approval-chain-rule)(/.*)?$|^/api/v2/users/[^/]+/delegation/?$',
      'Asks for, reminds or cancels an approval, or hands someone’s approvals to another',
    ),
    // Contracts are approved, rejected or sent for approval by a PUT with `?operation=`.
    asks(
      ['POST', 'PUT', 'PATCH'],
      '^/api/v2/(purchase_orders|contracts)(/.*)?$',
      'Orders, changes or approves a purchase order or contract',
    ),
    asks(['PUT'], '^/api/v2/solutions/articles/[^/]+/send_for_approval/?$', 'Sends an article for approval'),
    asks(['POST', 'PUT', 'PATCH'], '^/api/v2/oncall/', 'Changes who is on call'),
    // A read, but its answer is a calendar link with a token anyone holding it can follow.
    asks(['GET'], '^/api/v2/oncall/shift-events/export/?$', 'Makes a calendar link to on-call shifts'),
    asks(
      ['POST'],
      '^/api/v2/(audit_log/export|post-incident-reports/templates/[^/]+/export)/?$',
      'Exports the account’s data',
    ),
  ],
  cutsOff: [asks(['POST', 'PUT', 'PATCH', 'DELETE'], '^/api/v2/oncall/', 'Changes who is on call')],
  docsUrl: 'https://api.freshservice.com/',
  tokenUrl: null,
  handle: 'freshservice',
  access: {
    read: 'The agent can read tickets, changes, assets and articles, and change nothing.',
    manage:
      'The agent can also update tickets, changes and assets. Replies, requests, announcements and deletes ask you first.',
  },
} satisfies CatalogEntryInput;
