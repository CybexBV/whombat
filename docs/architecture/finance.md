# Finance

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today. Decisions and their reasons:
[finance.md](../decisions/finance.md).

Finance keeps the books of the owner's businesses on their own Whombat. It runs beside the official books and never
writes to a bank, an accounting package or the tax office. Each **administration** holds the books of one legal
entity. Its facts (legal name and form, registration and VAT ids, fiscal year, start date, base currency, who files)
are stored on it. One box holds up to 50 administrations.

Built so far: the switch and who may use it, settings, the archive, document uploads and downloads, mail intake, the
ledger and the database's guards. Dossiers, routing and the Inbox, imports and the bank, booking proposals, reports, the
web screens and the assistant's tools are still to come. Their endpoints exist and answer `not_built`.

## Where it lives

- Contracts: `packages/core/src/domain/finance.ts` (shapes, ids, limits) and `packages/core/src/contracts/finance.ts`
  (`api.finance`, one endpoint per operation, and `FINANCE_ERROR_CODES`). Pure helpers are in
  `packages/core/src/finance/`, including the chart template `chart-template.ts`.
- The session: `packages/protocol/src/session/finance.ts` (which ops change something, which read through an export
  stream), the Finance rows of `operation-safety.ts` and of `assistant-settings/finance.ts`.
- The server: `apps/server/src/finance/`. It holds:
  - `module.ts`: the switch, the owner checks, `financeRoute`, `financeCommand` and `financeError`;
  - `archive.ts` and `uploads.ts`;
  - `ledger/`;
  - `counterparties.ts` and `status.ts`;
  - `commands/` and `routes/`, one file per area: settings, documents, booking, bank, imports, reports, mail;
  - `mail/`: the mail intake (`intake.ts`), its place in a folder (`cursor.ts`), its signer and its reads;
  - `start.ts`: Finance's background parts, started with the server's (`startFinance`).
- The tables: `apps/server/src/db/schema/finance.ts`, made by migration `0061_finance`. That migration also adds the
  journal's triggers in hand-written SQL.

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
with its own `.staging` folder. Partial session uploads sit in `.partial`. No sweep or delete reaches this folder.

Box backups carry the folder in the `home` source (the coverage class `finance`), without `.staging` and `.partial`.
Each checkpoint reads every `finance_documents.path` in the database snapshot and records their count and digest in
its signed manifest. A document the database names but the box no longer has is a gap the manifest, the backup status
and the backup list name; the rest still goes up. A restore check (`finance`) hashes every original against its name,
compares the restored database's set with the manifest's and checks each one is there. The apps count missing
documents among the files that weren't on the box (`incomplete.attachments`, with `incomplete.finance` beside it), so
an app that doesn't know Finance still shows the gap. Code: `appliance/backup` (`pgtool.ReadFacts`, `checkpoint`,
`restore.verifyFinance`, `coverage`).

`FinanceArchive.stage` streams bytes into staging outside any transaction. It enforces the 50 MB limit
(`FINANCE_DOCUMENT_MAX_BYTES`) and works out the media type from the bytes and the name: PDF and pictures by their
bytes; XML, XAF, CSV and plain text by name.

`storeDocument(tx, ctx, staged, source)` then runs inside a command. It takes the archive's advisory lock on the
file's sha256 and moves the file into place. It finds or creates the `finance_documents` row (one per sha256 per box)
and adds a `finance_document_sources` row for this arrival: an upload, a mail or an import, with its name. It emits
`finance.document_stored` with the document id, whether it was a duplicate, and the kind of source. After the commit,
every handler registered with `onFinanceDocumentStored` hears about the document. Text extraction, dossiers and
routing hook in there.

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

## Mail intake

Finance reads invoices from mail by itself, separately from mail automations. The owner picks a **mail source**: one
of their own mail connections, one label (Gmail) or folder (IMAP) in it, the administrations its invoices may be for,
and the day it starts from (`finance_mail_sources`). Outlook can't be read this way yet: its folders answer
`not_built`. Finance only lists and reads that folder's mail. It never sends, marks, moves or labels anything.

