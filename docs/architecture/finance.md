# Finance

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today. Decisions and their reasons:
[finance.md](../decisions/finance.md).

Finance keeps the books of the owner's businesses on their own Whombat. It runs beside the official books and never
writes to a bank, an accounting package or the tax office. Each **administration** holds the books of one legal
entity. Its facts (legal name and form, registration and VAT ids, fiscal year, start date, base currency, who files)
are stored on it. One box holds up to 50 administrations.

Built so far: the switch and who may use it, settings, the archive, document uploads and downloads, the ledger and the
database's guards, and dossiers with their routing, questions and Inbox items. Imports and the bank, booking
proposals, reports, mail intake, the web screens and the assistant's tools are still to come. Their endpoints exist
and answer `not_built`.

## Where it lives

- Contracts: `packages/core/src/domain/finance.ts` (shapes, ids, limits) and `packages/core/src/contracts/finance.ts`
  (`api.finance`, one endpoint per operation, and `FINANCE_ERROR_CODES`). Pure helpers are in
  `packages/core/src/finance/`, including the chart template `chart-template.ts`.
- The session: `packages/protocol/src/session/finance.ts` (which ops change something, which read through an export
  stream), the Finance rows of `operation-safety.ts` and of `assistant-settings/finance.ts`.
- The server: `apps/server/src/finance/`. It holds:
  - `module.ts`: the switch, the owner checks, `financeRoute`, `financeCommand` and `financeError`;
  - `archive.ts` and `uploads.ts`;
  - `documents/`: reading a document, dossiers, their questions and the cleanup of abandoned uploads;
  - `routing/`: the administrations' facts as routing reads them, and a document's kind;
  - `inbox.ts`: Finance's Inbox items;
  - `start.ts`: what starts with the server (`startFinance`), and `principal.ts`, Finance's system principal;
  - `ledger/`;
  - `counterparties.ts` and `status.ts`;
  - `commands/` and `routes/`, one file per area: settings, documents, booking, bank, imports, reports, mail.
- The tables: `apps/server/src/db/schema/finance.ts`, made by migration `0061_finance`. That migration also adds the
  journal's triggers in hand-written SQL. `0062_finance_dossier_problem` adds a dossier's `problem`.
- The Inbox words: `apps/server/src/i18n/messages/finance.ts`, in English and Dutch.

## The switch and the owner

`finance_module` holds one row per burrow, saying whether Finance is on. Every Finance route is written with
`financeRoute`. It first checks the caller with `financeOwner`: the caller must be the box's owner, a person who is
neither a member nor an admin. It then refuses everything except `finance.status` and `finance.setEnabled` while the
module is off (`finance_off`).

Every Finance command is written with `financeCommand`. It checks the actor again with `financeActor`. The owner may
act. Whombat's own signers may act for Finance's background work. An agent may act only in the owner's own turn,
acting for the owner with no one else asking. The command also re-checks the switch inside the transaction.

Members' and admins' sessions don't list any Finance op, so an op from them resolves to `unknown_op` before it
reaches a route. The finance-document upload and download streams run the same owner and switch checks.

A refusal is an `ApiError` with its reason in `details.code`, from `FINANCE_ERROR_CODES`:

| Status | Codes |
|---|---|
| 409 | `stale`, `finance_off`, `proposal_problems`, `closed_period`, `name_taken`, `iban_taken`, `role_taken`, `in_use` |
| 403 | `owner_only` |
| 413 | `too_large` |
| 400 | `upload_mismatch` |
| 501 | `not_built` |

A stale `expectedVersion` gets the object as it is now in `details.current`.

`finance.status` reads outside any transaction. It answers:

- whether Finance is on;
- whether the disk under the archive is encrypted: `true`, `false` or `null` for can't tell. `disk.ts` follows the
  mount's block device through `/sys` to a dm-crypt mapping, and the answer is cached for an hour. The settings page
  shows a note when the answer isn't `true`;
- each administration with the work waiting in it: open questions, dossiers to review, new bank lines, drafts, open
  differences, and the last closed month;
- the documents waiting in staging.

## Settings

`commands/settings.ts` creates and changes administrations, their chart of accounts, their bank accounts and their
months.

- **Administrations.** Creating one fills its chart from the template (`nl_small_business`, Dutch accounts with a
  `role` for those Finance books to by itself: bank, receivables, payables, VAT, suspense, rounding and the rest).
  Every change is kept in `finance_admin_changes` with what changed, from what to what. VAT period, VAT id and VAT
  tax number changes carry the day they count from, which is today when none is given. The base currency can't
  change once an entry exists.
- **Chart.** A chart change upserts accounts by code. It also carries the day it counts from, and it raises the
  administration's version. A role other than `bank` belongs to one account per administration. Applying the
  template again adds only the accounts the chart lacks. A role another account already plays stays with that
  account.
- **Bank accounts.** One administration per IBAN on the box, each linked to one of that administration's accounts.
- **Months.** Months open by default. Closing one writes a `finance_periods` row; closing it again changes nothing.
  Reopening needs a reason. Approved proposals dated in a reopened month that weren't posted yet go back to draft.

