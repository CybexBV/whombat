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

/** A ticket's notes. */
const NOTES = '^/api/v2/tickets/[^/]+/notes/?$';

/** A contact, made or changed. */
const CONTACT = '^/api/v2/contacts(/[^/]+)?/?$';

/**
 * Where customer mail arrives and goes: the mailboxes, their settings (which can stop replies going out) and the
 * automatic Bcc that copies every ticket email to someone.
 */
const MAIL_SETUP = '^/api/v2/(email/(mailboxes|settings)|email_configs|notifications/email/bcc)(/.*)?$';

/**
 * Freshdesk, the customer help desk (docs/decisions/freshworks.md): its API v2 under the account's own
 * `<name>.freshdesk.com` (never a custom domain), signed in with an agent's or a service account's API key sent as basic
 * auth with the key as the username.
 */
export const entry = {
  id: 'freshdesk',
  name: 'Freshdesk',
  category: 'business',
  description: 'Tickets, customers and the knowledge base in your Freshdesk help desk.',
  tagline: 'Customer support tickets',
  signIn: [
    {
      kind: 'token',
      label: 'API key',
      auth: { type: 'basic_key', password: 'X' },
      secretLabel: 'API key',
      secretHelp:
        'In Freshdesk: your picture (top right) → Profile settings → View API key. The key can do what its agent’s role can. A service account’s key works too and uses no paid seat.',
      steps: [
        { text: 'In Freshdesk, click your picture (top right) and open Profile settings.' },
        { text: 'Press View API key (below Change password), complete the check and copy the key.' },
        {
          text: 'Paste it here. An admin can also make a service account for Whombat: its key uses no agent seat.',
        },
      ],
    },
  ],
  fields: [
    urlField(
      'https://yourcompany.freshdesk.com',
      'Your Freshdesk’s own address, as it shows in the browser. A custom domain doesn’t work with the API.',
      {
        validation: {
          pattern: 'https://[A-Za-z0-9][A-Za-z0-9-]{0,62}\\.freshdesk\\.com/?',
          message: 'Use your Freshdesk address, like https://yourcompany.freshdesk.com.',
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
        text: 'Freshdesk says this account is suspended.',
      },
      {
        status: [403],
        bodyPattern: 'require_feature',
        refused: false,
        text: 'Your Freshdesk plan doesn’t include the API. It needs a paid plan or a trial.',
      },
    ],
  },
  tools: [],
  request: { prefixes: ['/api/v2/'] },
  guide:
    'Freshdesk API v2. Tickets: GET /api/v2/tickets?updated_since=<ISO>&order_by=updated_at&include=requester,stats (only the last 30 days without updated_since; filter=new_and_my_open|watching|spam|deleted); GET /api/v2/tickets/<id>?include=conversations,requester,company,stats. Search: GET /api/v2/search/tickets?query="status:2 AND priority:>3" (quoted and URL-encoded; status, priority, agent_id, group_id, tag, type, due_by, fr_due_by, created_at, updated_at, custom fields; 30 a page, pages 1–10). Status 2 open, 3 pending, 4 resolved, 5 closed, more in GET /api/v2/ticket_fields; priority 1 low to 4 urgent. PUT /api/v2/tickets/<id> {status, priority, responder_id, group_id, tags}. POST /api/v2/tickets/<id>/reply {body} emails the customer; POST /api/v2/tickets/<id>/notes {body, private: true} is internal. Also contacts, companies, /search/contacts, agents (/agents/me), groups, canned_responses, solutions (categories, folders, articles), time_entries, surveys, sla_policies, business_hours, automations/<type>/rules, custom_objects. Lists: page and per_page (at most 100); a link header names the next page. One per-minute budget for the whole account (Growth 100); a 429 says Retry-After. Replies, forwards, outbound mail, thread messages, forum posts, public notes, giving a ticket to another requester or company, letting a contact see all their company’s tickets, merges, bulk changes, deletes, exports, mail settings and agent or group changes always ask a person.',
  sensitive: [
    DELETES_ASK,
    asks(
      ['POST'],
      '^/api/v2/(tickets/(outbound_email|[^/]+/(reply|reply_to_forward|forward))|channels/outbound-messages|collaboration/(threads|messages))/?$',
      'Writes to a customer',
    ),
    // A note is private unless it says otherwise; a public one shows in the customer's portal.
    {
      ...asks(['POST'], NOTES, 'Adds a note the customer can see'),
      body: { path: 'private', equals: false },
    },
    { ...asks(['POST'], NOTES, 'Emails the note to people'), body: { path: 'notify_emails' } },
    // A note sent as a form can say it is public in a way Whombat doesn't read: it asks.
    {
      ...asks(['POST'], NOTES, 'Adds a note Whombat can’t check is private'),
      arg: 'headers',
      argValue: 'multipart|x-www-form-urlencoded',
    },
    asks(
      ['PUT'],
      '^/api/v2/(conversations|collaboration/messages)/[^/]+/?$',
      'Changes a reply or a note someone may have seen',
    ),
    // The community forums show in the customer portal; following one changes nothing anyone sees.
    asks(
      ['POST', 'PUT'],
      '^/api/v2/discussions/([^/]+/[^/]+/)?(categories|forums|topics|comments)(/[^/]+)?/?$',
      'Posts or changes something in the customer forums',
    ),
    asks(['POST', 'PUT'], '^/api/v2/(tickets|contacts)/merge/?$', 'Merges records into one'),
    asks(
      ['POST', 'PUT'],
      '^/api/v2/tickets/bulk_(update|delete|watch|unwatch)/?$',
      'Changes many tickets at once',
    ),
    asks(['POST', 'PUT', 'PATCH'], '^/api/v2/tickets/[^/]+/accesses/?$', 'Changes who can see a ticket'),
    // A contact who sees all their company's tickets sees what other customers wrote.
    {
      ...asks(['POST', 'PUT'], CONTACT, 'Lets a customer see all their company’s tickets'),
      body: { path: 'view_all_tickets', also: ['other_companies.*.view_all_tickets'], equals: true },
    },
    // A ticket given to another requester or company: they see all of it in the portal.
    {
      ...asks(
        ['PUT'],
        '^/api/v2/tickets/[^/]+/?$',
        'Gives a ticket to another customer, who then sees all of it',
      ),
      body: {
        path: 'requester_id',
        also: ['email', 'phone', 'twitter_id', 'facebook_id', 'unique_external_id', 'company_id'],
      },
    },
    // A contact or a ticket sent as a form (with a photo or a file) can say either where Whombat doesn't look.
    {
      ...asks(
        ['POST', 'PUT'],
        '^/api/v2/(contacts(/[^/]+)?|tickets/[^/]+)/?$',
        'Changes a customer or a ticket in a way Whombat can’t check',
      ),
      arg: 'headers',
      argValue: 'multipart|x-www-form-urlencoded',
    },
    asks(
      ['PUT', 'POST'],
      '^/api/v2/contacts/[^/]+/(make_agent|send_invite)/?$',
      'Makes an agent or sends an invite',
    ),
    asks(
      ['POST', 'PUT', 'PATCH'],
      '^/api/v2/(agents|(admin/)?groups)(/.*)?$',
      'Changes agents, their groups or their API keys',
    ),
    asks(
      ['POST', 'PUT', 'PATCH'],
      '^/api/v2/(automations|roles|admin/skills)(/.*)?$',
      'Changes how Freshdesk works',
    ),
    asks(
      ['POST', 'PUT', 'PATCH'],
      '^/api/v2/(admin/ticket_fields|ticket_fields|contact_fields|company_fields|ticket-forms|settings|sla_policies|business_hours)(/.*)?$',
      'Changes the help desk’s fields, forms or settings',
    ),
    asks(['POST', 'PUT', 'PATCH'], MAIL_SETUP, 'Changes where customer mail goes'),
    asks(
      ['POST'],
      '^/api/v2/((account|contacts|companies)/export|audit_log/export)(/[^/]+)?/?$',
      'Exports the account’s data',
    ),
    asks(['POST', 'PUT'], '^/api/v2/(contacts|companies)/imports(/[^/]+/cancel)?/?$', 'Imports many records'),
  ],
  cutsOff: [asks(['POST', 'PUT', 'PATCH', 'DELETE'], MAIL_SETUP, 'Changes where customer mail goes')],
  docsUrl: 'https://developers.freshdesk.com/api/',
  tokenUrl: null,
  handle: 'freshdesk',
  access: {
    read: 'The agent can read tickets, customers and articles, and change nothing.',
    manage:
      'The agent can also update tickets, add notes and articles. Replies to customers, merges and deletes ask you first.',
  },
} satisfies CatalogEntryInput;