- **Routes** (`routes/mail.ts`): the sources with their counts (stored, waiting) and last problem; the labels or
  folders of one of the owner's connections (the person's own, not the inbox or the special folders); add or change a
  source; remove one; and a backfill to a day. A folder new to a source is checked with the provider first, and its
  name is the provider's own. The same connection and folder again changes the source already there. A source moved
  to another folder starts over there. Only the owner's own connections count; their sign-in stays sealed with them.
- **The reader** (`mail/intake.ts`) runs every 5 minutes, and right after the owner adds a source or asks for a
  backfill. It reads each enabled source of a box with Finance on, signed by Whombat's Finance mail signer
  (`finance-mail`). Only that signer may move a source's place or record a message.
- **Its place in a folder** (`mail/cursor.ts`) has two parts. The **feed** is the folder's change feed: Gmail's history
  scoped to the label, with both `messageAdded` and `labelAdded`, so mail given the label later is seen; or new IMAP
  UIDs. It starts before anything is read. A **look** reads the folder's mail since a day, newest first, 50 a page: the
  first read from the start day, a backfill, or a new look when the provider forgot the feed (Gmail's history expired,
  IMAP renumbered the folder), again from the start day. A look takes at most 500 new messages and reads at most 40
  pages. One run of a source reads at most 4 pages or feed reads and 20 retries, then the next source has its turn.
- **Each message** gets a record in `finance_mail_items`: `stored` (with its documents), `retry`, `gone` or
  `no_documents`. Its PDF and XML attachments (by type or name, up to 10 MB each) are downloaded and staged outside any
  transaction. They are stored with the record in one commit (`finance_mail_record`, with `storeDocument`, source
  `mail`). The source ref names the source, connection, folder, message, Message-ID and attachment, and carries the
  source's administrations (`adminIds`) for routing.
- **The place moves only after every message before it has its record.** A box that stops between storing a message
  and moving on reads the same messages again, and their records say they are done. A message that comes again under
  another id (a renumbered folder) is matched by its Message-ID to the documents this folder already gave, so nothing
  is stored twice.
- **A failed read** is queued as `retry`, tried again after 5 minutes, doubling to at most a day. After three failures
  the source shows `read_failed`. A message that was deleted or left the folder becomes `gone`, a gap the owner can
  see. A broken connection shows `needs_reconnect`, a deleted label `folder_gone`, a provider failure `unavailable`.
- **Quiet polls write nothing.** When Gmail's history only moved, the place is saved at most once an hour.
- **The owner's change wins.** A write of the reader names the source's `updatedAt` as it read it. When the owner
  changed the source meanwhile (a backfill, another folder), the write is refused and the reader starts again from the
  source as it is now.
- Removing a source drops its message records. The documents and their source rows stay, so reading the folder again
  later stores nothing twice.

Looks ahead leaves out mail in a Finance source's label or folder when it sweeps the inbox, before any triage list,
matter or check is made (`mail/exclusion.ts`).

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

Every change publishes `finance.changed` on the owner's `me:` topic. It names the administration and which areas
changed, for example `administrations`, `accounts` or `documents`. The client's handler invalidates every Finance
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

`sessions.int.test.ts` does the same over a real session: members and admins have no op and no stream, and the owner
uploads twice and downloads. The pure parts have unit tests beside them, and `routes/routes.test.ts` checks that
every endpoint has exactly one route.

`mail/intake.int.test.ts` drives the mail intake on the fake Gmail. It covers:

- labels in, mail outside the label never read, a label put on later;
- a stop between storing and moving on, a forgotten history, a renumbered message;
- retries and gone messages, backfill, Finance off;
- Looks ahead's exclusion;
- members, admins and Outlook refused.

`connectors/gmail-folders.test.ts` and `connectors/imap/folder-reader.test.ts` check the label and folder reading.