## The archive and documents

Originals live under `$WHOMBAT_HOME/finance/` in the attachments' content-addressed layout (`sha256/ab/cd/<sha256>`),
with its own `.staging` folder. Partial session uploads sit in `.partial`. Nothing ever deletes an original. An hourly
round removes only what abandoned uploads left: `.partial` files of uploads that are stored, expired or unknown (with
their resume rows), and staged files older than six hours (`documents/leftovers.ts`).

`FinanceArchive.stage` streams bytes into staging outside any transaction. It enforces the 50 MB limit
(`FINANCE_DOCUMENT_MAX_BYTES`) and works out the media type from the bytes and the name: PDF and pictures by their
bytes; XML, XAF, CSV and plain text by name.

`storeDocument(tx, ctx, staged, source)` then runs inside a command. It takes the archive's advisory lock on the
file's sha256 and moves the file into place. It finds or creates the `finance_documents` row (one per sha256 per box)
and adds a `finance_document_sources` row for this arrival: an upload, a mail or an import, with its name. It emits
`finance.document_stored` with the document id, whether it was a duplicate, and the kind of source. After the commit,
every handler registered with `onFinanceDocumentStored` hears about the document. Reading it into a dossier hooks in
there (next section).

An upload goes in two steps:

1. `finance.documentsUpload` reserves it: a `finance_uploads` row (`fup_…`) with its name, size, optional sha256 and
   optional administration, valid for 24 hours.
2. The bytes arrive as a session upload stream to `{type: 'finance-document', uploadId}`. That stream is resumable,
   like attachments, with a `session_uploads` row keyed by the upload id. At the end, `uploads.ts` stages the file
   and checks its size and sha256 against the reservation, then commits `finance_store_upload`. The stream's
   `stream_done` carries the stored document and whether it was a duplicate. A file that doesn't match starts over
   from the first byte.

`finance.documentsGet` answers a document with its sources and dossiers. `finance.documentsContent` answers its text
per page once extraction has read it; until then the status is `pending`. A download stream of
`{type: 'finance-document', documentId}` sends the original, resumable by range. It is served as its own type when
that is PDF, XML, CSV, plain text or a common picture, and as plain bytes otherwise.

## Dossiers, routing and questions

