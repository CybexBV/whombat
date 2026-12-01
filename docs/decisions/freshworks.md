# Freshdesk and Freshservice

John, 2026-12-01: “Fully build both connectors, make sure that we fully support both services and are on par with
their API.” Freshdesk is Freshworks' customer help desk, Freshservice its IT service desk. Both have the same REST API
v2 family under the account's own address, signed in the same way.

| id | decision |
|---|---|
| FW-01 | **Two catalog entries, shared code.** Freshdesk and Freshservice each have their own tile, logo, guide, access words and page, because people know them as two products with different things in them (customers and articles; incidents, changes and assets). What they share (reading tickets, the busy answer, Take it, the trigger's poller) is written once, as `crm.ts` serves HubSpot and Pipedrive. |
| FW-02 | **The API key is the basic auth username.** Both take `key:X`. A new token sign-in kind, `basic_key`, sends the sealed key as the username and a fixed password, so the key stays a Vault secret instead of sitting in a username field. |
| FW-03 | **Only the account's own address.** The address field takes `https://<name>.freshdesk.com` or `https://<name>.freshservice.com`; the API doesn't answer on a custom domain. |
| FW-04 | **The check is who the key is** (`GET /api/v2/agents/me`). A suspended account and a plan without the API (Freshdesk Free) say so in plain words instead of “refused”. Freshservice doesn't document `/agents/me`, but it answers it for an API key as Freshdesk does and other integrations rely on it; it is the only way to know whose key it is. |
| FW-05 | **The whole API through one request tool**, with a guide of what matters (tickets, search or filter, status and priority numbers, paging, the shared budget). Freshservice's audit log and journeys' requests are lists sent as POST, so they count as reads. |
| FW-06 | **What always asks the person first.** Freshdesk: deletes, anything that writes to a customer (reply, forward, outbound mail and messages, a public note, a note that emails people, changing a reply or note), merges, bulk changes, making an agent or inviting one, agents, groups, roles, automations, fields, forms, settings, SLA, business hours, mailboxes, mail settings, the automatic Bcc, exports and imports. Freshservice: deletes, replies and public or emailed notes to the requester, changing a reply or note, placing a service request, announcements, the status page, on- and offboarding and journeys, agents, groups, roles, merging requesters or making one an agent, approvals and delegation, purchase orders, on-call and exports. A private note never asks: it is the team's own. |
| FW-07 | **What can cut a team off is never done by an automation alone:** Freshdesk's mailboxes, mail settings and automatic Bcc (where customer mail arrives and goes) and Freshservice's on-call schedules. |
| FW-08 | **No official MCP servers.** Both products have one, but each call spends a paid action from a small monthly allowance: wrong for checks and page reads that run all day. |
| FW-09 | **Lucide stand-ins for the logos** (a headset for Freshdesk, a life buoy for Freshservice): Simple Icons has no mark for either. |
| FW-10 | **Pages in slots, small and kept 5 minutes.** The whole account shares one per-minute budget (Freshdesk Growth 100) with its other integrations, and each `include=` costs extra credits, so a page read spends at most 20 credits (a fifth of the smallest paid plan's minute), kept 5 minutes and read again at once after Take it; who the key is and the status names are kept 15 minutes. When the budget runs out a later page isn't read and the counts say they aren't complete. A 429 shows the page as busy, not broken. |
| FW-11 | **Freshdesk's page**: in Live the open tickets that need someone (nobody on them, past due, no first reply yet, urgent or high) with who asked and **Take it** while nobody is on one; Inventory by state (open, pending, the account's own statuses, nobody on them, overdue, new and resolved this week); Trend new tickets per day this week. |
| FW-12 | **Freshservice's page**: in Live open major incidents first, then approvals waiting for the key's agent, then open tickets that are urgent, late, high or unassigned (Take it on those); Inventory the service desk (open incidents and requests, your approvals, changes starting this week, open problems); Trend new tickets per day; the changes in the next 7 days below. Every workspace is read (`workspace_id=0`). When more tickets are unresolved than two filter pages hold, the major incidents are read on their own (`type=Major Incident`, the half year's), and when that read fails or is full the page says it couldn't tell. |
| FW-13 | **Approvals have no button.** Freshservice's API can list approvals but can't approve or reject one; the row links to the ticket or change. |
| FW-14 | **Take it** gives the ticket to the key's own agent (`PUT /api/v2/tickets/<id>` with `responder_id`), only for a ticket on Live's rows, signed as the connection. The API has no conditional update, so it reads the ticket again first and leaves one someone else took. |
| FW-15 | **Checks start calm.** Freshdesk: past due, no first reply in time and urgent with nobody on it all start off (a help desk's everyday work, seen in Freshdesk already). Freshservice: a major incident open starts on (something the company relies on is down now); late incidents and waiting approvals start off. |
| FW-16 | **Automations can start on a help desk ticket**: trigger `helpdesk` with the connection and the event (`ticket_created`, a new ticket; `requester_replied`, the customer or requester answered), narrowed by priority, group (by id or by name) and, on Freshservice, incident or service request. |
| FW-17 | **A poller drives the trigger.** A box takes no webhooks, so it reads the connections a live automation listens to about once a minute, one read at a time per connection and none in maintenance. The first read only notes the help desk's clock: nothing older than the listening fires. |
| FW-18 | **The poller keeps to the budget**: about two requests a minute per connection on average (one when nothing happens), at most 20 new tickets and answers signed a cycle, oldest first; a failure backs off 1 minute doubling to 15, and a 429 waits as long as it asks. A cursor idle for a day starts again from a new baseline; one nothing listens to any more is dropped. |
| FW-19 | **An answer is the requester's own public message.** An agent's reply, a note or the ticket being made never counts as `requester_replied`. |
| FW-20 | **What the customer wrote is outsider content**, as mail is: fenced for the agent, and the run is treated like a mail-started run (no sensitive, cut-off or read-through calls on its own). |
| FW-21 | **The only help desk action an outsiders' run may propose is a private note** on a ticket (`POST /api/v2/tickets/<id>/notes`, always `private: true`), on a card that names the ticket and waits for the person's yes. Replies to the customer are sensitive and never proposable from an outsider's run: an automation drafts the reply as a private note and a person sends it. A run started by a ticket has no files, so actions that only upload one (Paperless) aren't offered to it. |

| FW-22 | **What the agent reads in the person's own chat isn't fenced**, as with every other connection: the person's turn is theirs, and whatever would write to someone outside asks first (FW-06). Fencing is for runs that outsiders start (FW-20). |

## Not built

- Freshservice's OAuth through a Freshworks organisation app: an API key does everything Whombat needs, and an app
  registration per box isn't possible.
- Approving or rejecting Freshservice approvals: the API has no call for it (FW-13).
- Webhooks: a box can't be reached from the internet (FW-17).
- Sending a file (a screenshot on a ticket or a reply): no connection takes a file from the person's chat yet; only an
  automation started by an email uploads that email's files.
