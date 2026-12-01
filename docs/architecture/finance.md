# Finance

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today. Decisions and their reasons:
[finance.md](../decisions/finance.md).

Finance keeps the books of the owner's businesses on their own Whombat. It runs beside the official books and never
writes to a bank, an accounting package or the tax office. Each **administration** holds the books of one legal
entity. Its facts (legal name and form, registration and VAT ids, fiscal year, start date, base currency, who files)
are stored on it. One box holds up to 50 administrations.

Built so far: the switch and who may use it, settings, the archive, document uploads and downloads, the ledger and the
database's guards, and imports (opening balances, audit files, bank statements, payroll runs, the accountant's VAT
return). Dossiers, routing and the Inbox, acting on bank lines, booking proposals, reports, mail intake, the web
screens and the assistant's tools are still to come. Their endpoints exist and answer `not_built`.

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
  - `imports/` (reading, cutting and running an import) and `bank/` (bank statements and their lines);
  - `counterparties.ts` and `status.ts`;
  - `commands/` and `routes/`, one file per area: settings, documents, booking, bank, imports, reports, mail.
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

## Imports

An import reads an uploaded document (purpose `import`) into one administration, either into the books or as the
accountant's figures to compare with (`target`). There are five kinds:

| Kind | Into the books | As the accountant's figures |
|---|---|---|
| `opening_csv` | the opening balance, or the invoices open on that day | — |
| `xaf` (audit file) | the opening balance with its open items, and the accounts the chart lacks | each month-end's balances (`finance_reference_balances`) |
| `camt053` | bank statements and their lines | — |
| `payroll_csv` | payroll runs, each with a draft booking | — |
| `reference_vat_csv` | — | the VAT return of a period (`finance_reference_vat`) |

Routes (`routes/imports.ts`): `finance.importsList`, `importsGet`, `importsPreview`, `importsRun` and `payrollRuns`.
Statements and lines are read through `finance.bankStatements` and `finance.bankLines` (`routes/bank.ts`); a statement
says whether its opening plus its lines gives its closing.

**Preview.** `importsPreview` reads the file outside any transaction with the readers in `formats/` and works out what
the import would do (`imports/preview.ts`): its period, counts, totals and problems. A blocking problem keeps it from
running. Problems include an unknown account, a missing opening-balance account, a closed month, a statement for
another bank account, a statement that doesn't balance and a VAT return without its period. The command
`finance_store_import_preview` keeps the answer as a `previewed` import. The same document, kind, administration and
target again answers with the import made of it before, unless that one was only previewed; then it is read again.

**Run.** `importsRun` marks the import `running`, notes who ran it and hands it to the runner (`imports/runner.ts`),
which works after the commit, one import of a box at a time. The runner reads the file once and cuts it into chunks of
a few hundred rows (`imports/plan.ts`, `imports/sizes.ts`). Each chunk is one command, `finance_import_chunk`,
committed as the person who ran the import (`imports/apply.ts`). The import's `progress` says which chunk is next. The
same file is always cut into the same chunks, so `startFinance` (`start.ts`, called where the server starts) picks up
every import still `running` after a restart at its next chunk. A chunk that comes late is skipped. When every chunk
is in, `finance_finish_import` marks the import `done` with its summary. A refusal marks it `failed` with its code, and
running it again goes on where it stopped. Every chunk emits one `finance.import_chunk` event with ids and counts, and
publishes `finance.changed`.

**Opening balances** (`imports/opening.ts`, `imports/posted.ts`). The opening day is the administration's start date.
An import makes what opening imports posted on that day equal to the file, so it posts only the difference:

- **Balances** are compared per account, leaving out the opening-balance account. That account takes the rest, so each
  entry balances.
- **Open items** are compared per account and item reference (`<counterpartyId>:<invoice number>`). Each item line has
  a line without a reference on the same account that takes it back, so items split a balance without changing it.
- The keys are cut into ranges (`imports/ranges.ts`), sorted as Postgres sorts under the "C" collation. A chunk covers
  its whole range, so an account or item the new file no longer names is taken back too.

Each chunk that differs becomes one `opening` proposal made by `import`. It is approved and posted through the ledger
port in the same command, as the person who ran the import, under the key `fim-<import>-<chunk>`. Its entry carries
the import's id. A definitive balance after a provisional one posts one difference entry, and its summary names the
imports it corrected (`corrects`). The same figures post nothing. Before the balances, the import adds the accounts an
audit file has and the chart lacks, as a chart change, and finds or makes the open items' counterparties.

**Bank statements** (`bank/camt.ts`). A statement's IBAN must be one of the administration's bank accounts. A
statement already there (by bank account and reference) is skipped with its lines, and a line already there (by its
hash) is skipped, so an overlapping export adds only what is new. The preview checks that each statement balances and
that it follows on from the previous statement's closing. After the commit, the `bankLinesStored` hook hands the new
lines to the bank's matching.

**Payroll runs** (`imports/payroll.ts`). A run is stored once per administration, provider (`csv`) and run reference
(`finance_payroll_runs`). It gets one draft `payroll` proposal on the period's last day. Its lines are placed by what
they are, not by the provider's account codes: net wages on the `payroll_payable` account, wage tax on 1760, pension
on 1770, wages and charges on 4000, 4010 and 4020. They are added up per account, and what can't be placed goes to the
suspense account.

**The accountant's figures.** An audit file as reference replaces the month-end balances of its year. A VAT return
needs its period in the preview and replaces the earlier import of that period.

## Events and the apps

Finance's audit events are `finance.*`. They carry ids, counts and versions only.

Every change publishes `finance.changed` on the owner's `me:` topic. It names the administration and which areas
changed, for example `administrations`, `accounts` or `documents`. The client's handler invalidates every Finance
query, so every open screen reads again. A resync of the `me` topic refetches the Finance reads too.

Over the session, Finance ops arrive at minor 28. Every change is a secret op, never resent by itself. Reads that can
be long go through an export stream.

## Tests

`imports.int.test.ts` runs every kind of import through the routes. It covers:

- the same file twice, another file with the same figures, and a definitive balance after a provisional one;
- open items, and an audit file's month-end balances tied to the books to the cent after a month is closed;
- the same statements twice, balanced statements, and an unknown IBAN;
- a payroll run stored once with one draft, and a VAT return replaced;
- an import stopped mid-run that goes on after a restart;
- members and admins refused, and events without figures, names or IBANs.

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