A **dossier** is one invoice, credit note or receipt, with the documents it came as. `startFinance` (called with the
server's other services) registers the listener that reads each stored document into a dossier, and an hourly round
that reads what a restart left unread. A document already in a dossier is skipped, and so is one that came only as an
upload meant for an import.

**Reading** happens outside any transaction (`documents/read.ts`):

- A UBL invoice or credit note (XML) gives its fields, each with the element it came from. Its embedded files stay
  inside it.
- A PDF gives its text page by page, from the PDF reader's worker, and `pdf-fields` guesses the fields from it, each
  with its page and words.
- A PDF without text (a scan) or a picture gets no fields. There is no OCR and no AI.
- Whatever goes wrong becomes a fixed `problem` on the dossier: `pdf_broken`, `pdf_password`, `pdf_too_slow`,
  `xml_malformed`, `not_ubl`, `unsupported_type`, `no_text`, `too_large` or `missing_file`.
- A value that doesn't fit the contract is left empty.

Then one short command, `finance_store_extraction` (`documents/intake.ts`), runs as Finance's system principal. It keeps
the pages' text and works out the dossier:

1. Its **kind**: a sale only when the seller block names one of the owner's businesses and the buyer block doesn't
   (`routing/facts.ts`).
2. Its **administration**, by core's `routeDossier` over the businesses the document's sources allow. A mail source
   lists them in `source_ref.adminIds`; an upload allows all, and its `administrationId` only puts that business first
   among the choices. Routing reads only our side of the document: the buyer on a purchase, the seller on a sale.
3. Its **supplier or customer**, from the other side, through `findOrCreateCounterparty`.
4. The **same invoice in the other format**: a UBL file and a PDF that came with the same mail, or have the same
   supplier, kind, number and total, make one dossier (document roles `ubl` and `pdf`). The UBL file's fields win
   unless a person set them.
5. A **credit note's invoice**: the live invoice of the same supplier with the number it names, linked through
   `related_dossier_id` when exactly one fits. A credit note that came first is linked when its invoice arrives.

Each save goes through `documents/save.ts`, which plans the dossier first (`documents/plan.ts`):

- A dossier with a problem is `error` (`needs_review` for a scan) and asks `unreadable`.
- The oldest live dossier with the same administration, supplier, kind and number is the original. A later one becomes
  `duplicate`, points to it with `duplicate_of`, and asks `possible_duplicate`. The status is planned before the row
  is written, so the unique index that keeps one live invoice per number never refuses.
- Otherwise it asks `choose_administration` while it has no administration (it waits in **staging**), and
  `amounts_mismatch` or `check_fields` when core's checks fail, unless the owner accepted these exact fields.
- With nothing to ask, an administration and a supplier or customer, it becomes `ready`, and `dossiersReady` tells
  booking. After *Reopen* it waits for the owner's *Ready*.

**Questions** (`documents/questions.ts`) are one open row per dossier and reason. The server asks and withdraws the
document questions as the dossier changes. The owner's own action answers them. Booking's own questions
(`unknown_vat`, `paid_by_other`) keep the dossier waiting until booking settles them.

The owner answers through three commands (`documents/commands.ts`), each against the dossier's `expectedVersion`:

- `dossiersUpdateFields` stores the fields as the owner's (evidence `person`) and runs the checks again. A changed
  buyer or kind routes the dossier again, unless a person chose its administration.
- `dossiersRoute` sets the administration (routing rule `person`).
- `dossiersAct` marks it ready, not an invoice, a duplicate of another, not a duplicate, linked to another, or reopened.

`dossiersList` lists dossiers newest first, staging included (`staging=true`), and `questionsList` lists questions by
administration or staging, reason and status.

## The Inbox

`inbox.ts` is a needs-you source for the owner only, while Finance is on. It gives one item per administration (or
staging) and reason with open questions, staging first. Each item:

- is an `alert` with fixed words: how many and why, and the business's short name;
- never shows an amount, a supplier or a number;
- has one action, *Open*, to `/finance/questions?admin=<administration id or staging>&reason=<reason>`.

The item goes when its questions are answered. The server refuses *Ignore* on the `finance` ref kind
(`registerAnswerOnly`). An app below `FINANCE_MINOR` gets the item without *Open*, with words saying to update the app
or use a browser (adapted in `managed/dispatcher.ts`). Finance sends no push of its own.

## The ledger

The journal has three parts:

- `finance_postings`: one row per call to the ledger, unique per box by idempotency key, with its receipt.
- `finance_entries`: headers, numbered without gaps per administration.
- `finance_lines`: amounts in integer cents, debit or credit, with VAT code, rate and base; source currency, amount,
  rate and rate source; counterparty, open-item reference and evidence.

Migration `0061_finance` makes the database refuse:

- any UPDATE, DELETE or TRUNCATE of entries and lines;
- at commit, an entry with fewer than two lines, with debits unequal to credits, or with a line or account of another
  administration (a deferred constraint trigger);
- a line with a negative side, or with both sides above zero (a CHECK);
- an entry or line dated in a closed month.

The ledger of record sits behind `ledger/port.ts`, which has two operations: `post` and `reverse`.
`ledger/whombat.ts` implements it for the administration's own journal (`ledgerOfRecord: {kind: 'whombat'}`).

- **`post`** first answers the earlier result if the idempotency key was used before, and refuses a key used for
  another proposal. It checks the lines with `proposalProblems` (`ledger/problems.ts`). That check is pure, and its
  facts (accounts, closed month, start date) are read in the transaction. It then takes the administration's journal
  lock, numbers the entry (highest plus one), and writes the posting, the entry and its lines.
- **`reverse`** writes a new entry with each line's sides swapped and its VAT base and source amount negated. The
  owner's reason is its description, and `reverses_entry_id` links it to the original; that column is unique.

`ledger/approve.ts` approves a proposal and posts it in one command (`finance.proposalsApprove`):

1. It answers the earlier result for a known key.
2. It locks the proposal and checks `expectedVersion` and that the proposal is a draft.
3. It freezes the proposal in `approved_snapshot`, with approver and time, and posts it with the approval's key.
4. It marks the proposal posted with its entry.

`finance.entriesReverse` reverses a posted entry the same way, once per entry and once per key. Both emit their
event and tell the owner's apps.

`counterparties.ts` finds or makes a supplier or customer. It looks by VAT id, then registration id, then IBAN, then
name as compared (`normalizeCounterpartyName`). It adds what a new sighting knows that the row didn't.

## Events and the apps

Finance's audit events are `finance.*`. They carry ids, counts and versions only.

The dossier events are `finance.dossier_changed` (its version and status, and how many questions were asked and
closed), `finance.dossier_routed` and `finance.question_answered`.

Every change publishes `finance.changed` on the owner's `me:` topic. It names the administration and which areas
changed, for example `administrations`, `accounts`, `documents`, `dossiers` or `questions`. A change to the questions
also refreshes the owner's Inbox. The client's handler invalidates every Finance
query, so every open screen reads again. A resync of the `me` topic refetches the Finance reads too.

Over the session, Finance ops arrive at minor 28. Every change is a secret op, never resent by itself. Reads that can
be long go through an export stream.

## Tests

`apps/server/src/finance/finance.int.test.ts` drives the routes against Postgres. It covers:

- the switch;
- owner only, for every handler;
- stale versions and settings history;
- the database's refusals, through raw SQL;
- posting and reversing once per key;
- archive duplicates and downloads;
- events without names or amounts.

`documents/documents.int.test.ts` drives documents into dossiers: broken files and scans, a PDF and its UBL file as
one dossier, the same number at two businesses and twice at one, a credit note's link, staging with its grouped Inbox
item until the owner answers, stale changes, the round after a restart, abandoned uploads, and owner only.

`sessions.int.test.ts` drives Finance over a real session: members and admins have no op and no stream, and the owner
uploads twice and downloads. The pure parts have unit tests beside them, and `routes/routes.test.ts` checks that
every endpoint has exactly one route.
