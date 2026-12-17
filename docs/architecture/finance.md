# Finance

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today. Decisions and their reasons:
[finance.md](../decisions/finance.md).

Finance keeps the books of the owner's businesses on their own Whombat. It runs beside the official books and never
writes to a bank, an accounting package or the tax office. Each **administration** holds the books of one legal
entity. Its facts (legal name and form, registration and VAT ids, fiscal year, start date, base currency, who files)
are stored on it. One box holds up to 50 administrations.

Built: the switch and who may use it, settings, the archive, document uploads and downloads, mail intake, dossiers
with their routing, questions and Inbox items, imports (opening balances, audit files, bank statements, payroll runs,
the accountant's VAT return), the bank link (the bank's lines through the owner's own Ponto integration), the ledger and the database's guards, booking proposals and bank matching, the
journal's trail, the reports with the VAT return and the comparison with the accountant, the assistant's tools, the
web screens, the archive shown in Files on web and phone, and Finance on the phone for its owner: the money, *Snap
receipt* and To do's questions one at a time (The phone). Everything else on the phone opens the web app.

## Where it lives

- Contracts: `packages/core/src/domain/finance.ts` (shapes, ids, limits, with quick-answer and accountant-report shapes
  in `finance-answers.ts`, the year-end checklist's in `finance-year-end.ts`, overdue-sales and tax/filing deadline
  shapes in `finance-deadlines.ts`, the trial balance, ledger and open items in `finance-ledger.ts`, the comparison with the
  accountant's figures in `finance-comparison.ts`, the bank link's in `finance-bank-link.ts`, and opt-in AI reading
  shapes in `finance-ai-reading.ts`) and
  `packages/core/src/contracts/finance.ts` (`api.finance`, one endpoint per operation, To do's and the overview's in
  `finance-todo.ts`, quick answers and the accountant's list in `finance-answers.ts`, the year-end checklist in
  `finance-year-end.ts`, tax and filing deadlines in `finance-deadlines.ts`, document uploads in `finance-uploads.ts`,
  the bank link's in `finance-bank-link.ts`, AI reading endpoints in `finance-ai-reading.ts`, the accountant's documents
  in `finance-accountant.ts`, and `FINANCE_ERROR_CODES`
  in `finance-errors.ts`). Pure helpers are in `packages/core/src/finance/`, including the chart template
  `chart-template.ts`, quick-answer rules `answers.ts` (with verified Dutch tax-office IBANs and
  current-account thresholds), the year-end checklist's rules `year-end.ts`, the ECB rates' pick, rounding and
  conversion `fx.ts`, Dutch filing-deadline and overdue-sales rules `deadlines.ts` (with `vatReturnAppliesForPeriod`
  as the single seam deciding whether a VAT period has returns), and AI report verification and totals rules
  `ai-reading.ts`, guided-start step and cutoff-date rules `start-guide.ts`, and the accountant's documents' rules
  (`accountant-taxonomy.ts` for the Dutch filings' entry points, concepts and Digipoort codes, `accountant-words.ts` for
  telling a document by its words and numbers, `accountant-groups.ts` for filings, versions and the business a file's
  numbers name, `accountant-findings.ts` for the comparison with the books). The assistant's tools are in `packages/core/src/contracts/mcp-finance.ts` and the single quiet
  AI-reading report tool `finance_document_report` in `packages/core/src/contracts/mcp.ts`.
- The session: `packages/protocol/src/session/finance.ts` (which ops change something, which read through an export
  stream), the Finance rows of `operation-safety.ts` and of `assistant-settings/finance.ts`.
- The server: `apps/server/src/finance/`. It holds:
  - `module.ts`: the switch (`financeEnabled`, `financeExisted`, `financeWasHere`), the owner checks, the owner's own
    turn, the owner's card, `financeRoute`, `financeCommand` and `financeError`;
  - `reads.ts`: the reads the routes and the assistant's tools share (dossiers, a document's text, bank lines,
    accounts, months, the ledger, open items);
  - `root-reads.ts`: the Finance reads and row projections used by the runtime's root socket (`financeBurrowId`,
    `listFinanceBusinessesForRoot`, `financeBusinessForRoot`, `mailTrialSettingsFromSources`), keeping all `finance_*`
    table queries inside Finance;
  - `roles.ts`: masking account roles a caller's session minor or this runtime doesn't know, and keeping them on saves;
  - `assistant/`: the assistant's tools (`tools.ts`), the words of the owner's cards (`cards.ts`) and its help with To
    do (`money.ts`, `digest.ts`, `answers.ts`, `add-document.ts`);
  - `archive.ts` and `uploads.ts`, and `shelf.ts`: the archive as Files shows it;
  - `documents/`: reading a document, dossiers, their questions and the cleanup of abandoned uploads;
  - `ai-reading/`: opt-in per-business AI reading (`models.ts`, `consent.ts`, `waiting.ts`, `scan-read.ts` and `scan-worker.ts`,
    `turn.ts`, `commands.ts`, `watch.ts`, `routes.ts`);
  - `routing/`: the administrations' facts as routing reads them, and a document's kind;
  - `inbox.ts`: Finance's Inbox items;
  - `todo.ts`, `overview.ts` and `deadlines.ts`: To do, each business's figures and resolved tax, KVK and handover dates
    (served by `routes/todo.ts` and `routes/deadlines.ts`);
  - `start.ts`: what starts with the server (`startFinance`), and `principal.ts`, Finance's own signer for the work it
    does by itself (reading documents, routing, drafts);
  - `ledger/`;
  - `imports/` (reading, cutting and running an import) and `bank/` (bank statements and their lines);
  - `counterparties.ts` and `status.ts`;
  - `hooks.ts`: the hand-offs between Finance's parts;
  - `booking/`: drafts from dossiers and bank lines, matching, proposals, quick answers (`answers.ts`,
    `answers-read.ts`, `answers-command.ts`, `answers-payroll.ts`, `look-answers.ts`), suspense clearing
    (`suspense-clearing.ts`), the journal's reads, and the payment a
    document's page names (`payment.ts`);
  - `fx/`: the ECB's reference rates ([ECB rates](#ecb-rates)): asking the ECB (`ecb.ts`), the stored rates and
    `finance_store_fx_rates` (`rates.ts`), the rounds that keep them (`refresh.ts`), the rate a document takes
    (`dossier-rate.ts`, `held.ts`) and as its page shows it (`page-rates.ts`), and a credit note's draft against its
    invoice (`credit-check.ts`, `credit-redraft.ts`);
  - `reports/`: balances, the VAT return, the comparison, the list for the accountant (`accountant.ts`,
    `accountant-checks.ts`), the year-end checklist's reads (`year-end.ts`) and the CSV files;
  - `accountant/`: the accountant's documents ([The accountant's documents](#the-accountants-documents)): the file
    readers (`formats/`, behind `readers.ts`), keeping a read (`store.ts`), filings and versions (`group.ts`), a ZIP's
    review (`batches.ts`), the comparison with the books (`findings.ts`), the owner's presses (`commands.ts`), the
    screens' reads (`reads.ts`, `rows.ts`) and To do's rows (`todo.ts`), served by `routes/accountant.ts`;
  - `vat-filing/`: a VAT return marked filed, its settlement and payment, and what to keep aside for tax;
  - `mail/`: the mail intake (`intake.ts`), its place in a folder (`cursor.ts`), its signer and its reads;
  - `bank-link/`: the bank link (see The bank link): Ponto's API (`ponto.ts`, `ponto-read.ts`), the provider seam
    (`provider.ts`), when it reads (`schedule.ts`), where the feed opens (`opening.ts`), which days settle
    (`settle.ts`, `days.ts`), the archived answers (`envelope.ts`), the reader (`reader.ts`), the pilot switch
    (`pilot.ts`), closing a month while it is behind (`close.ts`), its commands, views, Inbox items, counts and report;
    the guards between it and statement files are `bank/mixed-sources.ts`;
  - `commands/` and `routes/`, one file per area: settings, deadlines, documents, booking, bank, imports, reports, mail,
    year end (closed months have their commands in `commands/periods.ts` and their routes in `routes/settings.ts`).
- The tables: `apps/server/src/db/schema/finance.ts`, made by migration `0062_finance`. That migration also adds the
  journal's triggers in hand-written SQL. `0063_finance_dossier_problem` adds a dossier's `problem`.
  `0064_finance_details` adds a rejected draft's reason, a reversal's reason, a question's bank line, a statement's
  own lines (`lines_in_file`, `lines_total`) and the administration's chart template, all nullable.
  `0065_finance_entry_line_count` adds an entry's `line_count` and holds the deferred balance check to it.
  `0068_finance_import_identity` adds a statement's and a payroll run's `fingerprint` and the parts of an opening an
  import posted only partly (`finance_opening_gaps`), filled from what earlier imports kept.
  `0074_finance_draft_origin` adds a proposal's `origin`, `edited` and `lines_by` and a bank line's `transaction_count`,
  all expand-only with floors at the baseline.
  `0075_finance_roles_marker` adds nullable legal-form, VAT-filing, skipped-roles and bank-line `ignored_at` columns
  and serves as the `runtime_releases` marker (`FINANCE_ROLES_SCHEMA`) for the release gate guarding new account roles.
  `0077_finance_accepted_twin_pairs` records accepted twin pairs for numberless and cross-kind documents.
  `0078_finance_quick_answers` adds nullable `waiting_since` on `finance_bank_lines` and `finance_milestones` (seeding
  `c1_answers`), expand-only at baseline floors. `0081_finance_year_end` adds `finance_year_ends`, the owner's year-end
  answers per business and fiscal year (expand-only, floors at the baseline).
  `0082_finance_ecb_rates` adds the ECB's rates and what the box knows of each currency (`finance_fx_rates`,
  `finance_fx_currencies`, in `schema/finance-fx.ts`) and a proposal's nullable `fx_date`, expand-only at baseline
  floors.
  `0087_finance_deadlines` adds `finance_deadlines` (owner-entered notice, KVK and handover dates, notes and done marks),
  `finance_deadline_filers` (per-obligation filer overrides), `finance_opening_item_dates` (due dates carried from
  CSV and XAF opening receivable imports, kept per import and item) and the nullable
  `finance_imports.opening_dates_revision`, expand-only at baseline floors.
  `0098_finance_bank_link` adds the bank links (`finance_bank_links`, with the sealed client ID and secret) and the
  accounts each gives (`finance_bank_link_accounts`, with Ponto's last fetch, the day the link started from and why it
  last waited), a bank line's `provider_tx_id` and `provider_ref`, whether a statement's end time came without a zone
  (`finance_bank_statements.to_at_local`), and the pilot switch (`finance_module.bank_link_pilot`), all
  expand-only.
  `0100_finance_ai_reading` adds nullable `ai_reading` on `finance_administrations`, nullable `ai_read` on
  `finance_dossiers`, and `finance_ai_reads`, expand-only at baseline floors.
  `0101_finance_vat_filings` adds `finance_vat_filings` (a return marked filed, one live row per business and period)
  (with the earlier returns' corrections it took in, `included_corrections`) and `finance_tax_assessments` (the
  provisional assessments *Keep aside for tax* counts), `finance_vat_settled_periods`
  (the period a settlement by hand was counted for), a nullable `finance_dossiers.arrived_on` (the day the owner says a
  purchase document arrived) and a nullable `finance_proposals.rule_day` (the day the rule gave a draft), expand-only at
  baseline floors.
  `0110_finance_home_setup` adds a nullable `finance_administrations.ended_on` (the day a business stops) and the
  `default_vat_rate` and `supplier_choice` maps on `finance_counterparties`, expand-only.
  `0111_finance_setup_dismissals` adds `finance_setup_dismissals` (a fact of To do's setup list the owner left out for
  good, by business and key), expand-only.
  `0112_finance_before_start` adds nullable `before_start_at` on `finance_dossiers` (documents set aside as dated before
  their business's `startDate`, handled by `documents/before-start.ts`), expand-only at baseline floors.
  `0113_finance_setup_later` adds a nullable `finance_setup_dismissals.until` (the day a setup fact put off with *Later*
  asks again; null is left out for good), expand-only at baseline floors.
  `0143_finance_accountant` adds the accountant's documents (`schema/finance-accountant.ts`): ZIP reviews
  (`finance_accountant_batches`), filings (`finance_accountant_groups`), files (`finance_accountant_files`), their facts
  (`finance_accountant_facts`) and the findings the owner put away (`finance_accountant_finding_marks`), expand-only.
  `0144_finance_accountant_placed` adds a nullable `finance_accountant_files.placed_at` (when the owner put the file in
  a business), expand-only at the floors of 0143.
- The Inbox words: `apps/server/src/i18n/messages/finance.ts`, in English and Dutch.
- The client: `packages/client/src/finance/` (`@whombat/client/finance`): who sees Finance, a hook for every read and
  change, uploads, originals and the CSV export.
- The web app: `apps/web/src/features/finance/`, with its fixture world in `apps/web/src/app/financeFixtures.ts`,
  `financeFixtureAnswers.ts`, `financeFixtureBankLink.ts`, `financeFixtureDeadlines.ts`, `financeFixtureYearEnd.ts`,
  `financeFixtureAiReading.ts`, `financeFixtureTodoTop.ts`, `financeFixtureStart.ts` and `financeFixtureWorld.ts`, and its words in
  `apps/web/src/i18n/en-finance.ts`, `en-finance-answers.ts`, `en-finance-deadlines.ts`, `en-finance-link.ts`,
  `en-finance-year-end.ts`, `en-finance-ai-reading.ts`, `en-finance-setup.ts`, `en-finance-start.ts` and their `nl-` twins.

## Compatibility after an update

Finance owns the minimum schema for account roles, cash receipts, cost answers, money-in answers and AI reading
(`finance/release-gate.ts`, exposed as `services.financeGate`). Finance, automations, care plans, members and channel
access, and Find My check the same fallback release through `managed/release-compatibility.ts`. The manager identifies
that release and the server looks up
the schema it recorded at first start in `runtime_releases`. Each feature waits if the fallback is unknown or its
schema is missing or too old. The checks pass in development, in tests and on boxes with no release to go back to.

## The switch and the owner

`finance_module` holds one row per burrow, saying whether Finance is on. Every Finance route is written with
`financeRoute`. It first checks the caller with `financeOwner`: the caller must be the box's owner, a person who is
neither a member nor an admin. It then refuses everything except `finance.status` and `finance.setEnabled` while the
module is off (`finance_off`).

Every Finance command is written with `financeCommand`. It checks the actor again with `financeActor`. The owner may
act. Of Whombat's system signers only Finance's two may act, each for its own background commands (`SIGNER_COMMANDS`):
Finance's signer stores what was read from a document, starts and tidies opt-in AI reading turns
(`finance_start_ai_read`, `finance_tidy_ai_reads`), drafts bookings from ready dossiers and new bank lines, stores
the ECB's rates (`finance_store_fx_rates`) and withdraws open `paid_by_other` questions on own-account bank lines
(`finance_close_own_account_questions`); the
mail signer keeps a folder's place and records what it found. Any other system signer, or these for any other command,
is refused as `owner_only`. An agent may act only when the command's `assistant` option lets it: `direct` in the
owner's own turn, acting for the owner with no one else asking, or a card the owner said yes to (see
[The assistant](#the-assistant)). A command without that option refuses every agent; the switch and
the chart template are such commands. The command also re-checks the switch inside the transaction.

Members' and admins' sessions don't list any Finance op, so an op from them resolves to `unknown_op` before it
reaches a route. The finance-document upload and download streams run the same owner and switch checks.

The switch also cuts off what is underway. A read (`GET`) checks the switch again after its handler and answers
`finance_off` when Finance was switched off while it read; a change that committed while Finance was on keeps its
answer. A document download registers with `whenFinanceOff` before it reads the switch a last time and starts
sending, and switching Finance off stops every one still sending on the box (`stopFinanceDownloads`, after the
switch's commit), which reset with `forbidden`. The assistant's read tools check the switch again after they read in
the same way.

A refusal is an `ApiError` with its reason in `details.code`, from `FINANCE_ERROR_CODES`:

| Status | Codes |
|---|---|
| 409 | `stale`, `finance_off`, `proposal_problems`, `draft_outdated`, `needs_look`, `bank_line_mismatch`, `closed_period`, `name_taken`, `iban_taken`, `role_taken`, `role_hidden`, `in_use`, `has_draft`, `account_in_closed_month`, `no_retained_earnings`, `vat_not_eur`, `import_unfinished` |
| 403 | `owner_only` |
| 413 | `too_large` |
| 400 | `upload_mismatch` |
| 501 | `not_built` |
| 503 | `unavailable` (`details.code: 'look_timeout'` when approval's live `look` check passes its 2 s budget) |

A stale `expectedVersion` gets the object as it is now in `details.current`.

`finance.status` reads outside any transaction. It answers:

- whether Finance is on;
- whether the disk under the archive is encrypted: `true`, `false` or `null` for can't tell. `disk.ts` follows the
  mount's block device through `/sys` to a dm-crypt mapping, and the answer is cached for an hour. The settings page
  shows a note when the answer isn't `true`;
- each administration with the work waiting in it: open questions, dossiers to review (new, waiting for review, or
  unreadable), new bank lines, drafts, open differences, and the last closed month;
- the documents waiting in staging.

## Settings

`commands/settings.ts` creates and changes administrations, their chart of accounts and their bank accounts;
`commands/periods.ts` closes and reopens their months.

- **Administrations.** Creating one (unless explicit `chart: 'empty'`) and *Apply template* both resolve the chart
  template on the server via `templateForForm(formKind)`: `nl_eenmanszaak` for an eenmanszaak (the Dutch chart without
  `0500`, `0700`, `1800` or `9000`, with `0550 Eigen vermogen`, `0560 Privé-opnamen` as `private_withdrawals` and
  `0570 Privé-stortingen` as `private_deposits`) and `nl_small_business` otherwise (Dutch accounts with a `role` for
  those Finance books to by itself: bank, receivables, payables, VAT, transit, VAT settlement, corporate tax, suspense,
  rounding, the wage accounts and the rest), keeping only the roles `rolesFor(formKind)` allows and writing gated roles
  (`transit`, `vat_settlement`, `vpb_payable`, `private_withdrawals`, `private_deposits`) only when the rollback release
  gate (`financeGate.rolesReady()`) is open. The administration keeps the template's name (`chartTemplate`);
  a chart that started empty takes the name of the template applied to it later, and *Apply template* passes
  `protocolMinor` into `checkVersion` so stale 409 conflicts mask hidden roles. Assistant `add_administration` cards
  leave `chart` unset in stored command input so a rollback replays cleanly onto the chart the previous runtime knows.
  Each administration also records `formKind` (`bv`, `eenmanszaak`, `other`, or `null` while unconfirmed), `vatFiling`
  (`returns`, `mixed`, `unity`, `kor`, `exempt`, or `null` while unconfirmed), `vatCashScheme` (whether the tax office
  allows kasstelsel), and `skippedRoles` (cleared whenever `formKind` changes), all sent from `FINANCE_FORMS_MINOR` (39)
  upward and omitted below it. When `formKind` changes on an update and the release gate is open,
  `financeUpdateAdministration` automatically fills missing standard roles from `planDefaultRoles` (matching existing
  template accounts or adding free codes without touching bank-mapped or VAT-blocked accounts). Dated VAT scheme periods (`finance_vat_schemes`: non-overlapping `(starts_on, ends_on,
  scheme)` spans of `standard`, `kor` or `exempt`, sent as `vatSchemes` from `FINANCE_VAT_SCHEME_MINOR` (61) upward)
  are the source of truth; `vatFiling` mirrors the scheme of the later of today and the books' first day
  (`vatSchemeRefDay`, `vatFilingFromSchemes`), keeping `mixed` or `unity` while that day is `standard`, and every read and
  write keeps the stored mirror equal. No period starts or ends after that day (`future`), so a business set up ahead
  may start its first period on its first day. Saving `vatFiling` alone applies a dated change
  (`applyVatSchemeChange`), compared with the filing the periods give today rather than the stored copy: a first
  `kor`/`exempt` covers every day from `startDate` when no purchase was posted before, and otherwise needs the owner's
  `effectiveFrom` (Settings asks, and the strip once its `purchasePosted` says a purchase is booked, offering the books'
  first day); a change between `returns`, `mixed` and `unity` leaves the periods alone. An empty `vatSchemes` list is
  refused unless `vatFiling` is cleared with it. `loadVatSchemes` rebuilds the periods from `vatFiling` and
  `finance_admin_changes` when `finance_vat_schemes` is empty or behind an older runtime's edit, under the same rules
  (whether a purchase was posted before a first answer counts purchases reversed only later), and an explicit clear of
  `vatFiling` resets them; whether a purchase was posted before is read only for the changes a rebuild replays (every
  change of a business without stored periods, or an older runtime's change after them). Administration history sends
  `changed.vatSchemes` only from minor 61. When the periods or `vatFiling` change, `redraftForSchemeChange` (`booking/vat-redraft.ts`) makes again
  every rule-made, unedited purchase draft whose day moved between standard and KOR/exempt (a typed receipt's VAT
  decided again for its day first, `receiptForSchemeChange`, its bank line's payment following the new draft), each through
  `replaceUntouchedDraft` (`booking/drafts.ts`), which supersedes only the exact draft it read (still pending,
  rule-made, unedited, at the version read, its dossier still `proposed`) in one statement and stores nothing when that
  draft changed meanwhile; a sales draft keeps the VAT its invoice shows, other drafts stay, and live `look` holds the
  ones that no longer fit. Once after the update
  that brought dated schemes, `finance_redraft_for_vat_schemes` (`booking/vat-update-redraft.ts`, run through
  Finance's signer at start and when Finance is switched on for a box, one box's businesses at a time on its Finance
  lane) does the same for each business with a confirmed answer not caught up yet, as if it had no scheme before, makes
  its untouched purchase credit notes again by how their invoices are booked, stores its periods when none are stored,
  and sets `vat_schemes_caught_up_at` in the same transaction. That mark, not the stored periods (which a Settings save
  can write first), says it is done; a business made by this release gets it when it is made. Setting `formKind` keeps an untouched `legalForm`
  (`null`, empty, `B.V.` or `Eenmanszaak`) in step (`B.V.`, `Eenmanszaak`, or `null` for `other`) while leaving any
  other typed value alone.
  Every change is kept in `finance_admin_changes` with what changed, from what to what. VAT filing, VAT period, VAT id
  and VAT tax number changes carry the day they count from, which is today when none is given and never a later day (a
  change acts when it is saved, so a later day is refused). The base
  currency, the month the fiscal year starts in and the books' start date can't change once an entry exists (`in_use`,
  with the `field`). The base currency and the month the fiscal year starts in also stay while a year-end checklist has
  saved answers or went to the accountant, and the start date may then not move past such a year (`in_use`, `reason:
  'year_end_saved'`, `refuseWhileYearEndSaved`, with the years in the way, `fiscalYears`, and whether some answers are
  another legal form's, `otherForm`; the words name them and say to clear them in Reports → For your accountant first):
  the answers are stored per fiscal year, their amounts in the books' currency. Moving the start date earlier clears the looked-at mark on eligible `new` bank lines in the newly
  open range (those with no rejected, posted or live draft) and hands them to matching in the same command
  (`reopenBankLinesForMatching`), re-queues eligible `ready` dossiers in the newly open range for drafting
  (`reopenDossiersForDrafting`), and brings back the documents set aside as before the books that are dated on or after
  the new first day (`reopenBeforeStartDossiers`): the mark goes and each is planned again as on arrival, so one with
  nothing missing is `ready` and drafted like the others, and one that needs the owner waits in *Needs a look*. In a
  stopped business the open range ends at `endedOn`, and a document dated after it comes back without becoming `ready`
  and is routed again after the change commits (`routeWaitingAgainAfter`), so it never drafts there. The start date also stays while an opening import (`xaf` or `opening_csv`) hasn't
  finished: one running, or a part of the opening (its balances or its open items) an import posted only partly
  (`import_unfinished`, with the `part`; see Imports). A base currency, like a bank account's, must be one whose
  decimals core knows (`KnownCurrencyCode`).
  Each administration also has a nullable stop date (`endedOn`, `finance_administrations.ended_on`, gated at
  `FINANCE_BUSINESS_STOP_MINOR` 92 and omitted below it from administration reads, status summaries, change history and
  a refusal's details, `minor-details.ts`):
  the last day the business trades in Whombat, never hard-deleted. It may be earlier than `startDate` when a company
  stopped before Whombat's books began, is recorded in `finance_admin_changes`, triggers re-routing (`ROUTING_FIELDS`)
  and refreshes Inbox and Overview; clearing it or moving it later reopens eligible `new` bank lines in the reopened
  span (`reopenBankLinesForMatching`). Mail sources continue listing stopped businesses so pre-end documents can still
  arrive.
- **Chart.** A chart change upserts accounts by code. It also carries the day it counts from (today or earlier), and
  it raises the administration's version. A role other than `bank` belongs to one account per administration; accounts that change
  roles in one save let go of their old ones first, so two can swap. Applying the template again adds only the
  accounts the chart lacks (and only the roles `rolesFor(formKind)` allows and the release gate permits). A role another
  account already plays stays with that account. Setting or changing a role is checked against `roleFitsAccountType`,
  `rolesFor(formKind)` (`role_account_type`, `role_not_for_form`), form confirmation for form-specific roles
  (`form_unconfirmed` for `vpb_payable`, `current_account`, `private_withdrawals` and `private_deposits`), and
  `financeGate.rolesReady()` (`not_built`, `roles_not_ready`) for `transit`, `vat_settlement`, `vpb_payable`,
  `private_withdrawals` and `private_deposits`; keeping an account's stored role is never
  refused, and assigning a skipped role clears it from `skippedRoles`. Reports read an account's
  type and role as they are now, so a save that would change what they already show is refused (`in_use`, with the
  `accountCode` and `field`): the type of an account with lines; the receivables or payables role of an account with
  open-item lines, or that role given to one; a VAT return role of an account with lines, or that role given to one;
  the retained-profit role while it holds an earlier fiscal year's result; and giving or taking `transit`,
  `vat_settlement` or `current_account` on an asset account carrying any posted line with a VAT code other than `none`
  or a VAT base (`in_use`, `reason: 'vat_role_in_use'`). Any other role change is refused while a closed month carries
  the account's balance (`account_in_closed_month`, with the `month`), except giving `transit`, `vat_settlement`,
  `vpb_payable`, `current_account`, `private_withdrawals`, `private_deposits`, `payroll_payable`, `wage_tax_payable` or
  `pension_payable` from no role to an
  account (none of which financial statements, open items or the VAT return read). Moving `current_account`,
  `vat_settlement` or `transit` off an account with a non-zero balance returns that balance in `leftBehindBalances`.
  Changing `formKind`, changing an answer's role, or renaming or closing `1760` or `1770` supersedes unedited pending
  answer drafts that no longer fit (`booking/answers.ts`), freeing their bank lines back to `new` and returning
  `freedAnswerDrafts` (edited drafts stay). An account a bank account is booked on stays an asset with
  the `bank` role or none, whether or not anything is booked on it (`in_use`, with the `field` and the
  `bankAccountId`). Every computation reads each account's stored role; where accounts leave the server (the chart
  routes, `listAccounts`, `ledgerOf`, `finance_overview` and `finance_report`), `maskAccount` (`roles.ts`) sends as
  none any role the caller's session minor or this runtime doesn't know (`ACCOUNT_ROLE_MINOR`: `transit`,
  `vat_settlement` and `vpb_payable` open at minor 39; `private_withdrawals` and `private_deposits` open at
  `FINANCE_EENMANSZAAK_MINOR` 43). On a chart save the
  route passes the caller's session minor, and `resolveAccountSave` runs before any diff or check: a save sending none
  keeps a stored role the caller or runtime can't see, while replacing such a role or changing that account's type is
  refused (`role_hidden`, with `accountCode` and `field`); visible roles clear as normal. The VAT return counts none of the bank's lines, so the `bank` role comes to an account no bank
  account is booked on, or leaves one, only while it holds no posted line the return would read: one with a VAT code
  other than `none` or a VAT base, or any line of revenue (`in_use`, `field` `role`, `vatBooked`, and `bank` saying
  what the change would make it).
- **Bank accounts.** One administration per IBAN on the box, each booked on one of that administration's asset
  accounts, with the `bank` role or none. A bank account added on, or moved to, an account that isn't the bank yet (no
  `bank` role, no bank account on it) makes it the bank, so it is refused while that account holds a line the return
  reads, as above (`in_use`, `field` `accountCode`, `vatBooked`): the return would lose purchases it already counted,
  closed months too. Posting keeps VAT codes off the bank, so an account a bank account leaves counts nothing new. Once
  a statement is in, its IBAN, currency and ledger account stay (`in_use`); its name may change. A change may carry the bank account as the device showed it (`expected`); one that
  differs from now is refused as `stale` with the bank account as it is now. Adding a bank account or changing its IBAN
  schedules Finance's signer to withdraw any open `paid_by_other` questions on lines that now name another of that
  business's own bank accounts (`bank/own-accounts.ts`; the same sweep runs on server startup and when Finance is
  switched on).
- **Months.** Months open by default. Closing one writes a `finance_periods` row; closing it again changes nothing.
  No month closes while an opening import is unfinished (`import_unfinished`), since that would make half an opening
  count as final. Reopening needs a reason. Approved proposals dated in a reopened month that weren't posted yet go
  back to draft, and eligible `new` bank lines in that month (those with no rejected, posted or live draft, and none
  after a stopped business's `endedOn`) have their looked-at mark cleared and are handed to matching
  (`reopenBankLinesForMatching`).
- **Tax and filing dates.** `deadlines.ts`, `commands/deadlines.ts` and `routes/deadlines.ts` (`finance.deadlinesList`,
  `finance.deadlinesSet`, `finance.deadlineFilerSet`, owner-only with no assistant tool) track what applies to each
  business, who files it (`finance_deadline_filers` overriding the business's `officialFiler`, including on Reports →
  VAT) and by when (`finance_deadlines`). Obligations appear with VAT (`vat`) and accountant handover (`handover`)
  first, followed by income tax (`ib`), corporate tax (`vpb`) and KVK annual accounts (`kvk`). Applicability follows
  `formKind`, the single VAT-return seam `vatReturnAppliesForPeriod` and filers. Each VAT period is judged by the
  settings in force for it: `loadBusinessDeadlines` reads the dated `vatPeriod` and `vatFiling` changes
  (`finance_admin_changes`, `loadVatHistories`) and the dated VAT scheme periods (`loadVatSchemes`), the seam says
  whether the business filed returns during the period's days from the books' first day on (`kor`, `exempt`, `unity`
  and non-euro books have none; a period wholly before the books has none; with dated periods they decide which days
  are KOR or exempt, `standardVatSpans`, and the filing history only which standard days file under fiscal unity), and
  `standardVatDueDate` gives a date only to a period of the cadence in force at its end. A first
  answer to how the business files VAT (a `vatFiling` change from not set, and a cadence saved with it, as the strip
  saves them on the day it is pressed) holds from the books' first day, except a first KOR or exemption answer saved
  after a purchase was posted (`firstPostedPurchaseAt`), which holds from the day it counts from. A cadence change
  (`vatCadenceChangeStart`) holds from the books' first day when it counts from that day or earlier, else from the day
  it counts from when that is the first day of a period of the new cadence (the tax office's letter), else from the next
  day that begins a period of both the cadence in force and the new one, so a change saved on 4 December from yearly
  to quarterly starts on 1 January. The cadence in force is read from the changes started by then (`vatCadenceOnDay`,
  `vatCadenceForPeriod`): a save replaces a change not started yet and is not measured from it. So after a
  switch the old cadence's last return keeps its standard date and reminder (the Overview's VAT line stays on its
  period until the new cadence starts), no month or quarter of the new cadence is
  made up for the old days, and the last return before KOR or an exemption still reminds. VAT applies while the period
  holding the later of today and the books' first day, or the one before it, has a return, a standard period is
  still shown or an open stored VAT row applies; a single VAT row is blocked only when its own period has no return.
  Rows of a `not_applicable` obligation stay in storage so Settings can list them with *Remove*, never remind or appear
  in To do, Inbox or Overview, and refuse new dates. Whombat computes only standard Dutch VAT dates (monthly/quarterly
  last day of the following month, yearly 31 March; walking back from today's period of each cadence across the
  14-day overdue window so monthly filers keep overdue reminders across month boundaries) and treats them as not
  moving for a weekend (`weekend`, `payByDate`); an owner-entered notice date always wins over the standard date and
  survives filing-cadence changes. New VAT dates validate against the cadence in force for that period, and years
  outside `1900–2999` are refused. When a business has `endedOn`, obligations, VAT return periods and report periods
  keep the period or fiscal year holding `endedOn` (none when `endedOn < startDate`) and stop after it
  (`deadlinePeriodAfterEnd`), refusing new dates past the end while still allowing clearing. Without `period`, each business's list carries its VAT return periods (`vatPeriods`,
  `vatReturnPeriods`) and the VAT report's periods (`reportPeriods`, those of the cadence in force begun by today,
  whatever the filing, `vatCadencePeriods`), newest first, at most 400 each, read from the whole dated history; the
  Overview, To do and Inbox reads build neither. The Settings editor offers the return periods from three years back
  (`noticeVatPeriods`), also beside the reason VAT doesn't apply now, so a notice for the last return before KOR can be
  entered. IB, VPB, KVK and handover dates are entered by the owner or accountant from the
  notice or agreement (broken fiscal years label VPB and KVK periods as `YYYY/YYYY+1`). Marking a period done records
  `done_at` (Whombat files nothing); clearing a date, note and done mark deletes the row; *Use standard date* keeps the
  note, and the editor of a row with a standard date saves with the date left empty, so the note can be changed or
  cleared (*Save* stays off while nothing was entered). A done row keeps its date in Settings also after its
  obligation stops applying; a row without a date shows its notice's. `deadlinesList` keeps all open rows plus the most recent done rows inside the 200-row contract cap
  (`capDeadlineList`); with `period` it answers only that period's rows, outside the cap, which is how Reports → VAT
  reads its own period's date, notice and filer and how `deadlinesSet` answers its row. Signed audit events
  (`finance.deadline_saved`, `finance.deadline_filer_saved`) carry only ids, kind, period, filer and booleans, never
  free-text notes or amounts.

## The archive and documents

Originals live under `$WHOMBAT_HOME/finance/` in the attachments' content-addressed layout (`sha256/ab/cd/<sha256>`),
with its own `.staging` folder. Partial session uploads sit in `.partial`. Nothing ever deletes an original. An hourly
round removes only what abandoned uploads left: `.partial` files of uploads that are stored, expired or unknown (with
their resume rows), and staged files older than six hours (`documents/leftovers.ts`).

Box backups carry the folder in the `home` source (the coverage class `finance`), without `.staging` and `.partial`.
Each checkpoint reads every `finance_documents.path` in the database snapshot and records their count and digest in
its signed manifest. A document the database names but the box no longer has is a gap the manifest, the backup status
and the backup list name; the rest still goes up. A restore check (`finance`) hashes every original against its name,
compares the restored database's set with the manifest's and checks each one is there. The apps count missing
documents among the files that weren't on the box (`incomplete.attachments`, with `incomplete.finance` beside it), so
an app that doesn't know Finance still shows the gap. Code: `appliance/backup` (`pgtool.ReadFacts`, `checkpoint`,
`restore.verifyFinance`, `coverage`).

A backup file (Settings → Backups, `apps/server/src/backups/`) holds no Finance data, but its messages may hold the
assistant's Finance answers and its Hermes homes sessions with what Finance gave back. A Finance answer's record carries
`finance: true`, and so does a Finance file's record in the Files list (one on a Finance answer or card, or one that was:
`attachments.finance`); each `hermes_home` record carries it when the box ever had Finance, in the file's snapshot or in
the running Whombat once the runner has packed the homes (`financeSince` in `collect/source.ts`), since the homes are
packed after the snapshot (both optional members in `@whombat/core`'s backup records). A file holding either is written as schema 9 (`CollectOut.schemaVersion`,
`backupSchemaVersionFor`), which a release before Finance refuses as `newer_format` rather than drop the mark; a file
without it stays 8 or lower. A restore puts the mark back on the message, so it stays unsearchable and reads as the
fixed line elsewhere, and either record writes a switched-off `finance_module` row when there is none
(`financeWasHere` in `module.ts`), so the rules for a box that had Finance hold there too. The runner puts a home in
place outside the restore batch's transaction, so for a marked home that row is committed first, in a batch of its own
(the `guard` phase, `guardMemories` in `restore/memories.ts`). A Finance file comes back with its mark, on its message
or saved straight into Files (`restore/files.ts`, `restore/messages.ts`). Bringing something back from
an opened backup (`backups/look/`) runs the same collectors against the backup's own database, which keeps the schema
it was made with: the collectors read a mark only where that database has its column (`hasFinanceMark`), so every
message of a backup from before Finance is unmarked, and the files of one from before files kept a mark of their own
are marked by their messages alone. Going back to a release without Finance isn't blocked (its migrations
are `expand` only): that release treats Finance answers like any message.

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
   and checks its size and sha256 against the reservation, then commits `finance_store_upload`, which refuses a
   reservation that ran out while the bytes were staged (`upload_mismatch`). The stream's
   `stream_done` carries the stored document and whether it was a duplicate. A file that doesn't match starts over
   from the first byte.

`finance.documentsGet` answers a document with its sources and dossiers. `finance.documentsContent` answers its text
per page once extraction has read it; until then the status is `pending`. A download stream of
`{type: 'finance-document', documentId}` sends the original, resumable by range. It is served as its own type when
that is PDF, XML, CSV, plain text or a common picture, and as plain bytes otherwise.

## Documents in Files

Files shows the archive as a folder of its own, Finance, for the owner while Finance is on, on a box at session minor
32. Files only shows it: the documents stay Finance's, open and download through the same `finance-document` stream,
and nothing there renames, moves or removes one.

`shelf.ts` works out where each document sits; nothing is stored for it. One query places every document: a dossier's
documents in the dossier's business (none: staging) under a folder by its kind (`purchases` for purchase invoices and
their credit notes, `sales` for sales invoices and theirs, `receipts`, `other` for kind other or not an invoice, while
documents set aside as before the books with `before_start_at` stay in their kind's folder and carry `beforeStart: true`
from session minor 94), and
an import's file in the import's business under `imports`. A copy marked duplicate is left out, and so are mail Finance
put aside and a document nothing placed yet. A document's day is the invoice date Finance read, else the day it arrived on the box's clock; its
calendar year is the year folder. `finance.archiveTree` counts per business, year and folder (every business, one
without documents too, staging last when it holds any); `finance.archiveList` pages one folder, newest day first, with
the dossier or import each document belongs to and who an invoice is from or to.

Adding a file in Files is an upload like any other. In `other` it goes with purpose `keep`: once read, `intake.ts` makes
it a dossier that is no invoice (kind `other`) in the business it was added in, or in staging, asking nothing and
making no supplier; its text is kept, so *Reopen* starts from it. On a box at session minor 62, anything added in
`receipts`, and a photo added at the top, in a business, a year or staging, goes as `receipt` (a receipt dossier in
that business, see Receipts and own money). Elsewhere it goes as `dossier`, with the business as a hint, and Finance
files it as it reads it. `imports` takes nothing. A photo's metadata never goes up: the web cleans every photo by its
contents (`@whombat/client/finance/photo`), the phone converts every photo to JPEG first.

The apps share the rules in `@whombat/client/finance/files`: when the folder shows (`financeFilesShown`, and a business
exists), its addresses on the web (`/files/finance/<business|staging>/<year>/<folder>`), the levels (`shelfYears`
adds this year, `shelfFolders` the four folders a file can go into, empty or not) and what an upload at a place is for
(`shelfUploadPurpose`, told whether the file is a photo and whether the box knows receipts). Finance's own *Add →
Invoices or receipts* and Documents' drop zone take the rule for a file added at the top (`uploadPurpose.ts`): a photo
goes as `receipt` once the box knows receipts, anything else as `dossier`.
The web's screen is `apps/web/src/features/files/FinanceFilesScreen.tsx`; the phone's is
`apps/mobile/src/screens/FinanceFilesScreen.tsx`, which adds a file, a photo from the library or one taken with the
camera, and opens an original through the share sheet. It converts every photo to JPEG (scaled to 2048 pixels on its
longest side when larger), a photo chosen as a file included, which drops its metadata; a photo it can't convert isn't
sent, and its row says so.

## Dossiers, routing and questions

A **dossier** is one invoice, credit note or receipt, with the documents it came as. `startFinance` (called with the
server's other services) registers the listener that reads each stored document into a dossier, and an hourly round
that reads what a restart left unread. A document already in a dossier is skipped, and so is one that came only as an
upload meant for an import.

**Reading** happens outside any transaction (`documents/read.ts`):

- A UBL invoice or credit note (XML) gives its fields, each with the element it came from. Its embedded files stay
  inside it. A credit note's amounts are positive: an `<Invoice>` with type code 381 that writes them with a minus sign
  has every amount turned round. Amounts are read only in the document's currency, to that currency's decimals: an
  amount in another currency leaves all of them unread, and so do a currency whose decimals core doesn't know and an
  amount with more decimals than its currency has (zeros past them are fine). The VAT is the tax total in the
  document's currency, or the only one when it names none; one in the accounting currency is left alone. A date is
  read whole (`ublDay`): a day with at most a time zone, or a date-time on that day; one with anything else after it,
  or that isn't a calendar day, is left unread.
- A PDF gives its text page by page, from the PDF reader's worker, and `pdf-fields` (with `pdf-parties` for parties and
  addresses and `pdf-totals` for totals) guesses the fields from it, each
  with its page and words. Its currency is read from summary/total lines first (stripping parenthetical equivalents),
  else the whole text: a euro, dollar or pound mark or code (including codes glued to digits and the word `Euro`), else
  the first currency code core knows. Amounts are read with that currency's decimals (including whole-euro `,-` notation
  in euros, none in yen where `1,500.00` is 1,500, three in dinars), ignoring amounts explicitly tagged in another
  currency.
- The worker also gives each page as it looks (`pageRows`): what stands at one height is one line, left to right,
  without dotted leaders. A label whose value the text has elsewhere (Google draws a column of values before their
  labels) is read from those lines; the stored text is tried first, and only the text is kept. Labels wrapped mid-word
  across two lines (`Factuurnumm` / `er:`) are rejoined, and a label inside a multi-column header row aligns with its
  column on the line below.
- Whose a VAT id, KVK number or IBAN is comes from the words on its line or the block a heading opens (`Factuur aan`,
  `Factuuradres`, `Bill to`, `Buyer`, `Supplier`, `Seller`, `Afzender`, `Factuur namens`, …); a bare `Aan`, `Klant`,
  `Afnemer`, `Customer`, `Buyer` or `Seller` opens one only as a heading of its own, never in a sentence or label (`Aan
  u geleverd:`, `Klant naam:`). Visual rows are also scanned for VAT and KvK numbers split across lines in the PDF
  stream, and when stream order places a company inside the buyer's block that visually sits above it in `pageRows`,
  `pageRows` decides the buyer's block. Of several buyer blocks, the invoice address's counts (`Factuuradres` over
  `Klant:`). A block's name is its first line with a legal form before the street (`Voorbeeld Holding BV` under a
  contact person), else its first line, without a label before it (`Eindgebruiker:`); a label alone (`Ship to:` beside
  `Bill to:`) is no name. Once the buyer's VAT id is read, the one other VAT id after a VAT label is the supplier's,
  named by the nearest line with a legal form above it; a buyer's VAT id is never worked out that way.
- The reader is given the owner's businesses (`knownBusinesses`: VAT ids, VAT tax numbers, KvK numbers, names and
  addresses). One of their addresses under a person's name or under none is the buyer's address, never on the owner's
  own sale or in an issuer's footer. Their identifiers and their names with a legal form are the buyer's wherever they
  stand, once someone else is plainly the other party or the buyer's identifiers are the owner's, or the name heads an
  address on an invoice none of the owner's numbers say they issued; next to an IBAN or KvK footer they stay the
  supplier's, unless that line holds only someone else's numbers (the supplier's KvK right above the owner's name). One
  of their names on a line of its own with a street and a postcode line under it is
  the addressee also without its legal form (`Voorbeeld Holding`, which routing then only suggests). The buyer's address
  is the street and postcode line right under that name, its city ending at another column's label (`BTW nummer:`). Then
  the one other VAT id and KvK number are the supplier's, named by the nearest company name that isn't the owner's, a
  bank in bank details or a factoring/cession party (`legalNamesIn` in core finds the names inside a line, including
  `&`, particles, digit-led brands, Belgian `CVBA`, a trade before the form as in `Voorbeeld Wevers notarissen B.V.`,
  and glued VAT-id prefixes, without a label before it such as `ADRES`).
- Whoever the buyer is, a supplier still without a name gets: first, the company name with a legal form nearest its VAT
  id or KvK number (else the ones nobody else's), ten lines above them to three below, never the owner's, the buyer's,
  one in the buyer's block, a bank in bank details or a cession party; else a bare name above its street and postcode
  (3-line, 4-line `Street / City / Postcode`, or single-line footer) next to those numbers; else, when no anchored
  legal names tied, a lone non-buyer legal-form company name starting its own line (foreign invoices without a
  recognised VAT id); else a unique non-buyer/non-owner letterhead address block on page 1 when supplier numbers appear
  elsewhere on page 1; and as a last resort when the letterhead is an image only, the bare website or non-freemail
  email domain inside the supplier's registration block. Two names as near and as frequent leave it empty.
- The totals are the amount without VAT, the VAT and the total that add up at a rate of VAT that exists
  (`formats/pdf-totals.ts`), from the lines that sum the invoice up (`Factuurtotaal`, `Factuureindbedrag`,
  `Totaalprijs`, `Totaal door u te voldoen` and data rows under VAT/summary table headers among them); multi-column
  item headers are skipped for scalar totals, included-VAT parentheticals are ignored as VAT lines, and what is still
  owed (including paid-to-zero `Te betalen € 0,00` and `Restbedrag`) is read apart from the invoice total. With one rate
  that charges VAT, a gross-priced `Subtotaal` right above a matching `Totaal` and explicit rate settles, and the VAT
  may be that rate of the base its own line names (`BTW 21% over 10.783,70`): the rest of the amount without VAT is a
  group at 0% (a fee, leges). A credit note says so in a title, and an invoice whose total is below zero without
  opposing positive net or VAT (an energy bill that pays out, a trade-in credit) is one too, its amounts positive. An
  annex (`Factuurbijlage`) is no invoice, a document that writes the word inside another (`verzamelfactuur`,
  `factuurDatum`, never a pro forma) or labels an invoice number (`Factuur-nr.`, `Declaratienummer`,
  `Creditfactuurnummer`, `Invoice ID`) is an invoice, an invoice number in two parts (including zero-padded sequences)
  keeps both, day-first comma dates (`05 May, 2026`), `Issued at` and `Date due` are read, and without a date label the
  date beside or alone right under the invoice number is its date. The reader's version is kept on the dossier
  (`extractor_version`, `pdf-text-8`).
- An invoice that says the VAT is shifted to the buyer (“btw verlegd”, “omzetbelasting verlegd”, “reverse charge”;
  “verlegd” only beside “btw” or “omzetbelasting”) and charges no VAT keeps that line as evidence on its VAT groups.
  Between a Dutch supplier and a Dutch buyer (VAT id, else address country, else IBAN prefix) the groups get
  `nl_reverse_charge`, so the draft books the VAT due (a UBL file says the same with its `AE` category); with a party
  abroad or one the reader can't place they get `review`, which only a reverse-charge code the counterparty taught
  fills, never a VAT-free one, also when the group names the Dutch rate the buyer charges itself (“btw 21% verlegd”).
  A UBL `AE` group whose buyer or supplier can't be placed stays on `review` the same way. The sums check accepts a
  reverse-charge or `review` group at VAT 0 whatever its rate, so such an invoice is drafted and asks about its VAT in
  Look.
- A PDF without text (a scan) or a picture gets no deterministic fields (there is no local OCR). When its business has
  opted in to AI reading, Finance hands it to an isolated quiet AI reading turn (see
  [Reading photos and scans with AI](#reading-photos-and-scans-with-ai)); otherwise it waits for the owner.
- What Finance **leaves alone** (`documents/leave-alone.ts`) is normally never stored: the mail intake asks first (see
  Mail intake). It is an *unknown document*, from the inbox or all received mail only: text that doesn't read like an
  invoice, whoever sent it, or a document without text from a sender (`sender` in the mail source's ref) nothing was
  kept from. Core's `readsLikeInvoice` reads like an invoice when it has an amount and an invoice's mark (a number, a
  date, VAT, a VAT id or a payment reference) and its first page with text says what it is: a bill's word or label
  there (Dutch, English, German, French, Italian or Spanish, `Factuurnummer`, `Verkoopfactuur`) makes it one; a legal or
  company document named there and no bill (a deed, *akte*, *proces-verbaal*, *notulen*, *statuten*, an extract from
  the trade register, *jaarrekening*, an employment contract or a lease, in Dutch or English) makes it none, whatever a
  later page says; a bill's word only further on counts only with an invoice's totals (a total with its VAT or its
  amount before VAT). Without pages Finance's document type says it. Or it is a *private invoice*: by mail, from a
  supplier marked private (below), naming none of the source's businesses (routing asks with `no_evidence` or
  `not_ours`) and not a sale. An upload, mail in the owner's own label or folder and a UBL file Finance could read are
  never unknown. A document stored before the answer changed is **put aside** when it is read: a `not_invoice` dossier
  with `set_aside_at` (and `private_at` for a private one), kind `other`, without business, supplier or questions,
  before any routing (`finance_store_extraction`).
- **Once after an update that leaves alone more** (`documents/aside-after-update.ts`, `LEAVE_ALONE_RULES`, marked per
  box in `finance_milestones` as `left_alone:<version>:<box>`), at the start and when Finance is switched on, one
  command signed by Finance (`finance_put_aside_after_update`) judges again the documents stored before: one from the
  inbox or all received mail that is an *unknown document* by today's rules is put aside the same way (no business,
  supplier, kind, questions or booking; Whombat's own untouched draft goes with it), read from its kept pages and
  fields. Only one nobody touched: still waiting (not booked, set aside, private or before the books), one PDF with
  text that is no receipt the owner added, nothing filled in or chosen by a person, the assistant or AI reading, no
  question answered, no draft but Whombat's untouched one, and no `finance.dossier_changed` of it signed by the owner
  or the assistant in the audit log (a *Reopen* included).
- The owner's dossier action **`private`** says an invoice is for none of the businesses: it is put aside the same way,
  with `private_at`, its questions answered, out of the business it was in (if any), and its supplier (a purchase's
  counterparty, or an unknown kind's) gets `finance_counterparties.private_at`. Only a supplier Finance could tell is
  remembered, never a sender's address.
- Lists leave what is put aside out except with `aside` (`counts.aside`, each with its mail's `sender` and `fileName`,
  and `private` for a private one); the owner's reopen clears the marks, the supplier's too for a private one, and
  works the dossier out as below. From then on its sender is known.
- Whatever goes wrong becomes a fixed `problem` on the dossier: `pdf_broken`, `pdf_password`, `pdf_too_slow`,
  `xml_malformed`, `not_ubl`, `unsupported_type`, `no_text`, `too_large` or `missing_file`.
- A value that doesn't fit the contract is left empty.

Then one short command, `finance_store_extraction` (`documents/intake.ts`), runs as Finance's system principal. It keeps
the pages' text and works out the dossier:

1. Its **kind**: a sale only when the seller block names one of the owner's businesses and the buyer block doesn't
   (`routing/facts.ts`).
2. Its **administration**, by core's `routeDossier` over the businesses the document's sources allow. A mail source
   lists them in `source_ref.adminIds`; an upload allows all, and its `administrationId` only puts that business first
   among the choices. A stopped business (`endedOn`) is ignored whenever the document has no issue date or its issue
   date is after `endedOn` (`administrationActiveOn`), across names, former names, addresses, VAT ids, VAT tax numbers
   and KVK numbers, except that its name on the document still keeps a shared address from deciding for a sister
   business that lets the address decide (`matchByAddress`), so that one asks; documents dated on or before `endedOn`
   still route to it normally. “Which business?” offers it the
   same way: To do's row, a group's card and the document's page list only the businesses `administrationActiveOn`
   allows for the invoice's day (a group, for each of its invoices). Routing reads only our side of the document: the buyer on a purchase, the seller on a sale. A
   business's VAT tax number counts as its VAT id (a BV's is the same `NL…B01`, and owners often fill in only one). An
   invoice dated before a business changed its VAT id is compared with the VAT id the business had that day (from
   `finance_admin_changes`, read by their days: the change saved last counts from its day on, and before every change's
   day the business had the VAT id its first saved change started from). An address matches by its postcode and house
   number, the letter after the number too when both write one (`12G` is not `12H`). A business the owner lets its
   address decide (`matchByAddress`, off by default; the business form's “Recognise invoices by address”, with the
   business's other addresses below its first) gets an invoice sent to one of its addresses without its name (rule
   `buyer_address`), unless a name on the invoice points to another business or two such businesses share the
   address. An app below minor 41 gets that rule as none and never sees the field. An invoice billed to a business's
   full legal name with its legal form (the form the name carries, else the business's legal form) is that business's
   wherever it was sent (rule `buyer_legal_name`), also to another business's address (two businesses in one building)
   and also when a VAT id or KvK number on the invoice belongs to none of the owner's businesses (keeping that id in
   the evidence), as long as no known id points to another business. A company's legal name written without any form
   (`Voorbeeld Holding`) is that company's too, unless the address is another business's or an unknown id is on the
   invoice; never a sole trader's (`eenmanszaak`), whose name is a person's, and never a business whose form isn't
   known. A name with another form (`C.V.` for a `B.V.`) or one matching several businesses still asks. An app below
   minor 66 gets that rule as none. A VAT id or KvK number of one business beside another business's full legal name
   with its legal form asks (`conflict`): a supplier may keep one business's VAT id under another's name, after a
   merger say.
3. Its **supplier or customer**, from the other side, through `findOrCreateCounterparty` (see The ledger). A purchase
   whose text names no supplier may get its name from its payment or its mail first (“Who it is from”, below).
4. The **same invoice in the other format**: a UBL file and a PDF that came with the same mail, or have the same
   supplier, kind, number and total, make one dossier (document roles `ubl` and `pdf`). Nothing the two say may
   differ: the party, the currency, the kind, the number and the total. Only the same number makes them one invoice;
   without it (a scan, an invoice without a number) they pair only when the mail holds no other document. The UBL file's fields win
   unless a person set them. When booking already drafted from the PDF's text and that draft is the only proposal,
   the draft is superseded and booking drafts again from the UBL file.
5. A **credit note's document**: the live invoice (or receipt, for a purchase credit note) of the same supplier with
   the number it names, linked through `related_dossier_id` when exactly one fits (using the shared candidate query
   `creditedInvoiceCandidates` in `booking/facts.ts`). A credit note that came first is linked when its invoice or
   receipt arrives. A dossier that moves to another business keeps its link only while the linked document is in the
   same one, else takes the document its number names there; credit notes in another business stop pointing to one that
   moved (`documents/save.ts`).

Each save goes through `documents/save.ts`, which plans the dossier first (`documents/plan.ts`):

- A dossier with a problem is `error` (`needs_review` for a scan) and asks `unreadable`.
- **Twins** (`documents/twins.ts`). Live dossiers in the same business and counterparty are compared within a kind
  group (`purchase_invoice` and `receipt` together; `sales_invoice` and each credit note kind apart): two numbered
  documents match by normalized number (same-kind or cross-kind); a numbered and a numberless document match when
  currency, gross total (`totalGross`, else `amountDue`) and issue date all match; two numberless documents are never
  held as twins. Candidates walk same-kind numbered twins first, then others, oldest first. A match becomes `duplicate`,
  points to the twin with `duplicate_of`, and asks `possible_duplicate` (a booked document is never marked), unless
  Finance can tell for sure (below). The status is planned before the row is written, so the unique index that keeps
  one live invoice per kind and number never refuses.
- **Copies Finance settles by itself** (`documents/copies.ts`). It settles a twin without asking in two cases: the same
  mail (the same `messageId` and `connectionId` among their sources) holds both, with the same business (or the copy
  still waits for one), supplier, kind group, number, currency and total, and the same issue date, or exactly one of
  them reads as a payment receipt dated on the invoice's day or up to 45 days after it; or another mail sent the same
  invoice again, with the same business (or both still wait for one), supplier (or neither has one yet), kind, number,
  currency, total and issue date and the same whole text (each document's page count known, text on every page,
  nothing cut at the reader's limit, the same page for page, whitespace made even). Twins need a business and a
  supplier, so where one of them is missing the same whole text is looked for on its own (`sameTextAgain`): the oldest
  earlier live document in the same place, with the same supplier or neither one, makes it its quiet copy, so an invoice
  mailed twice asks “Which business?” once (its copy follows it there) or waits for its supplier once. A copy without
  a supplier stays quiet when its original is named later (`stillCopyOf` takes its supplier as none or the
  original's). Two documents without a number never settle by themselves, and everything else that is a twin asks. A payment receipt is told by page 1's stored text: the first title near the top decides (Receipt,
  Betaalbewijs, Kwitantie, Ontvangstbewijs and the like make it one; Invoice, Factuur and the like at the start of a
  line, alone, with the invoice's own number or with other words after it, make it none, also when a paid invoice
  prints “Date paid” and “Amount paid”; a label such as “Invoice number”, “Invoice date” or “Invoice: 12” is no title);
  without a title, “Date paid” with “Amount paid” as Stripe prints them makes it one. How the reader types the document
  stays as it is.
  Of one mail's invoice and payment receipt the invoice is kept: when the live one is the receipt, in the invoice's
  business or placed while the invoice waits, and nothing about it is anyone's yet (not booked, no booking but a draft
  booking's rules made, no field a person or the assistant set, not typed, no question a person answered but “Which
  business?”, not in an accepted twin pair), its rule draft is superseded and it becomes the invoice's copy in the same
  transaction, before the invoice is written live; a waiting invoice takes the receipt's business, and once the invoice
  is written, credit notes that pointed to the receipt point to it and are planned again (one with a draft, or set
  aside, keeps its state and only its link moves). Otherwise the invoice is the copy. The same mail settles across
  waiting and placed, whichever gets its business first: a waiting document is settled as its mail's placed invoice's
  copy, and a live numbered dossier saved in a business makes its untouched waiting namesakes from the same mail its
  copies after it is written (or, when it is the receipt and may give way, the waiting invoice takes its place and
  business). A waiting invoice takes its receipt's business, in either order, only where its own routing names no
  business (`no_evidence`, `not_ours`, no candidates) or names that one (`mayTakeBusiness`); otherwise it keeps asking
  “Which business?”, and the receipt, while it may give way and nobody chose its business, gives way and waits with it
  as its quiet copy, so one answer places both. One mail's invoice and receipt are never placed in two businesses: a
  receipt that can't give way stays, and once its invoice is placed in another business the invoice asks whether it is
  a copy of that receipt (*Yes, a copy* moves it there). Nor is it written live beside its twins there: with other live
  twins in that business it is planned against them (their copy, in that business) instead of taking the receipt's
  place, and a lift that would land beside them leaves the receipt live and the invoice its copy. A new dossier's
  document is attached as soon as its row is written (`afterWrite`), before anything is planned from it. Finance's
  decision is kept as its own answer to the copy question: the open question closes `withdrawn` with `{ duplicate,
  automatic: 'same_mail' | 'same_text', of }` (and counts as closed for the change's event and the owner's Inbox), or,
  with none open, such a closed question is kept once per decision. Copy answers count in the order they were made:
  each new record, Finance's own or a person's (*Yes, a copy*, *Not a duplicate*, *Reopen*, all through
  `closeCopyQuestions`), is kept a moment after the dossier's latest one (`decidedAfter`), and at one instant a
  person's answer comes before Finance's own (`inDecidedOrder`, and the same order in `settledCopySql`).
- **Whose copy it is.** A copy is the person's when they answered “Yes, a copy” or marked it a copy on its page (an
  answered copy question; marking one with no question open keeps one too): it stays as they left it, also when they
  correct a field of it. Every other copy is Finance's own. One Finance settled follows its original and never goes live
  by itself (`followOriginal`): it stays a quiet copy while the original is set aside, private or not an invoice, and
  also when its own file can't be read (it follows before its problem counts); it moves to the original's business (or
  waits with it); it points past an original that became a copy that doesn't ask
  (never past one that still asks, which it stays with) to that one's original, and is settled of it only when the
  same-mail or same-text rule holds against it, else it asks (planned from today's facts if the chain comes back to
  itself); and once the original it was settled of no longer says the same (number, amount, supplier or day) it asks,
  still pointing at it, and settles again when it does. One that only asks (Finance's open guess, `followGuess`)
  follows its original too while the two say the same as twins compare them (`sameTwinFacts`: supplier, kind group and
  number, or currency, total and day where one has no number), or while every such fact that differs was set by a
  person or the assistant on the original and not on the guess (`correctedOnOriginal`; a kind counts as the document
  type it is read from): it keeps asking and points at
  it, also when the original is set aside, private, not an invoice or a copy that doesn't ask (then past it, while that
  one's original says the same too). It moves into the original's business only where nothing of its own decided its
  business (`decidedOwnBusiness`: a person's or the assistant's choice, or its own evidence that doesn't allow that
  business); otherwise it stays where it is and asks across businesses. It is planned again from today's facts, and
  goes live once nothing is its twin, when the two no longer say the same (a number read again, or corrected on the
  guess itself), or while the original is live beside it, where twins find it again. A copy that follows keeps its own
  routing (`placedIn`): only its business follows, so the original's routing rule never reads as anyone's choice for
  it, and read-again still reads it. As an invoice of its own again (planned live, *Not a duplicate*, *Reopen*) it goes
  where its own routing puts it (`ownBusiness`: the business its routing names, the one it is in while its routing
  asks between that one and others because the assistant's fields pointed elsewhere, else it waits for one, also when
  it came asking between businesses) and is planned against its twins there: only its former original, still its twin
  beside it, keeps it where it followed it. Both are planned
  whenever they are saved (`settlesCopies`, on every save, a field edit too) and whenever the dossier they point to
  changes its number, kind, supplier, business, currency, total or issue date or stops being live (`save.ts`, in the
  same transaction). An invoice Finance's planning makes live (the round, or a lift), and a copy the owner makes live
  (*Not a duplicate*, *Reopen*), gets what one that arrives gets: credit notes waiting for its number are linked to it, it is read with AI where it needs that, and
  it is signed as routed (`finance.dossier_routed`) when it went to another business on the way.
  The hourly round (first soon after a start, `copies-again.ts`) plans Finance's own copies again on every box with
  Finance on: those that ask first, in a share of all but one place of the batch, then those it settled in what is left
  and at least one place each round, each walked oldest first with a cursor of its own that starts over at its end,
  about 200 looked at a round (a mail's copies are looked at together, so a walk's first turn may pass its share),
  each with reads first and only a change saved by one `finance_plan_copy_again` command signed by Finance's signer, so
  an update that tells more copies apart reaches every copy already stored in a bounded number of rounds. A payment
  receipt's turn plans its
  mail's other copies that aren't receipts (its invoice) first, in the same round, so the receipt finds its invoice
  live and settles as its copy rather than going live in between. *Not a duplicate* and *Reopen* on a copy are refused
  with `duplicate_number` for one supplier, kind and number while the other one is live in the same business, or one
  of them still waits for one (in two businesses both can be invoices). Under the write lock every other live invoice
  with its supplier, kind and number where the copy is now or where it goes refuses them too, the message naming that
  one's number and day, unless the only one is the payment receipt of its mail that may give way: it gives way in the
  same change and the answer is taken. Otherwise the owner's answer is kept (`{ duplicate: false, of }`, answered, also
  with no question open),
  and Finance never settles those two as one again by itself. On a numberless or cross-kind numbered pair they record
  the accepted pair in `finance_accepted_twin_pairs` (both dossier ids, each one's kind, the compared fields and, for cross-kind numbered
  pairs, `ordinary_dossier_id`: the side already booked or with a live draft, else stored first) before re-checking
  twins, so additional look-alikes are answered one by one without rolling back; changing a kind or compared field ends
  the pair, and same-kind numbered twins still refuse with `duplicate_number`.
- Otherwise it asks `choose_administration` while it has no administration (it waits in **staging**) or its routing
  asks while it is in one (below), and
  `amounts_mismatch` or `check_fields` when core's checks fail, unless the owner accepted these exact fields. It also
  asks `check_fields` while it has no supplier or customer (a sale whose buyer has no name).
- A credit note in a business whose link can't settle its document safely, or whose credited number fits two or more
  live documents of its credited kinds, asks `credit_link` (see *Credit notes* under Drafts from dossiers).
- With nothing to ask, an administration and a supplier or customer, it becomes `ready`, and `dossiersReady` tells
  booking. After *Reopen* it waits for the owner's *Ready*.

**Routed again** (`documents/route-again.ts`). When what routing reads changes (a business added; a business's names,
legal form, ids, addresses, `matchByAddress` or `endedOn` changed; the businesses a mail folder reads for changed), the
dossiers that wait for a business — and any untouched rule-routed dossiers in a stopped business dated after `endedOn`
or without an issue date — are routed again after that change commits, on Finance's serial lane, the stopped
business's first, then oldest first, at most 2,000 a round: not set aside or private, not a duplicate or booked, not
placed by a person or assistant, not a typed receipt, without an answered question and without a draft that is
edited, made again, not Whombat's own or no longer a draft (the round's query reads only those, with the same test as
the command, `untouchedInStoppedBusinessSql`, so work it can't move never takes a round's places). A document
that came by mail counts with the businesses its mail folder (`sourceRef.mailSourceId`) reads for today
(`documents/sources-today.ts`, which AI reading's consent shares; a folder Finance no longer reads keeps the list the
document came in with). Each one
routing now sees otherwise is saved by one `finance_route_again` command, signed by Finance's signer and planned as the
intake plans a new one (superseding any untouched version-1 rule draft and withdrawing stale `unknown_vat` questions
when moving out of a stopped business), so it may become ready or ask “Which business?”; a round where nothing changed
only reads. Until it has moved, approval refuses the untouched rule draft of such a document in a stopped business
(`documents/stopped.ts`, `draft_outdated` with `business_stopped`), so a tab that still shows it can't book it there;
live `look` marks the dossier (`inStoppedBusiness`) and refuses the draft with the `business_stopped` reason
(`draft_outdated` below minor 92), so To do, the document's page and *Book all* keep it in *Needs a look* with its own
words, and it holds nothing of an invoice's open amount meanwhile; the owner's own answers and drafts stay bookable. One
whose fields the assistant changed stays: routing never moves a dossier on the assistant's word. The hourly round (first
soon after a start) does the same for every box with Finance on, so an update whose routing places more reaches the
invoices that already wait.

**Read again** (`documents/read-again.ts`). A dossier an older PDF reader made (`extractor_version` another
`pdf-text-…` than today's) is read again from its archived file by the hourly round, oldest first and about 100 a
round, when nobody touched it (a payment receipt's turn reads its mail's invoice first, also one past the batch, and
none is read twice a round, so the receipt settles as its copy rather than going live before it): not booked or set apart as no invoice, one document and that a PDF, no field a person,
the assistant or AI reading set, not read by AI, not placed by a person, no question answered, no draft but those
booking's rules made, not set aside, private or a typed receipt. The reading
happens outside any transaction with the businesses the owner has today; one `finance_read_again` command, signed by
Finance's signer, checks all that again under the dossier's lock and saves its fields, kind, supplier or customer and
business as the intake would for a new one (its mail folder's businesses as they are today). A dossier that reads the
same, or can't be read now, keeps what it has and only gets today's reader version, so it isn't read again. One that
reads otherwise loses its rule-made draft in the same command (`letDraftGo`), and booking drafts it again once it is
ready. Finance's own copy is planned again as it is saved, and also when it reads the same: a copy an older reader
left under a cut number becomes live once its whole number has no twin. When the changed dossier still qualifies for
automatic AI reading (`dossierNeedsAutoAiRead`), `finance_read_again` emits `dossierNeedsAiRead`.

**Questions** (`documents/questions.ts`) are one open row per dossier and reason. The server asks and withdraws the
document questions as the dossier changes. The owner's own action answers them. Booking's own questions
(`unknown_vat`, `paid_by_other`) keep the dossier waiting until booking settles them.

The owner answers through three commands (`documents/commands.ts`), each against the dossier's `expectedVersion`:

- `dossiersUpdateFields` stores the fields as the owner's (evidence `person`), and a changed kind as theirs at
  `documentType`, the field the kind is read from, and runs the checks again. A changed
  buyer, kind or invoice day routes the dossier again, unless a person chose its administration. Fields the assistant sets
  (evidence `assistant`) never move the dossier into, out of or to another administration: routing then keeps the
  dossier where it is and its routing question stays open for the owner's card. When they point a dossier that is in
  a business away from it, the dossier stays there and its routing asks (`decision: 'ask'`, reason `conflict`, with
  the business it is in and those the fields point to as candidates), which opens `choose_administration`. The
  dossier's page then shows that question instead of the business. Amounts are in the currency's decimals, so a save
  that changes the currency to one with other decimals and keeps any amount as the same number is refused
  (`keptInOldDecimals`): whoever corrects the currency gives every amount with it, its old value in the new decimals
  or a new one (the field form and the assistant's tool convert those they don't give again). A new amount that happens
  to be the old number is saved in two steps, the currency first. Fields are compared
  leaf by leaf, an address as one value in one key order. Each value the assistant sets names one of the dossier's
  documents and the words there, and the words must be on the page it names (`documents/field-sources.ts`).
- `dossiersRoute` sets the administration (routing rule `person`). A copy is refused (`not_ready`): it is where its
  copy rules put it until it is reopened. So is a document set aside as before the books (`before_start_at` set;
  `not_ready` with `reason: 'before_start'`): moved, it would stay set aside in a business whose books may hold it, and
  its page shows no Business card until *Reopen*, as for one set aside.
- `dossiersAct` marks it ready, not an invoice, private, a duplicate of another, not a duplicate, linked to another, or
  reopened. *Duplicate* answers the copy question, or keeps the person's word as an answered one when none was open.
  A duplicate is of a dossier in the same business (or in staging), or of the one in another business Finance asks it
  about, where *Yes, a copy* moves it; a link goes from a credit note to an invoice of
  its side (bought or sold) in its business. Who the invoice is from may differ: the owner's link stays theirs, and the
  credit note then asks `credit_link`. A credit note that waited only for that question carries on once the new link
  fits. *Ready* on a credit note asking `credit_link` answers it for that invoice: booked there although too little is
  open.
  *Ready* on a dossier that is already ready hands it to booking again: the page's *Propose a booking* after the
  owner rejected its draft. An invoice or credit note in another currency than euro books is drafted at the ECB's rate
  once the box has it ([ECB rates](#ecb-rates)). One booking has no rate for (a receipt, a currency the ECB doesn't
  quote, books in another currency, a day whose rate isn't out yet) gets no draft from booking alone: *Ready* with the owner's
  `fxRate` (books' currency per unit of the invoice's) drafts it at once at that rate (`fxSource: manual`), as the
  owner's own draft (`booking/dossiers.ts` `draftAtOwnersRate`); the owner's rate wins over the ECB's there too.
  `dossiersGet` names the ECB rate the document takes now (`ecbRate`, from session minor 45) and, for a foreign receipt
  (from session minor 94, `FINANCE_RATES_BEFORE_START_MINOR`), a one-tap rate suggestion (`suggestedRate`: its linked
  money-out euro bank line's implied rate first, else the stored ECB rate of the receipt's day or last published day
  before it); tapping submits `dossiersAct` (`ready` with `fxRate`) as the owner's own rate (`fx_from: 'person'`,
  `fxSource: 'manual'`). `finance.dossiersSetAsideBeforeStart` (`documents/before-start.ts`, minor 94) sets aside a
  business's eligible pre-start documents in one transaction (`before_start_at`, `status: 'not_invoice'`, superseding
  untouched rule drafts, and the payment of a receipt's bank line that waited for one (`followReceiptPayment`), while
  leaving edited, person or assistant drafts untouched; event `finance.before_start_set_aside` with counts only). The assistant's card for
  it refuses a rate that isn't above zero, names the rate in what the yes does, and the draft its yes makes is the
  assistant's (`madeBy`).

A change to a dossier with a live draft booking deals with the draft in the same transaction: a draft Whombat made by
itself (`rule`) is superseded, and booking drafts again once the dossier is ready; a draft the owner or the assistant
made or changed (a change makes it theirs, `madeBy`) refuses the change with `has_draft` until they reject it
(`letDraftGo`). *Private*, *Not an invoice* and *duplicate* do the same, and a booked dossier refuses them.

**Payment on the document's page.** From session minor 91 (`FINANCE_BUSINESS_GROUPS_MINOR`) `dossiersGet` carries
`paidFrom` (the business and its bank line) for a dossier whose `choose_administration` question is open and whose one
payment To do knows (`todo-pairs.ts` `paymentOfDossier`, the same pairing as To do's). It is evidence only.

**The same answer for the supplier's other invoices** (`documents/same-supplier.ts`). When the owner's `dossiersRoute`,
or `dossiersAct` with `private`, answers a dossier bought from a supplier (a purchase invoice, credit note or receipt,
or a kind not told) whose `choose_administration` question was open, the answer carries `sameSupplier` from session
minor 74 (`FINANCE_SAME_SUPPLIER_MINOR`): the offer, made by the box in the answer's own command
(`withSameSupplierOffer` around `finance_route_dossier` and `finance_act_on_dossier`, the same name, input and key to
the pipeline), in its transaction under the write lock: whether the question was open is read before the answer and the
offer after it, from the row it saved, and only while the answer is in effect on it. It names the supplier (its
counterparty and name), the answer given (`{ to: 'business', administrationId }` or `{ to: 'private' }`), the other
invoices it counted, oldest first and at most 200 (`FINANCE_SAME_SUPPLIER_MAX`), each one's version from minor 108
(`versions`, in the order of the ids; left out below it, `sameSupplierFor`, which then sends no *Private* offer at
all), and how many wait in all. Counted are
the documents bought from that supplier that still wait for that question as nobody answered it: in no business with
routing asking, not set aside, private, a duplicate or booked, no `choose_administration` answered before (an invoice
brought back after *Private* is the owner's own choice), no field the assistant set, and nothing on them pointing
elsewhere: for a business, routing names no business (`candidates` empty) or names that one among others; for *Private*,
routing names none at all (`no_evidence` or `not_ours`, as for a private supplier's next invoices). For a sale, with
none waiting, after any other change, on a read and for an older app there is no `sameSupplier`; nor when the answer
made the answered receipt its waiting invoice's copy (the invoice took its place and business: such pairs settle as
their mail arrives). The owner's yes is `dossiersSameSupplier` with the offer as shown (supplier, answer, the listed
ids and, when the offer had them, their versions): one `finance_same_supplier` command, the owner's only. Under the box's write lock it first checks that the answer
is still in effect on the answered dossier, for that supplier, and still bought: for a business, a live invoice (not set
aside, not “not an invoice”, not a copy, not private) in that business with routing rule `person`; for *Private*, still
put aside as private. Otherwise it refuses (`not_ready`, reason `same_supplier_changed`) without changing anything, and
a *Private* yes without versions (an offer an older app showed) is refused as `stale` (`same_supplier_unseen`); then
it runs `finance_route_dossier`, or `finance_act_on_dossier`'s `private` putting aside (`putAsidePrivate`), on each
listed one that still waits, oldest first, at the version the offer read when the yes sends versions (one read again
or edited since is left as it is, and the next offer lists it as it is now). Each gets what its own answer gives: routing rule `person`,
its questions answered, ready and drafted by booking once it has everything. A yes to *Private* never marks the supplier
private: only the owner's own answer to one invoice does, so an old offer never sets the mark again after the owner took
it back. One placed, set aside or booked since the offer stays as it is, and one the offer didn't list (it arrived
since) is not touched. The answer says how many it did and how many still wait (`{ done, left, next }`), with `next` the
box's new offer for those, for another yes. Nothing is remembered as a rule, and the assistant answers one invoice at a
time on its card.

**“Which business?” in groups** (`documents/which-business.ts`, core's `finance/which-business.ts`). From session minor
91 To do's first page (everything, or that question's own list) carries `businessGroups`: the questions one answer can
settle. Only what waits as nobody answered it is grouped, read as the same supplier's offer reads it (bought, in no
business with routing asking, not set aside, private, a duplicate or booked, the question open and never answered, no
field the assistant set), oldest first up to 5,000. Core's `whichBusinessGroups` groups them first by the person they
are billed to (`personAddressee`: a buyer with a name and an address, no VAT id, KVK number or legal form and no
business's legal, former or trade name; the name without salutations, case or dots, at the same postcode and house
number with its letter or flat number (`10 1` isn't `12 1` or `101`), else street, number and city, and never without
a house number), then the rest by supplier
(counterparty). A group holds two or
more, a document is in one at most, and one with neither stays single. Each group (at most 50, largest first) has its
key (`addressee:<name>|<address>` or `supplier:<counterparty>`), the name most of its documents write
(`groupName`), how many wait, and its documents (at most 200, oldest first) with id, version, supplier, number, day,
total and the business whose account paid it when To do knows its one payment. From minor 99
(`FINANCE_ONE_PAYMENT_ROW_MINOR`) a group's card stands for all its questions, also those past the 200 documents it
lists (they wait for its next answer), wherever the card shows: beside every business, everything or that question's
own filter (`reason=choose_administration`), they leave To do's counts, which the app makes up by counting each card as
one choice, and its list. Narrowed to another question (`reason`), to one kind of row (`only`) or to a return's
`period`, no card shows, and they stay rows and are counted as rows; an older app keeps them as rows in *Your choice*,
counted. The owner's answer is `dossiersAnswerGroup` (`{ by, key, answer, dossiers: [{ id, version }] }`): one
`finance_answer_group` command, the owner's only. Under the box's write lock what waits is read again, and each listed
document still at that version and still under that group's key (core's `waitingUnderKey`: also the last one left when
the others were answered elsewhere, but not one a new bill put in a person's group since) is answered as alone: `finance_route_dossier`, or `putAsidePrivate` without marking its supplier. *Private* for
a supplier's group then marks the supplier (`markPrivate`) when none of its documents waits for the question any more;
a person's group never marks one. The answer says `{ done, changed, supplierPrivate }`.

**Why Whombat leans to an answer** (from minor 108; core's `finance/which-business-reasons.ts`, the box's
`groupReasons` and `dossierBusinessReasons`). Each group carries `why`, and a document's page carries
`businessReasons` while it asks: reasons for a business, or for *Private*, each with how many documents it rests on.
They are the business whose account paid them, the business whose own address they are sent to, where the supplier's
earlier documents went (a business, or put aside as private) and, for *Private*, a person who is none of the businesses
as the addressee. The likely answer is the business that paid most of them, else the one business they were sent to,
else the one business (or *Private*) all earlier documents went to; none when the reasons point both ways. The apps
show the reasons beside each choice and outline the likely one first; nothing is answered by them.

**Who it is from** (`documents/supplier-hint.ts`, `documents/supplier-fill.ts`, core's `finance/supplier-hint.ts`). A
purchase invoice, credit note or receipt whose text names no supplier (its name only in the logo) can't be ready.
Core's `supplierHint` weighs two clues and gives nothing, a sure name or a suggestion, with what it rests on:

- **The payment.** One bank line of the same business pays exactly this invoice: money out for a purchase (in for a
  credit note), the exact total and currency, its text naming the full invoice number as a whole word of at least five
  characters, dated from 14 days before the invoice to 60 after, and no other line like it. A line that could pay
  another document leaves it unsure, unless that is the same invoice again (the same number, total, currency and day,
  as two copies of one invoice without a supplier are). Never named: a payee a payment provider collected for, a
  factoring firm or collector, one of the owner's businesses or accounts, the tax office. A document still in staging
  has no payment clue: these hints never choose a business.
- **The mail.** The sender's domain label (`fibrelink` from `x@fibrelink.example`, at least three letters; never a
  free-mail, internet provider's, invoicing or payment platform's or the owner's own domain), the whole words of its
  file name (not invoice words, months, numbers or the owner's business names), and the suppliers of the sender's
  earlier purchases that were booked or whose name the owner set.

It is **sure** from the payment when the line's account belongs to exactly one known supplier (learned from a booked
payment) or its payee agrees with the domain label or a file-name word (the payee's name), and from the mail when the
sender's history is exactly one supplier and the domain agrees with it. The payment alone, or the domain or a file-name
word naming one known supplier (or both, agreeing), is a **suggestion**. The amount alone never counts, and clues that
disagree give nothing.

A sure name is written when the dossier is saved (`saveDossier`, before it is planned): only `supplier.name`, with
evidence `payment` or `mail` whose text says what it rests on (`payee · day · line text`, or `sender · file name`, never
an account number). The usual path then finds or makes the supplier and plans twins and copies with it. Nothing a
person, the assistant or AI reading set is overwritten (an empty name of theirs too), and a person's or the assistant's
own change of the supplier's block takes no hint. The supplier's account is learned only when the payment is booked.
Statements often come after their invoices, so `listenForSupplierPayments` looks at the waiting documents of the
businesses whose bank lines were stored, and the hourly round `finance suppliers from payments and mail` (first soon
after a start) at every box's: oldest first, each one a sure hint now names, or that is the same whole text as an
earlier one in staging or without a supplier, is saved again by its own `finance_fill_supplier` command signed by
Finance's signer. The oldest of one invoice is named first and the later ones meet it as twins (the same text a quiet
copy, else the copy question). A round where nothing changes only reads, and what waited before an update is named
this way without the owner doing anything.

A suggestion is read live, never stored. From session minor 98 the document's page gets `supplierHint` from
`dossiersGet` (the sentence and *Use {name}*), and To do's `check_fields` rows get `whoFrom` (`{ hint, onlySupplier }`:
“{name}? · invoice {number}”, what it rests on, *Yes, {name}* and Open; with no suggestion and only the supplier
missing, “Who is it from?”). A yes saves the name through the field save, as the owner's (`person`). An app below minor
98 gets neither, and the dossier without its `payment` and `mail` evidence (the name stays).

`dossiersList` lists dossiers newest first, staging included (`staging=true`). It takes *To do* (`todo`: not booked,
not “not an invoice”, not a duplicate) and what the owner typed (`q`: the name the list shows, the invoice number, or
the total in the dossier's own currency decimals, core's `searchedAmount`) before it cuts the page, and its first page
counts each Documents filter over all of them (`counts`). Each dossier says what its newest open question is about
(`openReason`). `questionsList` lists questions by administration or staging, reason and status, a page at a time, each
page with the bank lines and the dossiers its questions name (`bankLines`, `dossiers`); its first page counts them per
business (`counts`). `proposalsList` and `entriesList` give their total on the first page (`total`).

## The Inbox

`inbox.ts` is a needs-you source for the owner only, while Finance is on. It gives:

- one item per administration (or staging) and reason with open questions, staging first;
- one waiting-lines reminder (`<administrationId>:waiting_lines`) per business that has eligible `new` or `proposed`
  bank lines (in an open month on or after the books' first day and on or before `endedOn`, any currency, with no open
  `paid_by_other` question) waiting more than 14 days since `max(coalesce(waiting_since, created_at), c1_answers)`;
- one unpaid-sales reminder (`<administrationId>:overdue_sales`) per business with unpaid sales invoices strictly past
  their payment term (`isOverdueSalesInvoice`, open amount less pending drafts via `booking/reservations.ts`, read in
  one snapshot, using dossier due dates or, for opening-imported receivables, the dates of the opening in force);
- one filing-date reminder (`<administrationId>:deadlines`) per business with active reminders from
  `resolveBusinessDeadlines` (14-day lead for monthly/quarterly VAT and handover; 30-day lead for yearly VAT, IB, VPB
  and KVK; untouched standard VAT dates stop reminding 14 days after due so historical periods stay quiet, while
  owner-entered dates stay reminded until marked done or cleared);
- from minor 65, one bank link item per business whose link needs the owner (see The bank link).

Each item:

- is an `alert` with fixed words: how many (or which obligation and its date, keeping the pay-before-the-weekend note
  and Friday date whenever an upcoming VAT date falls on Saturday or Sunday, single or grouped), and the business's
  short name;
- has its `at` set to the burrow-local start of the day the reminder began (for deadlines, the lead day while upcoming
  or the day after the due date once overdue; for overdue sales, the day after the oldest overdue due date; clamped
  `<= now` so reminders never jump ahead of fresh questions);
- never shows an amount, a customer or supplier name, an invoice number or an owner's free-text note;
- has one action, *Open*, to `/finance/todo?admin=<administration id or staging>&reason=<reason>`,
  `/finance/todo?admin=<administration id>&only=bank`, `/finance/todo?admin=<administration id>&only=overdue` or
  `/finance/todo?admin=<administration id>&only=deadlines` (`financeTodoHref`).

The apps draw it with Finance's sign and “Finance” before its time (`needsYouGlyph`, `needsYouListView`). On the phone,
*Open* on a To do link opens the phone's questions where the phone shows Finance, and the web elsewhere (The phone).
Question items
go when their questions are answered, waiting-line reminders go when no bank line crosses 14 days, overdue-sales items
go when those invoices are paid or covered by a pending draft, deadline reminders go when marked done or cleared, and
the server refuses *Ignore* on the `finance` ref kind (`registerAnswerOnly`, while still allowing *Snooze*). An hourly
round in `start.ts` (`createWaitingReminderRefresher`) refreshes the owner's Inbox (`home.changed`, only when its own
items change) as bank lines pass 14 days, sales invoices pass their due date or filing dates enter their reminder
window, and open Finance screens (`finance.changed`, without amounts) when a business's reminders change and, while a
business shows an overdue invoice or a deadline reminder, once per burrow-local day so ages and day counts move at
midnight; creating or updating a business refreshes the Inbox as well. An app below `FINANCE_MINOR` gets the item without *Open*, with words
saying to update the app or use a browser (`financeAnswerFor`, adapted in `managed/dispatcher.ts`). An app from
`FINANCE_MINOR` up to before `FINANCE_TODO_MINOR` gets question items opening `/finance/questions?…`; apps before
`FINANCE_ANSWERS_MINOR` get waiting-line reminders opening `/finance/bank?admin=<id>`; apps before
`FINANCE_DEADLINES_MINOR` get overdue-sales items opening `/finance/reports?admin=<id>&report=open` and deadline items
opening `/finance?admin=<id>`. Finance sends no push of its own.

## Mail intake

Finance reads invoices from mail by itself, separately from mail automations. The owner picks a **mail source**: one
of their own mail connections, one label (Gmail) or folder (IMAP) in it, the administrations its invoices may be for,
and the day it starts from (`finance_mail_sources`). The folder can be the inbox (`INBOX`, Gmail's label id and the
IMAP path), on Gmail all received mail (`whombat:received`, inbox and archive), or one of the person's own labels or
folders; the ids of the first two are core's `MAIL_FOLDER_INBOX` and `MAIL_FOLDER_RECEIVED` (`@whombat/core/finance`).
Outlook can't be read this way yet: its folders answer `not_built`. Finance only lists and reads that folder's mail.
It never sends, marks, moves or labels anything.

- **Routes** (`routes/mail.ts`): the sources with their counts (stored, waiting, gone) and last problem; the labels or
  folders of one of the owner's connections (the inbox first; on Gmail all received mail, then the person's own labels;
  on IMAP the folders other than Sent, Drafts, Trash, Spam and All Mail, Archive among them); add or change a source;
  remove one; and a backfill to a day. A folder new to a source is checked with the provider first, and its
  name is the provider's own. The same connection and folder again changes the source already there. A source moved
  to another folder starts over there and forgets the old folder's message records. Saving a source with `forgetGone`
  drops its `gone` and `skipped` records once the owner dealt with them. Only the owner's own connections count; their sign-in
  stays sealed with them.
- **The reader** (`mail/intake.ts`) runs every 5 minutes, and right after the owner adds a source or asks for a
  backfill. It reads each enabled source of a box with Finance on, signed by Whombat's Finance mail signer
  (`finance-mail`). Only that signer may move a source's place or record a message.
- **Its place in a folder** (`mail/cursor.ts`) has two parts. The **feed** is the folder's change feed: Gmail's history
  scoped to the label, with both `messageAdded` and `labelAdded`, so mail given the label later is seen; or new IMAP
  UIDs. All received mail has no label (`connectors/gmail-folders.ts`): its look lists `after:… -in:sent -in:drafts
  -in:chats` (Spam and Trash are left out by default), its feed is history's `messageAdded` without a label, and a
  message with SENT, DRAFT, SPAM, TRASH or CHAT is left out. It starts before anything is read. A **look** reads the folder's mail since a day, newest first, 50 a page: the
  first read from the start day, a backfill, or a new look when the provider forgot the feed (Gmail's history expired,
  IMAP renumbered the folder), again from the start day. A look goes on until it reaches its day, however much mail
  that is; the source keeps the oldest message it reached (`scan.reachedMs`), which the apps show as `reading`
  (“reading older mail, now at …”). One run of a source reads at most 4 pages or feed reads and 20 retries, then the
  next run of that source follows straight after the others had their turn.
- **Each message** gets a record in `finance_mail_items`: `stored` (with its documents), `retry`, `gone`,
  `no_documents`, or `skipped` when it had PDF or XML attachments but none could be taken (too large, refused by the
  provider, empty, without an id, or gone from a message that is still in the folder). Its PDF and XML attachments (by type or name, up to 10 MB each, at most 50 a message; the rest are
  logged with counts) are downloaded and staged outside any transaction. From the inbox or all received mail, or once
  the owner called any supplier private, each is read first (`readDocumentBytes`, the same reading as below, keeping
  evidence with a null document id) and what Finance leaves alone is dropped there, never stored; a message left with
  none is `no_documents`. The rest are stored with the record in one commit (`finance_mail_record`, with
  `storeDocument`, source `mail`), handing their readings to `documents/process.ts` through a bounded, short-lived
  per-server cache keyed by burrow and content hash (`rememberExtraction`/`takeExtraction`, re-binding evidence with
  `withEvidenceDocumentId`) so each kept file is read once (falling back to reading from the archive after a restart or
  expiry). The source ref names the source, connection,
  folder, message, Message-ID, the sender's address (`sender`, lower case) and attachment, and carries the source's
  administrations (`adminIds`) for routing. The
  record names the connection and folder the message was read from (`readFrom`) and the source as the run saw it
  (`basedOn`, its `updated_at`, which the run follows as it moves the source on); when the owner changed the source by
  then (another folder, even moved away and back, other businesses, another start day, switched off), nothing is
  written and the run stops.
- **The place moves only after every message before it has its record.** A box that stops between storing a message
  and moving on reads the same messages again, and their records say they are done. A message that comes again under
  another id (a renumbered folder) is matched by its Message-ID to the documents this folder already gave, each by its
  bytes' hash, so nothing is stored twice and a changed attachment under the same Message-ID is stored.
- **A failed read** is queued as `retry`, tried again after 5 minutes, doubling to at most a day. After three failures
  the source shows `read_failed`. A message that was deleted or left the folder becomes `gone`. `gone` and `skipped`
  messages are the gaps the owner sees in the source's counts (`counts.gone`: messages Finance couldn't read) until
  they mark them dealt with. A broken connection shows `needs_reconnect`, a deleted label
  `folder_gone`, a provider failure `unavailable`.
- **A busy mailbox is waited for, not failed** (`mail/busy.ts`, shared with the test run). While Gmail says it is busy
  (a rate limit, a 408 or a 5xx), each call is asked again after 1, 2, 4, 8, 16, 32 and 64 seconds, or at the later time
  Gmail names (at most two minutes away), at most three minutes of waiting in all per run. A rate limit that outlasts
  that ends the run where it is: the message being read gets no record and the place doesn't move, so the next run
  reads it. The source shows `unavailable` only when the rate limit lasted half an hour without the reading moving on.
  A fault (408, 5xx) that outlasts the waits is a failed read of that message, so one message can't hold up the
  folder. A run that outlives the sign-in it started with (Google refuses it with a 401; its sign-ins last an hour)
  buys a new one once and asks again.
- **Quiet polls write nothing.** When Gmail's history only moved, the place is saved at most once an hour.
- **The owner's change wins.** A write of the reader names the source's `updatedAt` as it read it. When the owner
  changed the source meanwhile (a backfill, another folder), the write is refused and the reader starts again from the
  source as it is now.
- Removing a source drops its message records. The documents and their source rows stay, so reading the folder again
  later stores nothing twice.
- **The day stored mail came in** (`mail/received-days.ts`). The intake keeps each message's own date with the
  documents it stores (`source_ref.receivedAt`); mail stored before it did has none. A round at the start and with
  Finance's hourly rounds, on each box with Finance on, reads up to 1,000 such source rows a box whose mail source is
  still there and on and still reads the folder the row was stored from, on an active connection with mail
  (`mailDayToLookUp`; any other is left as it is: a source the owner pointed at another folder keeps its id, and its
  earlier folder isn't read), to pick its messages, and then takes every waiting copy of each picked message, also
  those past that cap (`withEveryCopy`). It takes the box's mailboxes in turn, oldest first (each connection's first
  row before any connection's second), so a mailbox that stays busy or signed out doesn't keep the others' mail
  waiting. It asks the mailbox for each message's header (`folderMessage`) signed by Finance's mail signer, and stores
  the dates 25 messages a command, at most 200 copies an item, a message stored more often in parts
  (`finance_mail_dated`, event `finance.mail_dated` with counts only). The owner may change a source or switch Finance
  off while a round goes: each place is checked against `mailDayToLookUp`, and Finance's switch with it, again before
  the round signs in to its mailbox and right before every request to it, a retry after a wait or a new sign-in too;
  Finance off ends the box's round, and the command dates only rows that still pass. Copies under one Message-ID take
  one day, from a copy that has one already without asking; otherwise each of the message's places is asked in turn
  until one gives the day, also after one failed. A message that went, left its folder or has no date (a mailbox that
  gives none: the mail readers carry it as `date: null`, never a made-up day) is marked `receivedAtMissing` and isn't
  asked again, once every place it was stored from answered; one with a place that couldn't be asked this round (its
  mailbox busy, failing or signed out, its folder no longer read) and no place that gave the day waits for the next. A
  copy whose source is paused or whose connection is signed out or without mail still counts (`mailDayAwaited`, taken
  by `withEveryCopy`): it isn't asked, but the message waits for it.
  The mailbox is waited for as the intake does; a rate limit, a sign-in that went or three failures in a row end the
  round for that mailbox, and the next round goes on. The same command dates Whombat's own drafts of those documents
  again, as the owner's answer does (`draftFollowsArrival`). A dossier's documents carry the mail's own date
  (`mailedAt`, the earliest of its mail source rows', null while none is known), which the document page's header
  shows as the day it came in; without it the header says the day Whombat saved it.

Looks ahead leaves out mail Finance takes when it sweeps the inbox, before any triage list, matter or check is made
(`mail/exclusion.ts`). Mail in a Finance source's own label or folder is left out whole. With the inbox or all
received mail as an enabled source, that would be the whole inbox, so Looks ahead reads the source's record of each
message (`finance_mail_items`, by the message id both use: Gmail's message id, or the IMAP folder, UIDVALIDITY and
UID): mail Finance found no invoice in (`no_documents`, what it left alone included) is Looks ahead's, and so is
stored mail whose every document is put aside (read as `set_aside`); any other record keeps it out, a document still being read too; mail without a
record yet stays out of this sweep when it came on or after the source's day (or the earlier day of a look still
going), and is Looks ahead's when it came before, since Finance never reads it. A Gmail account connected as plain
IMAP is the exception: Looks ahead reads its inbox through All Mail, under other ids, so that inbox's mail from the
source's day stays out.

The web's dialog (Settings → Finance → Mail) adds a mailbox with several folders at once: one source per folder ticked,
saved one after the other in the order shown, with the same businesses, day and switch. A folder already read on that
mailbox shows ticked and can't be picked; changing a source keeps its one folder. All received mail (marked
“suggested”) and then the inbox are named in the person's language by their ids and come first, with a line saying
Whombat keeps only what looks like an invoice from them.

**A test run** (`mail/trial.ts`, session minor 35) reads a mailbox for settings not saved yet and keeps nothing:
`finance.mailSourcesTrial` takes the connection and each folder with its businesses, checks them as adding a source
does (the owner's own connection, folders the provider lists, the box's businesses) and starts reading in the
background; `finance.mailSourcesTrialGet` answers how it goes (the apps read it again every second while it is
`reading`); `finance.mailSourcesTrialStop` stops it. It lists the folders' newest mail from the last year, newest
first, 50 a page, and reads the 100 newest over all of them (`FINANCE_MAIL_TRIAL_MAILS`; mail in two folders once, for
the first). Each mail's PDF and XML files are fetched into memory, with the intake's limits, and judged in the intake's
order: left alone (`leavesAlone`, with the same source ref the intake would store: `not_invoice`, `no_text` or
`private`), then a file the archive holds (`same_file`), then what reading it into a dossier would give, without making
anything: its kind and routing (`kindAndRouting`, the one step the intake and leaving alone use too), `in` for its
business or `ask` with routing's reason, `in` with `unreadable` when it can't be read, and `known` with `same_invoice`
for the same supplier, kind and number live in that business or twice in the run. A file the mailbox won't hand over or
that is too large is `not_taken`. While the mailbox says it is busy (a rate limit, a 408 or a 5xx), each call to it is
asked again after 1, 2, 4, 8, 16, 32 and 64 seconds, or at the later time Gmail names (`Retry after …`, at most two
minutes away), never past the run's end; a run whose mailbox stayed busy through every wait asks without waiting until
it answers again. Finance's log line for a file it couldn't fetch carries the provider's status and kind of refusal,
and for a rate limit Google's own reason, the quota that ran out and its retry time, never its message. Nothing is written: no document, supplier, dossier, message record or event; only
counts are logged. A run is kept in memory for 30 minutes after it ends (at most 3 per box; a restart forgets them),
stops by itself after 10 minutes, and lists at most 200 documents (`more` counts the rest). Beside its view a run keeps
its settings and where each listed file came from, for root on the box: the root socket (`managed/root-socket.ts`,
reading Finance through `finance/root-reads.ts`, `finance/todo-root.ts` and `finance/bank-link/pilot.ts`)
lists the runs, starts one the same way as another, as the newest or with the saved folders, and reads one file of a
run again from the mailbox, answering everything Finance reads from it (fields, evidence, pages, the rows the field
reader takes), its kind, routing and whether it would be left alone, and the file itself only when asked. It also lists
the businesses, and adds one or changes a business's addresses and whether its address decides, as the owner and
through the commit pipeline, when the owner asked support to. The same way it lists the mail sources with their counts and adds or
changes one, with the steps the Mail dialog's save takes (`mail/save-source.ts`: the owner's own connection, the folder
checked with the provider and named as it names it, read right after).

The dialog offers **Test run** beside its buttons (only on a box at minor 35): it reads the folders ticked (or the
source's one) with the businesses chosen, then shows the run in place of the form: progress and counts while it reads,
then the documents grouped as Would come in, Would ask which business, Left alone, Already in Finance and Couldn’t be
taken, each with why, and that nothing was saved. “Looks right” is the dialog's own save; “Change settings” goes back
to the form as it was.

## The ledger

The journal has three parts:

- `finance_postings`: one row per call to the ledger, unique per box by idempotency key, with its receipt.
- `finance_entries`: headers, numbered without gaps per administration.
- `finance_lines`: amounts in integer cents, debit or credit, with VAT code, rate and base; source currency, amount,
  rate and rate source; counterparty, open-item reference and evidence.

Migrations `0062_finance` and `0065_finance_entry_line_count` make the database refuse:

- any UPDATE, DELETE or TRUNCATE of entries and lines;
- at commit, an entry with fewer than two lines, with debits unequal to credits, with a line or account of another
  administration, or with another number of lines than it was posted with (`line_count` on the entry), so no later
  transaction adds lines to it (a deferred constraint trigger);
- a line with a negative side, or with both sides above zero (a CHECK);
- an entry or line dated in a closed month.

The ledger of record sits behind `ledger/port.ts`, which has two operations: `post` and `reverse`.
`ledger/whombat.ts` implements it for the administration's own journal (`ledgerOfRecord: {kind: 'whombat'}`).

- **`post`** first answers the earlier result if the idempotency key was used before, and refuses a key used for
  another proposal. It checks the lines with `proposalProblems` (`ledger/problems.ts`). That check is pure, and its
  facts (accounts with their roles, closed month, start date) are read in the transaction. Every account a bank account
  of the business books on is the bank in these checks, whatever role the chart gives it (`ledger/bank-accounts.ts`);
  the drafts' problems (`withProblems`) read it the same way. Besides the journal's own
  rules it refuses a line Whombat marked as its guess (`placeholder`) while that line is still on the suspense account
  (`choose_account`), and, in a booking of a bank line, a line on a VAT account without a VAT code (`vat_review`: a
  return paid or refunded is `none`, input VAT paid at customs has a code). Once no guess sits on suspense, a VAT code
  where the return can't count it is `vat_review` too (core's `vatLineMisfits`, which the return uses as well): a code
  belongs on a VAT account, revenue, an expense, an asset of its own or the suspense account, never on the bank
  whatever its type, and a sale's VAT due at a
  Dutch rate needs turnover of that code in the entry (private use aside). A sale at 21% or 9% is `vat_review` too when
  the VAT due the return counts isn't that rate of its turnover (core's `dutchVatMisfits`): per code, within half a cent
  per line rounded on its own and at least a cent, a cent more per line converted from another currency. The lines are
  the most of its turnover lines, its VAT lines and, for a draft of a dossier, the invoice's lines at that rate
  (`ledger/invoice-lines.ts`, which the drafts' problems and `post` read through the proposal's dossier); a credit note
  fits the same way. A purchase's input VAT is what its supplier charged, so posting doesn't hold it to its base. A line with a foreign amount must have all
  four of currency, amount, rate and source, a known currency that isn't the books', a rate above zero, and an amount
  that is its foreign amount at that rate (core's `fxMisfits`); otherwise `unbalanced`. A booking is a bank line's when its
  proposal has a bank line or is of kind `bank`, or a line names a bank line (`isBankBooking`); every check that
  treats a payment differently asks this. It holds back as `vat_review` too what core's `reverseChargeMisfits` finds,
  for every line the VAT return counts as a purchase's base (an expense or asset account that isn't a VAT account,
  the bank or one of core's non-purchase role names `FUTURE_NON_PURCHASE_ROLES`, debit or credit: core's
  `isPurchaseBaseAccount`; reverse-charge drafting and pairing also leave out `receivables` and `payables` on every
  type and `current_account` on any account that isn't an expense): a purchase line under reverse charge without its input VAT
  and VAT due pair, with a pair that isn't its Dutch rate of its base (21% or 9% when it names no rate above 0%; in the
  source currency when the pair is kept in it), with a foreign rate, or with a base that is no longer its own amount;
  and VAT under a reverse-charge code that no purchase's pair holds. A foreign purchase's pair that names a foreign
  amount is in the purchase's currency at the purchase's own rate, each line's amount in the books' currency being its
  foreign amount at that rate; a pair at another rate is `vat_review`, since the return counts the books' amounts. A
  pair kept in the books' currency alone is its rate of what the purchase books there, never of a base its lines name
  (a foreign purchase's named base isn't held to its euros); so is whether a purchase is small enough to need no pair.
  It then takes the administration's journal lock, numbers
  the entry (highest plus one), and writes the posting, the entry and its lines.
- **`reverse`** writes a new entry with each line's sides swapped; its VAT base and source amount stay as the original
  has them. Its description is the original's, the owner's reason is kept beside it (`reason`), and `reverses_entry_id` links it to
  the original; that column is unique. A reversal itself can't be reversed (`conflict`): the original is booked again.

`ledger/approve.ts` approves a proposal and posts it in one command (`finance.proposalsApprove`):

1. It answers the earlier result for a known key.
2. It locks the proposal and checks `expectedVersion` and that the proposal is a draft.
3. A draft for a dossier posts only while that dossier is `proposed` in the draft's administration, and refuses with
   `not_ready` while a question about the dossier is open (a booked dossier takes no answer). A payment's draft
   posts only while every item it names on receivables or payables exists in the journal in that business and side
   (`draft_outdated`, `details.reason: 'item_not_in_books'`: a payment before its invoice waits for the invoice), while
   while what it settles of each open item does not exceed what is open, — for every bank-line draft except `manual` hand
   work — while the item still has something open in the payment's direction (`draft_outdated`,
   `details.reason: 'item_not_open'`), and only while a bank line naming another of the business's own bank accounts does
   not still settle an item on receivables or payables (`draft_outdated`, `details.reason: 'own_account_line'`). A payment is any booking of a bank line (`isBankBooking`), whatever kind it was
   saved as; its sums are exact or refused (`too_large`). The
   proposal's bank line is a booking's one link to a statement: a line naming another one is `bank_line_mismatch`. The
   bank line is read under lock, and the draft posts only while that line is its administration's and waits on this
   very draft (`proposed`, pointing to it); otherwise `draft_outdated`. A
   bank line's draft posts only while its lines on the bank account's ledger account add up to the statement line's
   signed amount; in another currency their amounts in it do, and each has a rate above zero and an amount in the
   books' currency that is its source amount at that rate (`convertMinor`, as drafting rounds it); otherwise
   `bank_line_mismatch`. So is a draft whose bank account's ledger account is no longer an asset with the bank role
   or none (a chart edit since the statement came in); drafting makes no draft on such an account either
   (`role:bank` missing). A draft whose line links no longer stay in its business (as saving checks them) is
   `draft_outdated`; an import's draft isn't checked again. A draft of a credit note linked to an invoice posts only
   while the link still fits (as drafting checks it) and every line of the draft on a payables or receivables account
   names that invoice's item, whoever made the draft; otherwise `draft_outdated`. These checks are `checkDraftFits`
   (sharing pure fit helpers in `ledger/fits.ts` and `ledger/links.ts`), which the assistant's post card runs too.
4. When *Book all* sends `bookAll: { pressId }`, approval checks `proposalProblems` before running the live `look`
   check (`checkDraftLookForApproval`, 2 s budget, indexed single-draft snapshot) under the write lock: hard refusals
   (`draft_outdated`, `proposal_problems`) and timeouts (`unavailable`, `details.code: 'look_timeout'`) stop *Book all*,
   while any live `look` reason refuses with `needs_look` (`details.reason`, `details.reasons`) so *Book all* can move
   on. A draft that an earlier booking of the same press made again (superseded) refuses with `draft_outdated`, which
   *Book all* skips as it skips `needs_look`. Explicit approval without `bookAll` skips this check, all but what the
   draft's VAT holds it on (`vatHoldForApproval` in `vat-schemes.ts`, the same check live `look` makes:
   `vat_gross_in_returns` and `vat_credit_note_booking`), which it reads under the same lock and refuses with
   `needs_look` (`details.reason`, `details.reasons`) from minor 61, or with `draft_outdated` below it
   (`checkVatHold`); the assistant's post card asks it first and offers no card for such a draft.
5. It freezes the proposal in `approved_snapshot`, with approver and time, and posts it with the approval's key.
6. It marks the proposal posted with its entry and emits `finance.proposal_posted` (with `bookAllPressId` when
   `bookAll` was sent, ids only).

`finance.entriesReverse` reverses a posted entry the same way, once per entry and once per key. Both emit their
event and tell the owner's apps.

`counterparties.ts` finds or makes a supplier or customer. It looks by VAT id, then registration id, then IBAN, then
name as compared (`normalizeCounterpartyName`). It adds what a new sighting knows that the row didn't. A row whose own
VAT id or registration id differs from the sighting's is another business: the sighting adds nothing to it and is
kept as a business of its own, without an IBAN another business already has. A posted payment of one supplier's or
customer's items teaches that row the bank line's IBAN (`booking/learn-iban.ts`, from `afterPosting`), up to ten: never
an IBAN that isn't well formed, one a payment provider collects on for many shops (the line's name says “via” or names
Mollie, Stripe, PayPal, escrow foundations (“derdengelden”) and the like, core's `collectedByProvider`), a batch's, one
of the burrow's own accounts, one any counterparty already holds, or one on a line whose name isn't the row's own as
rows compare names (`normalizeCounterpartyName`; one that only contains it is another party's), is also another row's
name, or carries another legal form (“Voorbeeld Beheer C.V.” for “Voorbeeld Beheer B.V.”, `legalFormOf`). A row's
name follows its documents (`counterparty-names.ts`): an hourly round, first soon after a start, gives each row the
name most of its invoices, credit notes and receipts give (copies, letters that are no invoice and unreadable files
left out), the newest of them when
as many give another, through `finance_name_counterparty_again` signed by Finance's signer. A sighting never renames a
row, so without the round a first reading that got the name wrong (the bank's name, the buyer's, a name cut at an `&`)
would keep it after the documents were read again right. Nobody renames a row by hand.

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
Statements and lines are read through `finance.bankStatements` and `finance.bankLines` (`routes/bank.ts`). A statement
says whether its opening plus its own lines gives its closing (`balanced`): the lines its file listed, kept when it was
stored (`linesInFile`), so lines an earlier overlapping file brought still count; the sum of its stored lines is exact or
refused (`too_large`). It also says how far it opens from where the account's statement before it closed (`gap`, with
that statement's last day), exact or refused (`too_large`): the statement before it is, of the account's statements
that end before it starts (on an earlier day, or on its first day when both give times and that one ends by them at or
before its start: `endsBefore`), the one that ends last by the bank's times, else their balances (`bank/order.ts`,
`lastBefore`, as the import's preview weighs it), never the one stored last; when that can't be told it says so
(`beforeUnknown`) and gives no gap. The Bank card says a gap after a statement of the same day as missing earlier that
day.
Statements come newest last day first; of an account's statements ending the same day, the one ending last comes
first, by the same order, weighed against every one of them ending that day; when that can't be told each says so
(`orderUnknown`). With `latest` the answer is each account's latest statement alone, chosen that way among all of its
statements before any paging, accounts in the bank accounts list's order: what the Bank card shows. Lines come newest
booking day first; `open` takes only those not booked yet before the page is cut, and then the answer also counts the
lines waiting per bank account over every page (`waiting`) and brings the page's drafts (`proposals`).

**Preview.** `importsPreview` reads the file outside any transaction with the readers in `formats/` and works out what
the import would do (`imports/preview.ts`): its period, counts, totals and problems. A blocking problem keeps it from
running. Its problems come in the order they matter, at most 200 (`shownProblems` in `imports/work.ts`): the blocking
ones first, then those running it relies on having shown (a changed payroll run), then routine warnings. A problem
about a payroll run also carries the line the run starts on (`line`), which the card shows after its words. A
problem's place (`at`) is at most 80 characters with its own words whole: a code, reference or number from the file is
shortened inside it with `…`, the longest first (`placeAt` in `formats/place.ts`), so `account <code> open items` or
`statement <ref> line <n>` keeps what it says after the name. The Import
tab lists the first 8 and every one with *Show more*. Problems include an unknown account, a missing opening-balance account, a closed month, a statement for another
bank account, a statement that doesn't balance and a VAT return without its period. A CSV file goes only into the
business it was uploaded for as an import (`other_administration`, `upload`). An opening or payroll CSV may name its
company in columns of its own (a name, a KVK number or a VAT id: `COMPANY_COLUMNS` in `formats/csv-common.ts`); one
that does is checked against the business like an audit file (`csvCompanyProblems` in `imports/company.ts`, the VAT id
against those the business had on the opening day or in the payroll's months), on the preview and again when it runs.
An opening CSV may also say its day (`as of`, `peildatum` and the like, or `date` in a balance file): one day in every
row, and the books' start date (`opening_date` otherwise). Its amounts are in
the books' currency (euros for the VAT return), read in the notation the file shows (`formats/csv-common.ts`): a file
whose separators could be either is `unreadable` (`amount notation`), and another currency in a column, a header or a
cell is `other_currency`. A file whose amounts add up past
what an exact cent count holds is `unreadable`, and an XML file of more than 2,000,000 elements `too_large`
(`formats/xml.ts`). Account codes are read whole, as the file writes them, never cut short: where an import can't keep
one, it says so (below). An audit file must be the business's own (`imports/company.ts`), on the preview and again when it
runs:

- its currency is the business's (`other_currency` otherwise), and one Whombat doesn't know is refused. A file without
  a currency element is read as euros, so books kept in another currency refuse it (`currency EUR`); one that gives the
  element empty (`<curCode/>`) or names a currency it can't read is `unreadable` (`header currency`), for the books and
  the accountant's figures alike, and has no currency to compare. Its amounts are read exactly in the currency's decimals:
  one with more is `unreadable`, and a declared total or line count that can't be read is a mismatch;
- a value the file gives but that can't be read is refused (`unreadable`, blocking), never taken for one it left out:
  a day (the header's, the opening's, a transaction's, a line's), a debit or credit side, an account's kind (balance
  sheet or profit and loss) or an open item's (sales or purchase). Only a value that isn't there takes its default:
  the opening on the file's first day, a line on its transaction's day, the side from the amount's sign, the kind
  guessed from the balance or the counterparty (`formats/xaf.ts`, so the preview and the run, for both targets); a day
  given as an empty element is there and unreadable. A day is read whole (`xafDay`): an `xsd:date`, with a time zone
  of at most ±14:00 or a time of day at most, and anything else after it (`2026-01-01broken`) makes it unreadable. The
  header's two days must run forwards (`unreadable`, `header dates`);
- each identifier both sides give agrees (`other_administration` otherwise): the KVK number, eight digits, and the VAT
  id, whole with its country, which may be the business's current one, its VAT number or one it had on a day of the
  file's year (the VAT-id changes routing reads). A Dutch VAT number the file writes without its `NL`
  (`000099998B57`) is compared as `NL…`. A VAT id another business has too (by either its `vatId` or `vatTaxNumber`,
  `othersVatIds` in `imports/read.ts`) decides nothing without a KVK number: the name does then;
- an identifier the file leaves out, or writes in a shape that isn't one (a fiscal number where the VAT id goes), isn't
  compared;
- only when no identifier could be compared does the name decide: the legal name, the short name, a trade name or a
  former name;
- a file with no identifier to compare and no company name is refused (`missing_field`, `company`);
- an open item whose opening line can't be found is refused (`missing_field`), and as the accountant's figures a line
  without a day, or one after the file's year, is refused (it would count in no month end);
- an opening balance dated after the file's first day is refused (`opening_date`, `opening <day> after <first day>`),
  into the books and as the accountant's figures: it can't be the balance of the days before it. The parser says it
  (`formats/xaf.ts`), so the run, which reads the file again before its first chunk, refuses it too. An opening dated
  on the first day or before it is the balance the year starts with, and `openingFromXaf` treats an `opBalDate` one day
  before `header.startDate` (such as 31 December for a 1 January start) as `header.startDate`.

A statement file for one of the
administration's accounts also gives its figures (`bank`): the account, the opening balance of the statement that starts
first and the closing balance of the one that ends last, the lines in and out, whether it opens where the statement
stored before it closed, and whether it adds up: each statement on its own, and the opening plus the money in less the
money out is the closing (`accountFigures`; the card checks that sum again, also for an older preview), and no
statement but the one that opens the file opens in a gap (gaps that cancel out don't add up either). A bank file's
totals say their currency (`totals.currency`): the statements' one currency, or null for several, which have no total.
The card for several accounts shows the counts, the lines imported before, the repeats and the money in and out in
that currency, and no total when there is none or for such a preview made before it was said. The command
`finance_store_import_preview` keeps the answer as a `previewed` import, with the business's version it read (`basis`)
and what else it read that running it needs unchanged (`depends` in its `progress`; `imports/depends.ts` compares them):
each statement's bank account with its ledger account and currency, and for an opening that day's opening revision (the
newest entry number among other imports' opening entries of the day and their reversals dated that day, `openingRevision` in
`imports/posted.ts`, read before the posted figures) and its due dates' revision (the highest `opening_dates_revision` of
the business's other imports, `openingDatesRevision`), so a date-only correction makes another file's preview stale. The same document, kind, administration, target and period (only
the accountant's VAT return has one, kept in the import's `progress`) again answers with the import made of it before,
unless that one was only previewed, or failed and its business or what it read changed since, or failed as `stale`
(a chunk found a change under the lock); then it is read again. So
a return previewed for one period runs for that period, and the same file previewed for another period is another
import.


**Run.** `importsRun` runs only an import whose business, bank accounts and opening are as its preview read them
(`stale` otherwise: the Import tab reads the preview again), and so does each chunk; one that failed as `stale` is
refused the same way until it is previewed again. A chunk that changes the chart (an
audit file's accounts) moves the basis on with it. It marks the import `running`, notes who ran it and hands it to the
runner (`imports/runner.ts`), which works after the commit, one import of a box at a time. The runner reads the file
once and cuts it into chunks of a few hundred rows (`imports/plan.ts`, `imports/sizes.ts`). Each chunk is one command,
`finance_import_chunk`, committed as the person who ran the import (`imports/apply.ts`). The import's `progress` says
which chunk is next. The same file is always cut into the same chunks, so `startFinance` (`start.ts`, called where the
server starts) picks up every import still `running` after a restart at its next chunk. Turning Finance on does the same
for that box's imports, which the switch stops between two chunks, and *Run* on a `running` import hands it to the
runner again. A chunk that comes late is skipped. When every chunk is in, `finance_finish_import` marks the import
`done` with its summary. A refusal marks it `failed` with its code, and running it again goes on where it stopped; the
accountant's figures and an opening balance start over instead, since each is made equal to the file whole.

Each chunk of the accountant's month-end balances after the first checks that the year its first chunk cleared is still
its own (every row it wrote is there, and no other import's rows came into those months); otherwise another export of
that year came in while it was stopped, and it is refused as `stale` rather than mix the two. Every chunk emits one `finance.import_chunk` event with ids and counts, and
publishes `finance.changed`. A failed import gives the apps its code and, when the file was the cause, its problems
(`error.problems`), and the Import tab offers *Import again* on it.

**Opening balances** (`imports/opening.ts`, `imports/posted.ts`). The opening day is the administration's start date.
An import makes what opening imports posted on that day equal to the file, so it posts only the difference. What they
posted is what the books hold from them effective on that day: their opening entries of the day and the reversals of
them dated that day. A reversal dated later is a movement of its own month, so a new file for the day leaves it there:

- **Balances** are compared per account, leaving out the opening-balance account. That account takes the rest, so each
  entry balances.
- **Open items** are compared per account and item reference (`<counterpartyId>:<invoice number>`). Each item line has
  a line without a reference on the same account that takes it back, so items split a balance without changing it.
  They go only to the account with the receivables or payables role: open items, payments and reminders read only
  those. An item an audit file keeps on another account is a blocking problem (`missing_field`, `account <code> role`)
  until the owner gives that account the role. An item whose side the file says (an audit file's sales or purchase
  item, or a customer's or supplier's) must sit on that side's account (`missing_field`, `<item> <side> account`).
- What opening imports posted is read as exact sums, or refused (`too_large`).
- The keys are cut into ranges (`imports/ranges.ts`), sorted as Postgres sorts under the "C" collation. A chunk covers
  its whole range, so an account or item the new file no longer names is taken back too.

Each chunk that differs becomes one `opening` proposal made by `import`. It is approved and posted through the ledger
port in the same command, as the person who ran the import, under the key `fim-<import>-<chunk>` (with `-r<run>`
after the first run, so a run that starts over never meets an earlier run's keys). Each run notes the journal's last
entry when it starts: a chunk that finds another import's opening entry after it refuses as `stale`, so a run resumed
after another opening of that day came in never mixes the two. Its entry carries
the import's id. A definitive balance after a provisional one posts one difference entry, and its summary names the
imports it corrected (`corrects`: those whose entries for the day came before its own last entry and the day still
holds, so a run that posted nothing names nothing new). The same figures post nothing. The summary
counts and lists the entries the journal holds under the import's id, so one that started over says what its earlier
run posted too. Before the balances, the import adds the accounts an
audit file has and the chart lacks, as a chart change, and finds or makes the open items' counterparties. It adds only
codes Whombat's chart takes (`ACCOUNT_CODE` in `imports/opening.ts`: up to 20 letters, digits, `.`, `_` or `-`): a
balance or open item on any other code is `unknown_account` (blocking), and an account of the file's chart it can't add
is `unknown_account` (not blocking), both read by `readOpening` (`imports/read.ts`) for the preview and the run alike.

Each chunk also keeps which part of the opening stands half posted (`finance_opening_gaps`, one row per administration
and part). The plan names in each opening chunk the parts whose last range comes after it (`due`), a part not started yet
included: an audit file's balances go first and its open items after, so its balance chunks name the open items too. A
chunk that posts records every part it names with its import, and the chunk with a part's last range clears that part,
whichever import left it. So an import that stops between the balances and the open items leaves the open items
recorded. The row stays whatever happens to the import (a new preview makes it `previewed` again while its entries
stay), so no month closes and the start date stays until that part is whole (Settings).

A chunk with open items also keeps the file's due dates of its range's receivables under its own import
(`imports/opening-dates.ts`): a row in `finance_opening_item_dates` per import and item for each one the file dates,
none for one the file leaves undated or no longer holds. Reads take only rows of the opening in force, the business's
latest finished opening import into the books that held open items (`openingDatesInForce`), and only when this release
finished it (`opening_dates_revision` set), so while an import runs, and after it stopped or failed, the finished
opening's dates are the ones read, and a correction finished by a release that kept no dates makes the older dates stop
reminding. A runner going on with an import first stages again the dates of the ranges written before
(`finance_stage_opening_dates`, `restageOpeningDates`), as a release that kept no dates may have written them, so an
import that runs across an update finishes with its whole set. When an import holding open items finishes, its finish
transaction makes its dates the ones read (`switchOpeningItemDates`): the other finished imports' dates go (one that
still runs keeps its own), and its `opening_dates_revision` moves past every other import's when the dates read
change, else takes the highest there is; running the same dates again changes nothing. A chunk that posts publishes
`home.changed` (it can settle an overdue invoice, the last one included, also from an empty open-items range); the
finish of an opening import publishes the reports area and `home.changed`.

**Bank statements** (`bank/camt.ts`, read by `formats/camt053.ts`). A statement's IBAN must be one of the
administration's bank accounts. Its money is read only in its own currency, to that currency's decimals: an amount in
another currency is `other_currency`; an unknown currency, extra decimals, a missing direction, a first day after the
last or a line booked outside its days is `unreadable`; sums past what a number holds are `too_large`. So is a day or
time it gives that doesn't read whole (the statement's, a balance's, a line's booking or value day: `2026-01-01broken`
is no 1 January), one whose element is there but empty, a zone more than 14 hours from UTC (`+14:59`), and a line's
status element that isn't booked, pending, information or future, a status in the bank's own words (`Prtry`) included:
never made up from the rest, nor a line left out unseen. A line without a status element is booked. The statement's
start and end times (`FrDtTm`, `ToDtTm`, else the date-time of the balance that gives that end's day, unless both
balances are stamped with one moment) are kept beside its days (`from_at`, `to_at`; a time without a zone is read as
UTC). A statement is known by what it says, whole (`statementFingerprint`: its reference, account, currency, days, balances and every line).
One already there (by bank account and reference) with the same fingerprint, and no time both give that differs, is the
same statement: the lines it lacks go in and the rest are skipped, so a statement that stopped after its first chunk
goes on after a restart. Another fingerprint or other times under that reference is another statement, refused on the
preview, within a file and again when its chunk is stored, under the lock (`duplicate`, blocking). One stored before fingerprints were kept is compared on its days, currency, balances and
its lines counted and added up; from the same file it goes on and takes its fingerprint. Each chunk reads the
statement's bank account again: one that is gone is `unknown_account`, one in another currency `other_currency`. A
statement without an id or sequence number is known by a hash of its account, days, balances and lines, and its times
when it gives them (one with days only keeps the reference it had). A line another
statement brought already is skipped, so an overlapping export adds only what is new, and the preview counts a line that
would be new once per bank account, however many of the file's statements hold it (`bank/repeats.ts`). A line with the
bank's own reference (`AcctSvcrRef`; `NONREF` and `NOTPROVIDED` are none) is the movement of that reference, day and
amount, whatever text an export adds or leaves out (`movementKey`); the same reference with another day or amount,
stored or earlier in the file, is `duplicate` (blocking, `statement <ref> line <n>`), on the preview and under the lock.
One without it (a payer's end-to-end id is not enough: a payer may use one twice) says only its days, amount,
counterparty and words, so two movements can say the same: it is the stored line only when its statement can't have
left that one out, by the two statements' days, times and balances. On a day one of them holds whole, or where both
start or both end, they overlap, and it is a repeat (an extract inside a longer statement). On a day where one ends and
the other starts, the bank's times tell first: one's end before the other's start says they share no line on its own,
and hours that hold the other's hold its every line. Otherwise the money between the one's closing and the other's opening is what
moved in the hours both hold, if they overlap. It is weighed against every line the other statement holds that day,
also those another statement brought before it: a statement whose lines are all stored under it is read from its rows,
another from its own file in the archive, read again while its fingerprint is still the one stored (one whose file
can't be read so is told only by its times). When all the lines both hold make that money and no smaller set does, it
is a repeat (overlapping exports); when no set of them can, it is a movement of its own (two €10 coffees, morning and
afternoon, or morning and evening). When a smaller set makes it too (a debit and its refund left out), only some make
it, or all do but the two also run on (straight or through the statements between), the line is `unclear_repeat`
(blocking, `statement <ref> line <n>`). A statement's identical lines are taken in their count's order: as many as the
statements that are the same brought are repeats, each stored movement once however many statements hold it; past
those, as many as one of them holds, or another that can't be told brought, can't be told. A movement of its own whose
hash another statement's line has is stored under a hash of its own statement's (`ownLineHash`), which a re-import of
that statement finds as its own. The preview decides every line and the chunks carry its answers (`repeat` on a line)
with what it weighed them against (`evidence` on the statement head, `evidenceOf`: the other statements over the
statement's days, their figures, times and how many lines are stored under each, apart from the statements of the file
itself). Under the lock each chunk takes those answers only while that is still so; a statement that came in since, or
more lines of one, refuses the chunk (`unclear_repeat`), and the next run reads the file and the stored statements
anew. A line it calls a repeat must find that movement stored, and a line with a bank reference it calls new must not
find it stored as often as its count.
An export may say a movement in other words than another export of it (a longer remittance text, a payer's reference
it leaves out). So a line no line of an overlapping statement says word for word, where that statement holds a line of
the same day and amount none of this one's lines says word for word, is `unclear_repeat` too when the two statements
can overlap there with such lines taken as one (`otherWords`, `sharedInOtherWords`; two different bank references are
never one): in one file, across files and, through the evidence each chunk carries, under the lock. A preview with
such a line says nothing adds up.
Two statements whose days and times say one holds the other's part of a day (one has the whole day, the bank's times
put one inside the other, or both start or both end on it, so one of the two holds the other's) hold the same
movements there, word for word, and two that start or end at the same moment by the bank's times have the same balance
there (`disagreements`, `partHolds`). A statement that doesn't, such as a corrected export of the same hours with other
lines, is `unclear_repeat` (blocking): at each of its lines the other should hold and doesn't, else at the statement.
A stored statement whose file can't be read again is weighed by the lines stored under it, so only a line it has that
the other lacks tells. The preview reads the stored lines over the statement's whole days for it; under the lock the
evidence each chunk carries keeps it, and the next run weighs it anew.
A statement the file holds twice (the same
account, reference and fingerprint) is stored once: its copy rides in the plan as a repeat (`repeat` on its chunk's
statement head) and counts as there already, its lines too (`statementsSkipped`, `bankLinesSkipped`). Two different
statements under one account and reference in one file are `duplicate` (blocking) on the preview. The times its copies
give are gathered, each end from whichever copy gives it: a copy is weighed against all of them, so one with days only
never lets two copies with other times pass, and the first copy, which is stored, carries them all, to be compared with
a statement stored under the reference and to fill each end that one was stored without (the start and the end on
their own). Each statement's own
problems (a line its reader couldn't read, which it leaves out of the lines, a line without a day, a missing balance)
are said before it is taken for a copy, for one stored before or for one the file's earlier run stored part of, and
block the file as they would on their own; the same problem of two copies is said once. The preview says a line the
file holds before as a repeat (`bankLinesRepeated`, by the same rule against the file's earlier statements), apart from
the lines imported before (`bankLinesImportedBefore`: those it calls another statement's, and those stored under the
statement already; a line it can't tell is in no count, and the card says only this count, or for a preview made
before it none when such a line is there), and counts the money in and out (`totals`, `bank.linesIn`, `bank.linesOut`) with each repeat
once. Its opening and closing are those of the statement that starts first and the one that ends last, statements of
one day ordered by the bank's times, else by their balances (one opens where the other closed; `bank/order.ts`); when
that still leaves statements with other figures it says so (`bank.unordered`: no opening or closing, nothing adds up).
The preview checks that each statement balances and that it follows on from the closing of the statement before it:
the one, of the file's and of those stored, that ends last before it starts (on an earlier day, or on its first day by
the bank's times, both given), of one day by the bank's times, else their balances (`order.ts`, `lastBefore`, which the
Bank route uses too), never by which came in first, so an extract inside a longer statement follows on from nothing.
It is weighed once all the file's statements are gathered, each with every time its copies give and those stored under
its reference, against all of them wherever the file has them (`continuity`), and the gaps are said in the order of
their days and times; `followsOn` is that of the statement that opens the file. When that one can't be told, the preview and
its card say so (`bank.beforeUnknown`) and say no gap. A file's chunks are cut in the order its preview read the
statements (`depends.statementOrder`: by days, then the bank's times); a preview kept before that order runs by days
only, so a run an earlier release started resumes at the chunk it stopped at. A chunk holds at most as many statement
heads (500) and lines (2,000) as its command takes: it is cut before a head only when it holds 500 already, so every
chunk an earlier release cut that its command could take is cut the same. Its totals add up only statements of one currency. Each CAMT entry keeps its payment count when it holds a batch
(`transaction_count`: the sum over every `NtryDtls` of the larger of `Btch/NbOfTxs` and its `TxDtls`, `null` for a
single payment), kept out of `lineKey`, `movementKey`, `lineHashOf`, `contentRef` and `statementFingerprint`. Lines
dated before the business's first day or in a closed month are stored already marked looked-at and are omitted from
`bankLinesStored`. After the commit, the `bankLinesStored` hook hands the remaining new lines to the bank's matching. A
line still `new` and untouched since it was stored (a restart between the commit and the hook) is matched when the
server starts and every hour (`matchStrandedBankLines`, queueing open-day lines ahead of blocked ones so pre-start lines
never crowd them out); every line matching looks at is stamped, so it is taken once. After it, the same round books the
payments that surely pay a booked invoice and the tax payments whose answer is certain on every box
(`bookSureEverywhere`).


**Payroll runs** (`imports/payroll.ts`). A run is stored once per administration, provider (`csv`) and run reference
(`finance_payroll_runs`). It gets one draft `payroll` proposal on the period's last day. Its lines are placed by what
they are, not by the provider's account codes: on the account with that part's role (`payroll_payable`,
`wage_tax_payable`, `pension_payable`, `wages`, `employer_charges`, `pension_costs`), else on the template's code for it
(1760, 1770, 4000, 4010, 4020) while that account still has the template's name, so a chart with other codes books
payroll by its roles. Charges and pension costs fall back to the wider wage accounts. They are added up per account. A
line whose words say nothing, on either side, can't be placed: it goes to the suspense account, apart per account of the
provider's and named by it. A file's runs are told apart by the reference as stored (its first 80 characters). A
problem names a run whole (`run <ref>`) when it fits, else by the reference's start (`run <start>…`), and carries the
line the run starts on in its own `line`, which no other run of the file shares (`imports/payroll-said.ts`): a run whose
reference only reads like another's cut one is still told apart. A run under a
reference already stored is skipped; when its period or lines differ (compared by the fingerprint the stored run keeps,
or for a run stored before it was kept, the one its import kept in its `progress`), the preview says so (`duplicate`,
`run <ref> changed`, not blocking, before the routine warnings) and keeps, by full reference, exactly the runs whose own
warning its list shows (`depends.payrollSaid`); changed runs that don't all fit in the list beside its blocking problems
make the file `too_large` (`payroll runs changed`). Each chunk compares its runs again under the lock: a repeat is
skipped, and a changed run whose exact reference the preview kept is left as it was and counted apart
(`payrollRunsChanged`, “changed pay runs left as they were”); any other changed run (its original came in after the
preview) refuses the chunk as `stale`, naming the run (`duplicate`, blocking), and a new preview of the file says it. A
preview kept before `payrollSaid` kept `depends.payrollChanged` and said runs in words cut at 80 characters: a run
counts as said there only when its list shows the run's words and they name no other run it kept (`saidRuns`), and one
whose words stand for two of its runs counts as changed since (`dependsChanged`), so *Run* asks for a new preview. A run the same import stored before it stopped and was
previewed again counts as made, with its draft, not as a repeat; so do a bank file's statement stored under its own
document by an earlier run of the same import, and its lines already under that same statement (a line another statement
of the file repeats stays a repeat).


**The accountant's figures.** An audit file as reference replaces the month-end balances of the days it covers (the
header's start and end day; a file without both is refused). It gives a balance only at the month ends on or before its
last day (`xafMonthEnds`): a month it ends inside keeps the month end it had, which the preview says (`missing_field`,
`month end <day>`, not blocking), and a file that covers no month end is refused (`month end`). Its first chunk clears
its own days, which hold every row it writes, and a chunk with a row outside them is refused, so each month end is one
export's. It keeps every account the file has a balance on, under its exact
code, also one Whombat's chart can't take (`70/01`): the comparison matches a balance only by that code, so it stands
beside nothing in the books rather than going missing. A code of more than 40 characters, or with something
unprintable, is `unreadable` (`account <code>`, blocking), so nothing is replaced. The preview and the run read the
file through one function (`readXafReference` in `imports/read.ts`, `imports/reference-balances.ts`), so the rows the
preview counts are the rows stored. Until it is done, the comparison of a period in that year waits (see Reports). A VAT return needs its period in the preview and
replaces the earlier import of that period, in one chunk. The period must be one of the business's own VAT periods (a
month, quarter or year as it files) that ends on or after its books' first day, and the books must be in euros
(`imports/reference-vat.ts`); figures typed in by hand are held to the same. A file that names its period or the VAT id
it was filed under must name that period and one of the business's VAT ids in it.

## The bank link

From session minor 65 (`FINANCE_BANK_LINK_MINOR`) the bank's lines come in by themselves through the owner's own
Ponto integration, as statements through the same import path as a CAMT file. The owner links the banks on Ponto's
site and makes a custom integration there (“AIS only”, so it may only read), then gives the box its client ID and
secret. Nothing else is registered: no redirect, no client certificate and no public address; the box only calls
`https://api.myponto.com`.

**The pilot.** Each box has a switch for the bank link, off by default (`pilot.ts`, `finance_module.bank_link_pilot`).
Support turns it on or off through the runtime's root socket (`POST /finance/bank-links/pilot` `{on}`, committed as
the owner; `GET /finance/bank-links/pilot` and `GET /finance/bank-links` say whether it is on). Only while it is on does
Settings offer a link and the box save a new one (`bank_link_pilot_off`); links made already keep reading either way.

**Linking.** `finance.bankLinkSave` (`routes/bank-link.ts`) asks Ponto for a token first: credentials Ponto refuses
are `bank_link_refused`, and a token whose scope isn't proven to only read is `bank_link_can_pay` (`readOnlyScopes` in
`ponto.ts`: lower-cased, it must hold `ai` and nothing but `ai`, `name` and `offline_access`, so a missing scope, `pi`
or anything starting with it is refused); nothing is kept then. A client ID another link has already is
`bank_link_twice`. Otherwise the client ID and secret are sealed with the link (`provider.ts`, `sealCredentials`, each
bound to its link and part, as every connection the box signs into is sealed; never in the Vault), the command
`finance_bank_link_save` stores them, at most 20 links a box, and the reader reads the link at once. The command checks
the pilot and the other links' client IDs again under the write lock, so a save that waited for Ponto's token can't
slip past a pilot switched off meanwhile or a second save of the same integration. The secret never comes back: the
apps see a link as its provider, the last four characters of its client ID, when it read and reads next, what keeps it
from reading (`refused`, `can_pay`, `unavailable`, `failed`) and since when, and each account Ponto gives
(`finance.bankLinks`, read through an export stream). Saving with a link's id gives it new credentials and clears its
problem. `finance.bankLinkRemove` forgets the link and its sealed credentials; what it brought in stays.
`finance.bankLinkAccountRemove` takes an account Ponto no longer gives (`gone`) off the link. The box can't revoke on
Ponto's site: the screens say to delete the integration under Integrations.

**The disk.** `finance.bankLinks` also says whether the storage holding the sealed credentials and the key that opens
them is encrypted (`disk.ts`, `allEncrypted`): the appliance names Postgres' data folder and the secrets folder in
`WHOMBAT_SECRETS_STORAGE`, and each is followed through its mount to the block devices under it, read from `/sys`,
since the server runs without the box's `/dev`. A mount stands on its own device or, for btrfs, on every device of the
volume it was mounted from (`/sys/fs/btrfs/<volume>/devices`, and only when they match the kernel's member list in
`devinfo/` with none `missing`, since a missing member leaves no entry under `devices/`), its source found by its device-mapper or block name in
`/sys/class/block`. A device is encrypted when it is dm-crypt or built only on dm-crypt devices, and a volume only when
every device under it is. `true` only when all of it is; `null` when it can't tell, also when not every device can be
found. The apps warn unless it is `true`.

**The provider seam.** `provider.ts` is the one place that knows who reads the bank: `openReader` gives a reader of
accounts and lines from the provider and its credentials. Ponto Connect through a Whombat Link add-on reads the same
data API with a token it holds, so it plugs in there without new screens.

**When it reads.** Ponto fetches from each bank by itself at 02:00, 08:00, 14:00 and 20:00 Brussels time; a fetch the
box would start needs the person at the bank, so the box never starts one. The reader (`reader.ts`, started by
`start.ts`) looks every 10 minutes whether a link is due: each link reads 75 minutes after a run plus 0 to 30 minutes of
its own (a hash of its id), once when it is made and whenever the owner presses *Read now* (`finance.bankLinkRead`).
When Ponto doesn't answer or refuses, also inside one account's read, the whole link has the problem (`unavailable`
tries again after 30 minutes): the accounts keep where they stood, and what the read stored before it stays. A read
that stops on an error of Whombat's own records the link's problem as `failed` and reads again at the next slot, so it
doesn't read the whole history again every 10 minutes. A box that was off reads at its next slot what it missed. It reads as Finance's own signer (`finance_bank_link_state` and
`finance_bank_link_store` are on its list in `module.ts`); both carry the time of the link's credentials as the read
used them and write nothing when the owner changed them since.

**One read.** The reader asks for the link's accounts once and, per account, every page of booked lines to the end
(`ponto-read.ts`, following `links.next`, at most 200 pages of 100), then its pending lines with their own reader. A
page whose next link can't be read, or a booked line without an id or a day Whombat can read, makes the answer
incomplete and the account behind (`unreadable`); a list longer than 200 pages makes it behind with a reason of its own
(`too_many`), and statement files fill its days. Pages Ponto fetched again while they were read (their fetch times
differ) prove nothing, and the account waits (`page_time`). Each account is matched to the books by its IBAN and
currency.

**Which days settle.** Ponto looks back four days for lines a bank books late, so a day is settled once Ponto's last
successful fetch is five days after it (Brussels days; `schedule.ts`, `settledThrough`). For each account in the books
(`settle.ts`):

- the feed opens after the last statement in the books, a file's or the link's, once its import finished
  (`opening.ts`); while it is still being imported, or its import stopped, the account is behind (`unfinished`). Where
  a statement ends is read from its file's end the same way everywhere (`statementEnd`: the reader, the store under its
  lock, closing a month and the stall check): its last day is whole only from 23:59:59 in Brussels time; an end at
  00:00:00 that starts its last named day covers the day before whole, so the link takes the named day; an end without
  a zone is read in Brussels time (`to_at_local`); and an end stored before that was kept is whole as a clock reading,
  or as an instant in the day's last second in Brussels (a bank's `23:59:59+01:00`), and a repeat export that gives the
  same end fills the flag. After a statement that ends partway through its last day the rest of the day would belong
  to nobody, so the link doesn't join, and once the link would settle that day the account is behind (`partial`).
  While every statement ends before the day the link started from, the feed keeps that start, so an older month
  imported later doesn't move the link's first day back;
- without a statement the link invents no opening: the bank's balance proves the closing of the last settled day, so
  that day is where the feed starts (kept on the account as its start), nothing is stored for it, and the days after it
  come in at later reads. The days before come from a statement file; the apps name the first day (`from`) until a
  statement holds the day it started from;
- after a statement file, a line on the feed's first day that may be one the file holds on its last day (the same
  amount and nothing to tell them apart, `bank/mixed-sources.ts`; for a file that ends at midnight, also on the day it
  names) makes the account behind (`overlap`). It is weighed before the balance, so a line held twice is named as such;
- the balance and the lines are weighed only when they are one snapshot: the balance's time is Ponto's
  `currentBalanceReferenceDate` (without it the account waits, `balance_time`), the booked lines must be fetched at
  or after it and within the hour (`lines_time` without a fetch time, `cutoff` otherwise, with the minutes between),
  and no line may be dated after it (`line_after`);
- a day goes in only when the opening plus the day's lines reach the bank's booked balance at the last settled day's
  end: its current balance less every line booked after that day. Lines not booked yet need no execution date and are
  only ever summed: a bank in `PENDING_IN_BALANCE` counts them in its balance, so their sum is taken off; one in
  `PENDING_OUT_OF_BALANCE` leaves them out; every other bank is unknown, and while it holds any, two that cancel out included, nothing is proved and the account waits (`pending`). When the
  sum counts, the pending list must be read whole (`pending_unread`) and come from the same fetch as the booked lines
  (`pending_time`). Both lists are empty until a month beside statement files shows a bank. A balance that doesn't add up stores nothing and the account is behind (`balance`);
- a wait stores nothing and counts no day as checked; one that goes on makes the account stalled (below). The
  account keeps its last wait's reason and when it was seen (`last_wait`, also when the store finds the opening
  moved, `moved`), and the read logs them;
- only booked lines are stored; each day with lines is one statement with the fixed reference `ponto:<day>`, its
  lines in Ponto's execution-date order, each with Ponto's transaction id (`provider_tx_id`) and Ponto's
  `internalReference` (`provider_ref`), not the bank's reference, since whether it is the bank's `AcctSvcrRef` isn't
  known yet (`PONTO_REFERENCE_IS_BANKS` in `days.ts`);
- a line in another currency, or with more decimals than the currency has, makes the account behind (`unreadable`);
- one pass stores at most a chunk's worth of whole days; the reader passes again, at most 20 times a read, and the
  furthest day it reached counts. The account's last settled day (`through`) moves on only as far as statements whose
  lines are all in and the link's own checks hold every day since the last it proved (the walk of Closing a month,
  `close.ts`): when a newer file becomes the opening, or days are stored after it, a gap before it keeps that day
  where it was.

The statements then take the import's way without an import row of their own: the preview's guards
(`previewStatements` in `bank/camt.ts`) and the chunk's under the lock (`applyBankChunk`), which reads the opening
again and stores nothing when it moved: another statement, or the same one ending elsewhere (its last day, whether
whole, its stored end time), as when a repeat import gave it an end time while the reader weighed it. `finance_imports` holds only the owner's files, so the Imports list reads it as
it is. Each store archives Ponto's answers as they came as the statements' original (`envelope.ts`,
`whombat-bank-link/1`, with whether `referenceIsBanks` held): a JSON file read again only by the link's own reader
(`readStored` in `bank/camt.ts`), never by the CAMT reader, which gives the same statements line for line.

**Files and the link side by side.** The link files a line under the Brussels day of Ponto's booking time, a statement
file under the bank's own day, so a payment near midnight can sit a day apart in the two. Until both carry the bank's
reference, `bank/mixed-sources.ts` refuses what it can't tell apart, in the preview and again under the lock: a file
over the link's days or within a day of them while a line there has no bank reference, and, where a file's days and
the link's meet, a line on one side's last day and the other's first with the same amount and nothing to tell them
apart. The link's days run from the day after the later of the last file before them and the day the link started from
(`linkCover`), so a file of older days imported after a start leaves the start where it was, in the reader and
under the store's lock; the lines are read by
date range. The link stops for such an account (`overlap`); a file gets the problem's code in its preview, and a file
the link met while it was being imported is refused when its chunk is stored.

**Consent, a stopped feed and staleness.** Each account carries the date Ponto expects its bank's consent to end. From
15 days before (when Ponto emails the owner) it is `ending`, after it `ended`; an authorisation error on its lines'
fetch ends it earlier, until Ponto fetched again since or the expected end changed, so a renewed consent reads again,
also when Ponto gives no date. The reader weighs the consent by the clock as the read goes: before each page of an
account's lines and of its pending lines, and before each store; the store weighs the known end again under the lock.
A page whose fetch says the bank ended it stops the list there, and that end is kept even when a later page fails. A
read that stops partway still keeps each ended consent it found, without counting the accounts it didn't reach as
gone. Once ended the box asks Ponto for none of its
lines and writes nothing for it; the account is behind (`consent`) until the owner renews it on Ponto's site, and the
apps say it ended without a date when the bank ended it before the expected one. Ponto's last fetch older than two
days, or a failed one, makes the account behind (`stale`) once what is settled is in. An account in the books whose
last day (the link's last settled day, its start, or the last whole day of a statement whose lines are all in, never
a file still being imported) hasn't moved two days past when a working feed
would have moved on from it (the start of the sixth day after it), and never sooner than two days after the later of the
link first seeing it and the business adding it, is behind (`stalled`) whatever the reason, one waiting for its first
read in the books too (skipped once the business is stopped past `endedOn`): `views.ts` works it out from what is
stored, so it holds while the reader writes nothing, and storing a day keeps an account's reason and its timer. An account Ponto stopped giving after
the link brought days for it stays as `gone` until Ponto gives it again or the owner takes it off the link; what the
link brought for it stays.

**Needing the owner.** An account in the books behind for more than a day (`BEHIND_SAYS_AFTER_MS`; one behind only
because the link can't read it whole, `too_many` or `unreadable`, counts only while it is stalled too, since statement
files fill its days and importing them clears it), a consent that
ends or ended, or a link that can't read (Ponto not answering, or its reads failing, only after a day) needs the owner: To do's list carries
it from minor 65 on its first page (`bankLinks`, `linkNeeds` in `views.ts`), only for the business asked about, each
account behind with its own business, and the Inbox has one owner-only item per business
(`finance:<administration id>:bank_link`, opening `/finance/todo?admin=<id>&only=bank`; `inbox.ts` in `bank-link/`),
with the business's short name and no amount, IBAN or account name, its time never later than now (for an ended
consent, when the first account's ended). An app below minor 65 gets it without *Open*, with words saying to update the
app. A link's changes refresh the apps through `finance.changed`'s `bank` area, a quiet day that moves an account's last
day on included: *Read now* and a new link publish it even when nothing changed, and the hourly round
(`createWaitingReminderRefresher` in `inbox.ts`) publishes it, and the Inbox's change, when a link's needs changed.

**Closing a month.** `finance.periodsClose` refuses a month while a linked account in the books is proved in it only up
to a day before the month's end (`close.ts`, `bank_link_behind_month`, with that day), read under the write lock.
Proved runs from the link's last settled day or the day it started from, on through the statements whose lines are
all in (one the link stored, or a file whose import finished), each from its first day to its last whole day, up to
the first day none holds; days between two statements count when the later one opens at the earlier one's closing (a
quiet weekend the bank wrote no file for). A half-imported file never counts. Settings asks, and closes it anyway with `evenIfLinkBehind`; the app sends a body only with that
confirmation, so a box at minor 64 takes the close as before. The assistant's close-month card says when the link is
behind and to which day (in its facts, so a yes after the link moved on is asked again), and the owner's yes to it is
the confirmation. Lines the link brings in later are kept, but can't be booked in a closed month.

**What it counts.** The root socket's `GET /finance/bank-links` shows each link's state, its accounts' state and last
wait (`wait`: the reason, the minutes apart for `cutoff`, and when), the last store's counts (a whole read's, written once) and whether the box is in the pilot, and per month the lines the
link brought, how many are booked, and how many paid an invoice whose journal entry was posted after the line came in
(`counts.ts`): counts only, never an amount.

**On the web.** Settings → Finance has a Bank link group (`BankLink.tsx`) while the box has a link or is in the pilot:
each link with Ponto's logo and the accounts it gives with where each stands, the disk warning unless the disk is known
to be encrypted, and, in the pilot, the dialog that links a bank, leading with Ponto's own steps (with Ponto's link
that opens the integration form with its name filled in) before the two fields. To do shows what a link needs first,
in a section of its own, each row with the Bank tab's own chip (*Bank*); an account Ponto no longer gives offers *Remove from the bank link* there and in Settings. The
Bank tab says on each account whether it comes in by itself and whether it is behind. The words are in
`bankLinkModel.ts`.

## Booking

Finance's parts hand work to each other through `hooks.ts`. After a commit, `dossiersReady` names dossiers that became
`ready`, `bankLinesStored` names new bank lines, and `itemsBooked` names the items an approved document booked. The
listeners run as background work, one burrow at a time.
`startFinance` registers them when the server starts. They commit in chunks as Finance's own signer, `Finance`
(`principal.ts`).

**Drafts from dossiers** (`booking/dossiers.ts`). A ready dossier with an administration gets a draft from core's
`buildInvoiceProposal`:

- the account is the counterparty's default in that administration, when it fits the side and has no role: a revenue
  account for a sale, an expense or asset account for a purchase. One that doesn't (a supplier the business now sells
  to, or an account that took a role) is no default, and neither is the VAT code learned with it;
- the VAT code is the one the invoice reads, else the code of the Dutch rate it names (or its totals work out to), else
  the counterparty's default there, else that account's own (never while the account is the one a supplier card's
  choice taught without a VAT code and no booking taught one since: `bookingCounterparty` leaves the question open, so
  the line is `review`); a stated rate wins over a default that is itself a Dutch
  rate (21%, 9%, 0%) and is `review` against a default of another kind (VAT-free, reverse charge), and so is a default
  that doesn't fit the invoice: a code that charges VAT on an invoice without VAT or at another named rate, or a code
  without VAT on one that names a rate above 0%;
- where the other party is from is read from what the invoice shows first (its VAT id, else its address's country), then
  from what is saved of the counterparty (its VAT id, else its country; core's `evidencedCountry`), so a new invoice
  from a Swiss address counts as Swiss also for a supplier saved with a Belgian VAT id. On a purchase a Dutch code, from
  the rate or learned, needs a supplier read as Dutch: from elsewhere or from nowhere, the line is `review`. A sale
  stays Dutch unless its buyer is read as from elsewhere. A reverse-charge code the counterparty taught fits only a
  party read as from where the code says, on either side: the EU codes another EU country, the codes for outside the EU
  a country outside it, domestic reverse charge the Netherlands; any other party, or one read as from nowhere, makes the
  line `review`. The UBL reader places the parties the same way for its tax categories;
- under reverse charge the VAT the buyer charges themselves is at the invoice's rate only when that is a Dutch one (21%,
  9%), else at the rate the counterparty learned with its reverse-charge code (`default_vat_rate`, passed as
  `reverseChargeRate`); a foreign rate or none, with no rate learned, leaves the line `review`;
- without a default account, the main lines go to the suspense account marked as Whombat's guess (`placeholder`), so
  the draft can't be approved until the owner chooses an account. A Dutch rate the invoice shows (21%, 9%) stays on
  the line when the party is placed in the Netherlands (a sale's buyer also when nothing places it), so the account is
  the only question; any other VAT there is `review`, chosen with the account. A difference between the totals too big
  for rounding goes to suspense marked the same way;
- a supplier whose card in To do was answered *To sort out with my accountant* (its `supplier_choice` record in that business,
  and no fitting account learned since) has its purchase invoices and credit notes drafted on the suspense account on
  purpose (`fallbackAccountCode`): no placeholder, with the invoice's own VAT or the reverse charge the choice took;
- a credit note with a negative amount gets no draft: booking turns a credit note's amounts round itself;
- **open-item keys and rebooking**: every booked invoice or receipt with a counterparty opens an item via core's
  `itemRefFor` (at most 140 characters). A document without an invoice number, or the non-ordinary side of an accepted
  cross-kind numbered twin pair, opens `<counterpartyId>:~<dossierId>` (`isDossierItemRef`; `invoiceNumberOfRef` and the
  web's `paidInvoice` read no number from `~` keys). When a document is reversed and booked again, `keptTildeKey`
  (`booking/facts.ts`) reads its last reversed posting in its current business and keeps that `~` key only if its
  counterparty is unchanged and something besides its own postings and their reversals still leaves a non-zero balance
  on that item in that business (such as a payment), even if the document gains a number; otherwise the key follows the
  normal rule. `dossierPayment` and `bookedItem` read only the dossier's live draft or unreversed posting in its own
  business; opening imports pass no dossier id and open no item without a number;
- **credit notes**: a credit note linked to a document (an invoice, or a receipt for a purchase credit note) books its
  payables or receivables line on that document's item (`booking/facts.ts` `creditItem`, core's `creditedItemRef`): the
  item its active posting in this business opened (`bookedItem`), or while unbooked, what `dossierItemRef` will open.
  The owner's link wins over the number the credit note names, which stays on it as what the document said; an unlinked
  credit note whose credited number fits two or more live documents (same shared query `creditedInvoiceCandidates`) asks
  `credit_link` (clearing the credited number lets it book on its own item); one without a link and with fewer than two
  fits books on the number it names, or on its own number or `~` key when it names nothing. The link must fit: a live
  document of the same supplier or customer, credited kind, business and currency, with one item, and when booked, with
  at least the credit note open (in the books' currency; in another, anything open) unless the owner's *Ready* answered
  `credit_link` for that very document. Otherwise the documents planner asks `credit_link` and no draft is made. Booking
  checks again as it drafts: a link that stopped fitting plans it again (`saveDossier`), so it asks rather than sit
  ready without a draft.

The draft is stored with `storeDraftProposal`, made by `rule`, and the dossier becomes `proposed`. A dossier that isn't
`ready`, or that has a draft the owner or the assistant made, is left alone, so a second run drafts nothing. A ready
dossier with an administration and no draft that a restart (or the switch) left behind gets its draft when the server
starts and when Finance is turned on (`draftStrandedDossiers`). One whose last draft the owner rejected, or whose entry
was reversed, waits for the owner's *Propose a booking*. A booking
line points to the dossier's evidence document: the original first, then the UBL file, the PDF, a copy, an attachment.

**Drafts from bank lines** (`booking/bank-lines.ts`, the pure part in `booking/match.ts`, settled items in
`booking/settled.ts`, own accounts in `bank/own-accounts.ts`). The open items are the lines on the receivables and
payables accounts, summed per `item_ref` where the sum isn't zero (`booking/facts.ts`), read in one snapshot and in
their books' currency. Pending drafts (stored drafts not posted, rejected or superseded) reserve each open item per
business, side and item key in stored order (`createdAt`, `id`), clamped toward zero so open less pending never flips
sign (`booking/reservations.ts`); drafts moving an item away from zero or unable to post (before `startDate` or in a
closed month, or refused for their document whatever their day: a document dated before `startDate`, or Whombat's
untouched draft of a document its stopped business is about to lose, `documentLetsDraftPost`) reserve nothing, and stay
where the owner deals with them. Both own-business and other-business matching read the reserved open amounts, and for
them (and for a draft the owner asks of a line, and re-matching after a booking) a draft about a bank line dated after
its business's `endedOn`, which To do hides, reserves nothing (`withoutLinesAfterStop`); the owner's own settlements
(*Pays an invoice*, a pair's tap) and the other reads still count it. Settled
items from the last two years (active non-reversed items summing to zero, plus open items pending drafts take in full)
are read in one batched snapshot per run. An amount counts towards a match only when the line and the item are in the
same currency. Lines dated before the business's first day or in a closed month are skipped and marked looked-at.
Bank-line drafts store their `origin` (`match`, `bank_fee`, `fallback`) and `linesBy: 'rule'`. For each remaining new
line, in date order:

1. **Own-account line.** A line whose counterparty IBAN names another of the same business's own bank accounts in
   Finance (`isOwnAccountLine`) never matches an invoice and never asks `paid_by_other`. In the books' currency, with
   one open `transit` account, it is drafted as an own transfer (bank ↔ `transit`, `vatCode: 'none'`, `origin:
   own_transfer`), each leg as its own draft; not when the other leg (the opposite amount on the other own account,
   within five days) is booked by an entry, or drafted, that books this side's ledger account directly: then, and
   without a single `transit` account, it stays `new`.
2. **Its own administration's item (strong reference or corroborated match).** Core's `bestBankMatch` must be sure: a
   strong reference that names the open item (end-to-end id, payment reference, invoice number; 4-character references
   need the counterparty's IBAN and 5–6-character references need the IBAN or exact amount; uncorroborated references
   score `weak`), or the counterparty's IBAN with exactly the open amount (receipts, `documentKind === 'receipt'`,
   numbered or numberless, match by strong reference only). Before checking IBAN-only matches, other businesses or bank fees, if the line's
   reference hits only a settled item in the last two years on the line's side (`settledItemHit`), matching drafts
   nothing so a duplicate payment never spills onto another invoice. The draft books what the line pays against the
   receivable or payable with the item's `item_ref`; a part payment leaves the rest open. Matching hands on the very
   item that scored, with its administration and side, since two businesses can each have an item with the same
   reference.
3. **Another administration's item,** on a sure match only (never receipts). The invoice stays where it was
   booked and the line stays `new` at its own administration. The owner gets the question `paid_by_other` at the
   invoice's administration, naming the bank line (`bankLineId`): on the invoice's dossier when it has one, once while
   it is open, else one open question per bank line. Booking or setting the line aside answers it. This comes before a
   fee's words: a line with both could be either, so the owner decides.
4. **The bank's own costs.** Money out, no counterparty IBAN, not a known batch (`transactionCount > 1`), and a fee's
   words (`BANK_COST_WORDS` in core). The draft books it on the account with role `bank_costs` (4900 in the template,
   VAT exempt), in the base currency only. Bank lines don't keep the bank's transaction code, so the words are all there
   is to go on.
5. **Anything else** stays `new` for the owner.

Helpers exported for live draft review (`look`): `hitsOnlySettledItem` (`booking/settled.ts`), `otherOwnAccount` and
`isOwnAccountLine` (`bank/own-accounts.ts`), `financeDraftOnBatchLine`, `bankFeeOtherParty` (checking against the
account's own Dutch bank via `DUTCH_BANK_NAMES` in core) and `matchDraftOtherCounterpartyIban` (`booking/match.ts`),
and `counterpartiesByIbans` / `otherCounterpartyForIban` (`booking/facts.ts`).

A drafted line becomes `proposed` with its proposal. A line that has a live draft already keeps it.

**Proposals** (`booking/proposals.ts`, `booking/drafts.ts`, `commands/booking.ts`). The owner lists, reads, makes,
changes and rejects proposals. A proposal is read with its `problems`, worked out from the chart, the closed months and
the start date; from session minor 36 (`FINANCE_GUARDS_MINOR`, omitted below it), `finance.proposalsGet`,
`finance.proposalsList`, `finance.bankLines` and `finance.todo` also include `origin`, `edited`, live `lookReasons`,
`refuses` and `items` (display facts for open items on receivables/payables lines), each read computed in one batched
`inSnapshot` transaction; `finance.bankLines`, `finance.bankAct` and `finance.todo` likewise include each bank line's
`transactionCount` and live `notes` (`bank/notes.ts`: `before_start`, `closed_period`, `settled_reference`, `batch_line`).
A proposal made by hand is the owner's (`person`), or the assistant's in the owner's turn; on a bank line it gets
`origin: { kind: 'manual' }` and `linesBy: madeBy`, while non-bank drafts have `origin: null`. A draft for a dossier is
made only while the dossier is `ready` or `proposed` with no question open, by the route and the assistant's tool alike
(`not_ready` otherwise): a dossier the owner still has to check waits for their answers. A change needs
`expectedVersion` and keeps the draft a draft; it may carry the whole set of lines. A changed draft becomes the
changer's (`madeBy`), so a later draft run leaves it alone; `edited` is set when lines (compared as stored), entry
date, counterparty or invoice number change, and `linesBy` changes only when the lines themselves change (a description
change alone leaves both untouched while bumping `version`). `booking/drafts.ts` exports `isHandWork`,
`isManualHandWork` and `isUnedited`. The assistant's lines carry no placeholder mark, so while the draft
holds Whombat's guess, a line it leaves on the account that has the suspense role now keeps the mark; only the owner's
save drops it. A new draft of the assistant's for a dossier or bank line with a live draft keeps that draft's guess the
same way. A bank line's draft, made or changed, has the bank line stamped on its lines on the statement's bank
account (`bankLineId`); a line naming any other bank line loses it. Both `createProposal` and `updateProposal` strip
`itemRef` off any line that is not on a receivables or payables account (`dropNonItemRefs`), and the dossier payment
lookup (`booking/payment.ts`) reads `itemRef` only on receivables and payables lines. A line's other links must stay in
the draft's business (`ledger/links.ts`), or the save is `bad_request`:

- its counterparty is one of this box's;
- its open item (`itemRef`) names a counterparty of this box, the line's own when it has one, and is this business's,
  in no business's books yet, or the draft's own document item (from `itemRefFor`, including `~` keys);
- its document is one of the draft's dossier's. The owner's own entry without a dossier may also cite a statement or
  an import file of the business.

A proposal of kind `opening` made by hand is refused: only an import posts an opening balance. The list pages by `createdAt|id` and refuses a cursor it never gave.
After a posting:

- the dossier and the bank line become `booked` (the bank line only while it waits on this proposal);
- the main line's account and VAT code of an invoice become the counterparty's defaults in that administration, and
  under reverse charge its Dutch rate (21 or 9) beside them in `default_vat_rate` (a code that isn't reverse charge
  clears it). A booking teaches only when it books a dossier of that counterparty (an invoice, credit note or receipt) and no bank
  line, and its main line is on the dossier's own side (revenue for a sale, an expense or asset for a purchase).
  Whenever an approved invoice's counterparty has a learned account in that business (just learned or already learned),
  `redraftForLearnedDefaults` (`booking/vat-redraft.ts`) makes again that counterparty's other untouched rule-made
  suspense placeholder drafts (`madeBy: 'rule'`, unedited, with a placeholder cost or revenue line carrying a VAT code
  on the suspense account) on the same side in that business through `buildDossierDraft` and `replaceUntouchedDraft`,
  preserving every VAT rule, FX source and date while leaving drafts already on a real account untouched. A one-time
  per-business catch-up (`finance_redraft_for_learned_defaults`, `booking/learned-update-redraft.ts`, run through
  Finance's signer at startup and when Finance is switched on for a box and marked in `finance_milestones` as
  `learned_drafts:<adminId>`, with new businesses marked on creation) does the same for every untouched rule-made
  suspense placeholder draft whose counterparty already has a learned account in that business. In a
  `kor` or `exempt` period (read from the dated VAT scheme on `entryDate`, or on a gross purchase credit note),
  `learnDefaults` learns `defaultAccountCode` while never storing `none` as `defaultVatCode`, so switching back to
  `standard` drafts future invoices from that supplier at their VAT rate without review. Purchases and receipts dated in
  a `kor` or `exempt` period draft through a dedicated gross branch (`resolveGrossPurchaseCode` in
  `packages/core/src/finance/vat-scheme.ts`, `buildInvoiceProposal`) folding ordinary supplier VAT into cost with
  `vatCode: 'none'`; a group without VAT drafts `none` only with a Dutch VAT-free code on the document, or a learned
  `none`, `nl_exempt` or `nl_zero` code on a group naming no rate above 0%, and otherwise goes to `review`; a learned
  reverse-charge code fills it only for a supplier read as from where that code fits, as in a standard period (core's
  `learnedReverseChargeFits`). A purchase
  credit note drafts gross only when its matched credited invoice was booked gross (`creditedInvoiceBooking`, which
  reads a `none` line before a VAT-free one; an invoice booked with no input VAT is `no_vat`, not split), and posting,
  reversing or setting another VAT code on a purchase invoice (`finance.entriesSetVat`) makes again the unedited drafts
  of the credit notes that credit it (`redraftCreditNotesOf`). Approval never learns `none` from a gross draft on a
  `standard` day. A reverse-charged purchase in a `kor`/`exempt` period books cost, a non-deductible VAT cost line
  (`vatCode: 'none'`) and VAT due on `vat_reverse_charge` (or `vat_payable`) with no input VAT line, accepted by
  `reverseChargeMisfits` and approval (`allowNoInputVat`); a first such purchase on the suspense account drafts only its
  cost line, and choosing its account and code makes the other two on that account.

Rejecting a draft keeps the owner's reason on it (`rejectReason`) and gives its bank line back as `new` and its dossier
back to where the planner puts it (`planDossier`, the dossier as it stood with its draft): `ready` when everything about
it is settled, else `needs_review`, with its questions brought in line as any change of a dossier brings them. No draft
follows by itself. Reversing an entry does the same for the dossier and bank line it booked.

**`finance.bankAct`** sets a bank line aside (`ignore`, which rejects its draft and stamps `ignored_at`), brings it back
(`restore`, which clears `ignored_at`), or asks for a draft (`propose`). `propose` takes an optional `expectedDraft`
(`{ id, version }` or `null`; absent skips the
check, mismatch refuses as `stale`), and refuses lines dated before the business's first day (`proposal_problems` with
`reason: 'before_start'`) or in a closed month (`closed_period`). A line in another currency than the books' is drafted
only at the rate the owner gives (`fxRate`, books' currency per unit of the line's); without one, `fx_rate` is what is
missing. A draft asked for is matched as above, a line that has a draft already without what that draft takes of the
items (the new one replaces it); an own-account line or a line with no sure match goes to the suspense account,
and so does what a payment takes beyond its item, each marked as Whombat's guess (`placeholder`): the draft waits until
someone chooses where the money goes. A payroll line Whombat can't place is marked the same way. A booked line refuses
all three.

**`finance.bankAnswers` and `finance.bankAnswer`** (`booking/answers-read.ts`, `booking/answers-command.ts`,
`commands/booking.ts`, owner-only, no assistant tool) read and apply quick answers on a bank line. `finance.bankAnswers`
(gated on `FINANCE_ANSWERS_MINOR` 40, with `money_to_you` and `money_from_you` from `FINANCE_EENMANSZAAK_MINOR` 43)
evaluates every answer allowed for the business's `formKind` (`BANK_ANSWER_SPECS`: `own_transfer`, `vat`, `vpb`,
`payroll`, `money_to_you`, `money_from_you`, `current_account`, `for_accountant` / `decide_later`), ordered by live
signals (verified tax-office IBANs — putting `money_to_you` / `money_from_you` first on an eenmanszaak unless the
last ended period's VAT 5g, taken from `finance_reference_vat` when present else Whombat's own complete 5g when not
on the cash scheme, or a payroll liability room matches — VAT 5g match within €1, where cash-scheme businesses match
only the accountant's 5g, payroll-liability balance match, BV vs eenmanszaak vs other), returning period choices, current-account
balance preview, payroll room (offered only when a posted non-reversed, non-opening entry credited a payroll liability
in the last 13 months), and role/missing-role status; a party that reads as the business's own account outside Finance
(the sure answer's reading, below) puts `own_transfer` first. Money out to a company (core's `paymentPartyKind`: its
bookings here usually go to a cost account, it is on Whombat's list of suppliers, a card paid it as a shop, or its name
carries a legal form) puts the cost answers first, after only an exact 5g or payroll-room match; money out to what the
list says is usually private (a supermarket, streaming) puts `money_to_you` (eenmanszaak) or `current_account` (BV) first
the same way; anyone else (a person, who may be the owner), the tax office, an own account and another business on the
box keep the order above. `finance.bankAnswer` (from `FINANCE_FORMS_MINOR` 39 for
`own_transfer`, `FINANCE_ANSWERS_MINOR` 40 for BV/shared answers, and `FINANCE_EENMANSZAAK_MINOR` 43 for
`money_to_you` / `money_from_you`) builds a VAT-`none` draft on a `new` line in the books' currency, in an open month,
on or after the first day: `own_transfer` (bank ↔ `transit`, never on `other_business_account`), `vat` (bank ↔
`vat_settlement`, storing `vatPeriod`, never writing BSN/RSIN), `vpb` (bank ↔ `vpb_payable`, storing `fiscalYear`),
`payroll` (bank ↔ `payroll_payable` / `wage_tax_payable` / `pension_payable` for `net_salary` / `payroll_tax` /
`pension`, splitting up to €1 overage onto an open `rounding` account, storing `payroll`), `money_to_you` /
`money_from_you` (eenmanszaak only, out/in, bank ↔ `private_withdrawals` / `private_deposits`, rechecking the live
own-account rule on write and unedited approval (`own_account_line`), and always using fixed BSN-safe descriptions —
`Money to you` / `Money from you`, or `… · personal tax` on recognised tax-office IBANs — regardless of IBAN),
`current_account` (BV only, bank ↔ `current_account`, using fixed BSN-safe descriptions `Current account` /
`Current account · personal tax` regardless of IBAN), and `for_accountant` / `decide_later` (bank ↔
`suspense`, also answering `paid_by_other` lines while keeping the question open until the draft posts). Every answer
checks `expectedDraft` (`stale` on mismatch) and supersedes an unedited `fallback` draft in the same command.
**The sure answer** (`booking/sure-answers.ts`, core's `finance/sure-answers.ts`, from `FINANCE_SAME_WAY_MINOR` 100):
To do's bank line that waits as `new` with no draft and takes quick answers carries `sureAnswer` when its own words
make the answer sure and its business can draft it now: `vat` from the tax office's reference (a period of the
business's own that ended before the payment) or, on money in, a refund's text (“TERUGGAAF … OB.2EKWART26”, one
quarter), each with `refund`; `payroll` with `payroll_tax` from its reference (its month counts once it has started by
the payment day, as a small business pays the month's payroll tax with its salaries) or `net_salary` from a salary word
that isn't a word of the party's own name (“Van Loon”) and one month in the text (money out, not a provider's payment),
only where a payroll run in Whombat in the 13 months before and while that part can be tapped; `vpb` for a BV with a calendar year; and, for a BV, dividend tax from its return number (RSIN, `DIB`, the year
and month; on either dividend tax account or in the tax office's name) as `for_accountant` or `decide_later` with the
tax and month, drafted as “Dividend tax · 2026-05”. Payroll tax the payroll answer can't take (no run in Whombat covers
it) is, from `FINANCE_PAYROLL_TAX_SURE_MINOR` 115, the same suspense answer with `tax: 'payroll_tax'` and its period,
drafted as “Payroll tax · 2026-06” (core's `suspenseTaxDescription`, never the reference); below that minor such a line
gets no sure answer. A salary where no payroll runs in Whombat (no run in the 13 months before, `hasRecentPayroll`:
the accountant runs the payroll) is, from `FINANCE_SALARY_TRANSFER_SURE_MINOR` 118, the same suspense answer with
`tax: 'net_salary'` and its month, drafted as “Net salary · 2026-06”. Money between the business and an account of its
own outside Finance (an investment or savings account the books don't hold) is, from 118 too, `own_transfer` while an
open `transit` account is set (core's `readOwnAccountOutside`): the party's name is the business's own (its name or
legal name, `normalizeName`) with a legal form, the same as its legal name's, or, without an account number, a bank's
savings or investment product (“Zakelijke Oranje Spaarrekening”, `isSavingsProductName`); never for an eenmanszaak
(its owner's private savings read the same), nor on another business's account on the box, the tax office's or a
provider's, and an account of the business's own in Finance stays the own-account rule's. Below 118 such lines get no
sure answer. Income tax and Zvw are only pre-picked. A sure answer other than `decide_later` and a salary a payroll run
pays Whombat books by itself (“What Whombat books by itself on a sure answer”, below); the rest, and one Whombat
left, wait for the owner's press, which sends `finance.bankAnswer` with the body the reading fills in. **The same way
for the rest:**
`finance.bankAnswer`'s own command (`booking/same-way.ts`, `withSameWayOffer`) adds `sameWay` to its reply when other
lines of the same business may take the same answer: the same party (the counterparty IBAN, normalised; only without
one on either side the normalised name; never a payment a provider collected), the same direction and currency,
waiting as `new` with no draft and taking quick answers, with no unbooked document and no open invoice that fits it
(exact amount with a reference, IBAN or name) and no open receipt or invoice that may be paid by it (`claimedLines`, a
*Business card* receipt waiting for its card payment), a salary only with salaries; a tax office line only for the same tax,
each with the period its own reference or text gives (one that doesn't read is left out). The offer names the answer
without its period, the lines oldest first up to 200 and how many wait; none for a pension payment or a cost answer
without its account. **`finance.bankAnswerSame`** (owner only, no assistant form) is the yes: under the write lock it
refuses with `same_way_changed` when the answered line's live draft no longer carries that answer, then answers each
listed line that still fits (the same reading, under the lock) as answering it alone does (its checks run before it writes), oldest first, and returns
`done`, each refusal by line (`code`, `reason`, the line stays as it was), `left` and a `next` offer for the rest
without the refused ones.
**Payment groups and rules** (`booking/payment-groups.ts`, `booking/payment-facts.ts`, `booking/payment-rules.ts`,
core's `finance/payment-rules.ts`, from `FINANCE_PAYMENT_RULES_MINOR` 107; table `finance_bank_rules`, migration `0119`).
The party of a payment is its counterparty IBAN, else its normalised name, and a card payment without either its shop
(`readCardPayment`); a payment a provider collected has none. To do's first page of choices (without a reason, period,
kind or staging filter) carries `paymentGroups`: two or more waiting payments (`new`, no draft, taking quick answers) of
one party in one business, direction and currency, none the tax office's, none that a document or open invoice fits or
an open receipt or invoice may be paid by (`claimedLines`, every payment it may be), none to a supplier that sends
invoices, each group with its payments (oldest first), total, first and last day and its
newest payment's hint. A group holds
the party's newest 200 (`FINANCE_SAME_WAY_MAX`, what its one answer sends), and its count, total and days are theirs;
older ones stay rows of their own. A group's payments leave To do's rows and the group counts as one choice. A payment to a supplier that sends invoices (a purchase
invoice of theirs is in the business, booked or not) waits quietly for its invoice for `INVOICE_WAIT_DAYS` (14) after
its booking day: it is never in a group, To do counts it in `invoiceWaits`, and from that day it asks in a row of its
own, *Add the invoice* first. Each bank row of To do
carries `paymentHint`, and the Bank tab's page the same as `hints`: the party's last answer in that business and
direction (its account's name and day), an active rule's answer with why it waits (`document`, `amount`,
`closed_period`, `before_start`, `answer`, `earlier`), and the invoice it probably pays with the day it asks.
**`finance.bankAnswerGroup`** (owner only, no assistant form) answers the payment in its path as answering it alone
does (refused whole as `stale`, reason `document_fits`, when something may be paired with it now: a document or open
invoice that fits, or a receipt or invoice that may be paid by it, such as a *Business card* receipt waiting for its card
payment under another name, the check the rules use, `pairedFirst`), then each other
listed payment, re-read under the write lock, oldest first, and returns `done`, each refusal by
payment (`group_changed`, `document_fits`, `cannot_answer`, `answer_unread`, `not_found`; the payment stays as it was)
and, with `remember`, the rule it kept. **The owner's rules:** “Also for new payments from {party}” keeps the answer
(`finance.bankRuleAdd` after answering one payment, or `remember` on a group's answer), never *Decide later*: one active
rule per party, business, direction and currency (a newer one stops the older, and keeps the older's largest payment
only when it is the same answer, category included), at most 500 active, each with the largest payment it answered. Matching (`finance_match_bank_lines`, after a statement import and the bank link, 100 at
a time) books the payments it left `new` that surely pay a booked invoice (`bookSurePairs`, “What Whombat pairs by
itself” under To do), then hands the rest to the rules in its own transaction (`bookByRules`), before it marks them
looked at, so a stop in between never leaves one without its rule. A payment stored after its rule was made, that no
document or open invoice fits, that no open receipt or invoice may be paid by (weighed as To do points to a payment,
whether the item asks yet or not: `claimedLines` in `receipts/asks.ts`) and that no receipt holds, that isn't to a
supplier that sends invoices within the two weeks To do waits for one (`invoiceSenderFor`, `waitsForInvoice`), on an
open day from the books' first day, at most `RULE_AMOUNT_FACTOR` (2) times the largest payment the owner answered for
the rule, whose own words give the answer (a tax's period) and that the owner never answered before, is answered
as the owner's answer alone would be (`madeBy: rule`, `origin.rule`) and approved with *Book all*'s checks, each step
in a savepoint (`ctx.attempt`). A refusal leaves it, or its draft, to the owner, and matching and the others go on. The rule counts its uses and its last use;
its largest payment stays the one the owner answered, whatever it books. `finance.bankRules` lists the rules and `finance.bankRuleStop` stops one; nothing it booked changes.
`finance.bankRuleBooked` lists what the rules booked, from minor 112 the payments Whombat paired by itself (each
with `paired` and its invoice's number instead of a rule and answer), and from minor 116 the payments it booked on
their sure answer (each with `sure` and `answer`, no rule; a salary's or an own transfer's `sure` from minor 118, its
`answer` before), newest first, 200 a page (`cursor`, `nextCursor`,
by booking moment and proposal id), since `since` when given and else every booking however long ago, each with whether
it can still be undone, and To do's first page carries `ruleBooked` (how
many in the last 30 days still stand, counted in the database whatever their number, from which day, and from minor
112 how many of them are pairs, `paired`, from minor 116 how many are tax payments, `sure`). **`finance.bankRuleUndo`**
(owner only, idempotent) reverses the booking's entry on its own day while that month is open, and the payment is back
in To do, where its rule leaves it to the owner (`earlier`) and where Whombat never books a pair's or a tax payment by
itself again. **`finance.missingInvoices`** (`reports/missing-invoices.ts`)
lists, for a business and span, the payments to suppliers that send invoices that have none: past their two weeks,
answered *There is no invoice* (a cost answer), or set aside on suspense with *To sort out with my accountant* (or *Decide later*
where the owner keeps the books), both `for_accountant`. The accountant's period package writes it as `accountant/missing-invoices.csv` (`readPackageMissingInvoices`).
**Money in** (`booking/answers-money-in.ts`, from minor 107): money in that isn't from an own account, another business
on the box or the tax office, and that nobody paid for another, gets two answers first in the menu, offered only while
the release the box would go back to recorded migration `0119` (`financeGate.moneyInReady`); before that the command refuses
with a note that they come with the next update. *A customer paid (the invoice isn't in Whombat)* (`customer_paid`)
asks the VAT on it: at 21 %, 9 % or 0 % it is split (`customerPaidSplit`) into turnover, on the account this customer's
sales usually go to or else the turnover account of that rate, and the VAT due on the VAT payable account, so the
return counts both; *I don't know* parks it on suspense for the accountant, as *To sort out with my accountant* does. *A refund from
a supplier* (`supplier_refund`) books the payment back on the cost category the owner picks (this party's usual first),
without VAT, its origin saying it was a refund: once posted, *For your accountant* lists it as a `cost_answer` with
`answer: 'supplier_refund'` (only for an app from minor 107), so the accountant checks the VAT on its credit note. An
app below 107 reads a payment parked with *I don't know* on that list without its answer (`answer: null`), as it reads
the draft without its origin. Neither is ever a sure answer or a group's one-press answer.
**The cost answers** *Receipt lost* and *No receipt for this kind* (`receipt_lost`, `no_receipt_kind`,
`booking/answers-cost.ts`, from `FINANCE_COST_ANSWERS_MINOR` 68) are offered on money out, never to the tax office, an
own account or another business on the box, right before *To sort out with my accountant* / *Decide later* (first of all
for a company, as above), and only while the release gate allows them
(`financeGate.costAnswersReady`: the release the box would go back to recorded `FINANCE_COST_CHECK_SCHEMA`, the double
check's migration). Each lists every cost account open on the line's day (an expense account without a role or with
`bank_costs`; never a balance account) and starts at the account the line's party usually books on (the one
counterparty holding its IBAN, else, when nobody holds it or the line has none, the one with its name), else at the
account of the category Whombat's list of suppliers gives the party (core's `likelyCostOf`: the bank's name, the shop
before “via” when a payment provider collected it, never the provider's own, or a card payment's shop; found in the
chart as a supplier card finds it, `choiceAccountIn`), always among them, else at none. The answer's menu names that
account on the choice before it opens. A body without `accountCode` books only on the usual account, never on the
guess: the owner's press names it. The phone offers the first cost answer the box starts at an account as one button
named by that account, as it names a party's last cost answer; without one the account is chosen on the web. The
draft is
bank ↔ that account with VAT `none` (no receipt, no VAT to deduct), `origin` carrying the answer. While unedited it
follows the chart as every answer does (`isChartBoundAnswerDraft`): look, approval and a chart or form change check that
the account is still a cost account open on its day, else it is out of date (`draft_outdated`) and a change in
Settings puts it aside. The double check on costs holds it like any cost booking; C1's document notes leave out only
the document the check's own hold names and those the owner answered *Different purchase* for while the facts answered
stand, also while another line's payment draft takes all that is open on one (`purchasePairs` and `differentPurchases`
in the look snapshot; only live holds leave out a paid document), so a document the check doesn't reach keeps its
note (a late payment that names its invoice). Once posted it is listed on *For your accountant* (`cost_answer`, whole,
marked when changed), and as `answer_fits_document` when a document of its party is booked later outside the check's
pairing (no answer name below minor 67).
From `FINANCE_VAT_FILED_MINOR` (72) a line to the tax office's IBAN has its payment reference read by the tax office's
own layout (core's `taxReferencePick`: the check digit, the tax, its year and period; `booking/answers-reference.ts`):
VAT puts *VAT* first with its period when that is one of the business's own, payroll tax *Payroll* with its part and
period, corporate tax *Corporate tax* with its year, and the owner's income tax or Zvw paid by a BV *Current account*.
It only orders and pre-picks, never decides: the tax office also hands out references no formula reads. The answers
carry what it read (`reference`: tax, period, year), never the BSN or RSIN in it. The 5g match is made only for the
last period that ended, against the 5g as filed first.
Own-transfer lines are detected in `bank/own-transfers.ts` and flagged in `bank/notes.ts` (`own_account_transfer`,
`transfer_already_booked`, `other_business_account`, `missing_transit_role`, gated on minor 39). **Already booked
through its other leg** works both ways: a line (or pending `transit` draft) whose bank account already carries a
matching posted line from an entry booked from the other own bank account within 5 days flags `transfer_already_booked`
(putting *Not to book* first), and a direct bank-to-bank draft whose other leg already posted a matching line through
`transit` flags `transfer_other_leg_booked`.

**Suspense clearing** (`booking/suspense-clearing.ts`) pairs posted `for_accountant` / `decide_later` suspense payments
against later memorials on the suspense account line by line by exact opposite amount in date/entry order across all
dates up to the requested cutoff, surfacing unpaired clearing memorials and flagging `suspenseZeroHint` when suspense's
balance is zero despite unpaired individual entries. A filed VAT return's settlement takes no part in pairing: what
it puts on suspense is the return's own difference, listed for the accountant on its own.

**The journal** (`booking/entries.ts`). Entries list newest number first, filtered by date and by account. Each names
the number of the entry it reverses and of its reversal (`reversesNumber`, `reversedByNumber`), which may fall outside
the list. One entry comes with its trail:

- the proposal as approved;
- its dossier;
- the documents: the lines' own, the dossier's, and the statement each bank line came in;
- its bank lines;
- who approved it, when, at which version and through which card.

**A booked line's VAT code** (`finance.entriesSetVat`, `ledger/correct.ts`, the pure part in `ledger/set-vat.ts`). The
owner picks a line of a posted entry and a code (`review` can't be chosen). A posted entry never changes, so one command
reverses the entry on its own day, with the reason “VAT code changed” in the box's language, and posts a corrected copy
beside it: the same day, kind, description, links and lines, with the new code on the line and on the VAT lines beside
it (a line on a VAT account, or one still to review, with the same base and rate). A code without VAT (`none`, exempt,
0%) drops the VAT lines beside the line and moves their amount onto it, so the invoice's total stays what it was and
what was VAT becomes cost or turnover. A code at another rate than the VAT booked beside the line is refused as
`proposal_problems` (`vat_review`): the owner books that one again by hand. A fold that leaves nothing on the line, or
has no line to fold into, is refused as `unbalanced`; a change that changes nothing is a conflict, and so are a reversal
and an entry already reversed. The entry's month must be open (`closed_period`). The copy is a proposal of the owner's (`person`, `edited: false`, `linesBy: 'person'`), keeping the original's `origin`
only when the original was posted unedited at version 1 (`finance_postings.proposal_version`); a cost without a receipt
(*Receipt lost*, *No receipt for this kind*) keeps its origin however it was changed and its copy is `edited`, so *For
your accountant* lists it as changed. The copy is posted at once under the
key `<key>.copy` (a key the apps can't send) and keeping the entry's import; the
reversal posts under the key itself, so the same key again answers the first correction and writes nothing. The
dossier and the bank line stay booked, the bank line now by the copy, so the trail and the document's payment lead to
it. The event is `finance.proposal_posted` with `corrects`. It has no assistant form: an agent is refused as for
`entriesReverse`.

**`finance.bankPayItems` and `finance.bankPayItem`** (*Pays an invoice*, session minor 37 `FINANCE_PAYS_ITEM_MINOR`,
`booking/pays-item.ts`). An eligible bank line (`canPaysItem`, computed in one batched pass per page on `finance.todo`,
`finance.bankLines` and `finance.bankAct` and omitted below minor 37) is a `new` line in the books' currency, in an open
month, on or after the business's first day, without a draft or an open question, never naming another of the business's
own bank accounts; or one whose only live draft is Finance's own unedited `fallback` placeholder (or a pre-origin
version-1 owner-made 2-line bank-plus-placeholder-suspense draft), or an unedited quick answer. `finance.bankPayItems`
reads the business's open items that the line moves toward zero (credit notes waiting for a refund and receipts
included) in one `inSnapshot`, subtracts what pending drafts already take (`reservations.ts`, excluding the line's own
draft), ranks by the matcher's own score, then equal amounts, then pickable before greyed, then due date, and returns at
most 20 with search (`q` over supplier/customer, invoice number, payment reference or amount). Items pending drafts take
in full appear greyed with `takenByDraft` (`{ proposalId, entryDate }`) and can't be picked. Each pickable row carries
its pre-tap `lookReasons` and `readyNotes` from the shared pure evaluator `evaluatePaysItemChoice` (`booking/match.ts`).
`finance.bankPayItem` is owner-only with no assistant form (`owner_only` for agents): inside the burrow's write lock it
re-reads the line, any replaced draft (`replacesDraft`), the item, its dossier, remaining open amount and applied amount,
refusing as `stale` if any changed; drafts today's payment (`buildPaymentProposal`) with `origin: { kind: 'pays_item' }`,
`madeBy: 'person'` and `linesBy: 'rule'` (so moving only the date sets `edited` without making it hand work); supersedes
any replaced draft in the same transaction; and marks the line `proposed`.

**Re-matching after a booking** (`booking/rematch.ts`, session minor 67 `FINANCE_REMATCH_MINOR`). When the owner
approves a document's draft, the items it booked go to `itemsBooked`, and Finance's signer runs
`finance_rematch_items` for at most 50 of them. Before the write lock, `rematchCandidates` finds the lines that could
pay or contest one (at most 200): the item's invoice number or payment reference in a line's description or end-to-end
id, both normalised as the matcher does (NFKD, upper case with `ß` as `SS`, letters and digits only) and as long as the matcher needs
(7+ characters alone, 5–6 only with the IBAN or exactly what is open, 4 only with the IBAN); its end-to-end id; or its
IBAN with exactly what is open. The search reads each waiting line of the business once: a materialised step
normalises its words, end-to-end id and IBAN once, and one pass compares them with every reference (about 0.1 s for
20,000 waiting lines and 30 references). Under the lock the command runs the same search again, so a line restored or
added in between still contests, and locks only the lines both searches found (`for update`). A line is drafted only
when all of these hold: it is
`new`, or its only draft is Finance's unedited *To sort out with my accountant* or *Decide later* answer; it is in the books'
currency, not a batch (`transactionCount`), in an open month on or after the first day, not to an own account and
without an open question; it is dated on or after the item's document; it takes no more than is open after pending
drafts; the matcher's standout for it is that item, strong, by the invoice number or payment reference (A1's rules for
short references); no other line that could take the item (in the books' currency, an open month on or after the
first day, not to an own account, still waiting: no draft, or only a parked answer or Finance's placeholder, and held
by no receipt but the item's own document) has it as its standout, so a line drafted for something else, also earlier
in the same run, or one a receipt holds for another document never contests; and no earlier
draft of that line named the
item (one the owner rejected, or a posting that was reversed); and no receipt holds the line (`receipts/holds.ts`) but
the item's own document. The draft is `buildPaymentProposal`'s, made by `rule`
with `origin: { kind: 'match' }`, superseding the parked answer as *Pays an invoice* does; the line becomes `proposed`
and keeps its waiting day. It never asks anything: an item that two lines name, or a line the IBAN and amount alone
point to, waits for the owner, and *Pays an invoice* lists that item first. Approval checks the item as for any
payment.

**The double check on costs** (`booking/pairs.ts`, `booking/pairs-command.ts`, from minor 67). A cost booking is a
draft, or a posted entry not reversed, that carries the bank line, whatever kind it was saved as (a bank draft or a
memorial), with exactly one bank line and every other line a cost (an expense, or an asset without a role that is not
a bank ledger) or VAT, and nothing on an item or on a placeholder. It pairs with a purchase invoice, receipt or
purchase credit note that is not a duplicate, not marked not an invoice and not set aside, when the amounts are exactly
the same (the document's total, else its amount due, `documentGross`), in the direction the document's kind and sign say (an invoice for less than
nothing pairs with money coming in) and in the same currency, and the line's day is from 14 days before the document's
day to 60 days after it (C1's window). A booking that carries the document itself (`dossierId`) is that document's
booking, never a pair with it, and a booked document that has its payment holds no new cost (`paidDocuments`): its own
booking carries its bank line, its own item is settled in its own business (items keyed by business, side, party and
number), or the open item it is the document of has nothing left the payment's way after pending payment drafts. Its
own item is one its booking opens (a payable credited, a receivable debited), or one its booking is on that no other
document's booking opens (a standalone credit note's, settled once its refund posts). A booked document with no item
of its own the books know (a receipt an earlier runtime booked without one, a credit note booked on the invoice it
corrects, also once that invoice is paid) stays in the check; only the items these documents' bookings are on are
read. The pair
holds when line and document are of the same party (core's `pairParties`): the line's IBAN among the party's; else,
unless another counterparty is known to hold the line's IBAN, the line naming the document's number (5+ characters) or
payment reference (6+) in full, whatever name it carries, as a payment provider (Mollie, Adyen, PayPal, Stripe)
collects under its own; else names that match as matching compares them. Two known IBANs that differ, or two names that
don't match, are different parties; with nothing either way the amount alone never holds. `purchasePairHolds` gives each held draft its `same_purchase` reason:
the cost draft, and the document's draft while the payment's cost booking stands. One reading serves `look` and
approval (`checkPurchasePair` refuses with `same_purchase`), and a session below minor 67 never sees the reason.
`finance.purchasePair` (owner only, no assistant form) answers against the versions the row showed (`stale`
otherwise) and records the answer in `finance_purchase_pairs`, a second answer replacing the first, with a key of the
facts it answered (`pairFactsKey`: the document's kind, amount, currency, number, payment reference, counterparty and
printed supplier name and IBAN; the cost booking's accounts, amounts and currency). *Different purchase* frees the pair
for that cost booking (its proposal id) while both sides still give that key: a corrected document or a cost draft
moved to another account is checked again, while approving the same facts or new words keep the answer; a new cost
booking of the same line and document is checked again. *Same purchase* frees nothing: offered only for one simple booking (one cost line, at most one VAT line,
no foreign currency) that books no document itself, in an open month, it supersedes a pending cost draft (the line
waits again from now) or reverses a posted one on its own date, and when the document is booked, what is open takes
the whole payment the right way (`takesNoMoreThanOpen`) and no other receipt holds the line, drafts the line's payment
of it as *Pays an invoice* does;
with nothing open it drafts nothing and the reply says so (`paymentWaits`). With the document not booked yet the reply
says the payment is drafted once it is (`paymentWhenBooked`): booking it hands its items to `itemsBooked`, whose
listener (`booking/items-booked.ts`) first has Finance's signer run `finance_pair_payments`, drafting each such line's
payment under the lock while the document and the cost booking still give the key the answer was given on
(`answeredDocument`: a document corrected to another supplier, amount or reference drafts nothing; booking either
side unchanged keeps it) and the document's own posting put its item on the books as that document says
(`ownPostingFits`: its lines on the item on its party, for its amount, the way its payment is owed; a booking edited by
hand to another amount or party drafts nothing, a payment booked on the item elsewhere changes nothing), with A2's
guards (the line `new` without a draft, or with only Finance's unedited *For my
accountant* or *Decide later* answer, which the payment supersedes; no other receipt holding the line; what is open
takes it; no earlier draft of the line naming the item), then books the payments that surely pay what it booked
(`finance_pair_sure`, “What Whombat pairs by itself” under To do), then re-matches. Otherwise the refusal names why (foreign currency, a second VAT line, more than
one cost, a closed month). A pair whose amounts match but whose parties don't holds nothing; it goes on *For your
accountant*. An app below minor 67 gets a held draft's approval refused as `needs_look`, from minor 40 with C1's reason
for a held cost (`document_unbooked`, or `invoice_booked_use_pays` once the document is booked and open;
`olderPairRefusal`).

**Live `look` evaluation** (`booking/look.ts`). One pure function (`evaluateDraftLook`) evaluates every draft's live
`look` reasons, non-blocking `readyNotes` and whether approval would refuse it (`refuses`, agreeing with
`checkDraftFits` and unaffected by reservation notes), and `proposalItemInfo` computes the read-only item labels for
*Edit draft*, from a single batched snapshot (`loadLookSnapshot`, run in `inSnapshot`) or an indexed single-draft
snapshot (`loadSingleDraftLookSnapshot` / `checkDraftLookForApproval`, used under approval's write lock with a 2 s
budget). Approval (`checkDraftFits`) also re-checks non-accepted live twins under the write lock and refuses with
`draft_outdated` (`reason: 'twin_booked'`) when a twin is already booked. Structured `DraftLookReason`s report approval
refusals first (`item_not_in_books`, `item_not_open`, `bank_line_mismatch`, `draft_outdated`, `dossier_not_ready`,
`business_stopped` from minor 92 and `draft_outdated`, once, below it, a 409's stale draft included (`minor-details.ts`),
`own_account_line`), followed by non-refusal notes (`pending_twin` when a live twin
is still pending, sent from `FINANCE_NUMBERLESS_MINOR` 38 through `filterDraftLookReasons`; `another_draft_first` from `reservations.ts`,
`two_documents` from `openItems`'s opening-direction dossier count `>= 2`, `batch_line` from `financeDraftOnBatchLine`,
`fee_names_party` from `bankFeeOtherParty`, `other_counterparty_iban` from `matchDraftOtherCounterpartyIban`; on
`pays_item` drafts via `evaluatePaysItemChoice`: `other_counterparty_name` when the line names another known
counterparty without a hitting reference longer than 6 characters, `same_amount_other_item` when an unseen account
matches another open item's exact remaining amount without a reference, `part_payment_unlinked` when a part payment has
neither a known IBAN nor a hitting reference, and `overpayment_suspense` when the excess sits on suspense as a
placeholder; and from `FINANCE_FORMS_MINOR` 39: `vat_unconfirmed` when `vatFiling` is `null` on a VAT-bearing draft,
`vat_no_returns` on `kor`/`exempt` drafts with VAT codes or VAT-account lines other than
`none`/`nl_exempt`/`nl_zero`-purchase, `vat_before_returns` when dated before the day `kor`/`exempt` ended, `vat_unity`
on a `vat` answer for a fiscal-unity business, `vat_cash_scheme` on a `vat` answer when `vatCashScheme` is on,
`transfer_already_booked` on a `transit` draft whose other leg already booked direct, and `transfer_other_leg_booked`
on a direct bank-to-bank draft whose other leg booked through `transit`; from `FINANCE_ANSWERS_MINOR` 40 via
`booking/look-answers.ts`: `document_unbooked` and `invoice_booked_use_pays` (the document rule both ways within −14/+60
days, skipping own-account lines and receipts), VAT 5g checks (`vat_not_eur`, `vat_no_returns_answer`,
`vat_period_before_start`, `vat_incomplete`, `vat_already_paid`, `vat_amount_differs`), `current_account_limit` (>90% of
the excessive-borrowing limit), and payroll bound/period checks (`payroll_exceeds_balance`,
`payroll_another_draft_first`, `payroll_period_paid`, `payroll_period_exceeds`), all reading the dated VAT scheme on the
period or booking date; and from `FINANCE_VAT_SCHEME_MINOR` 43 via `vat-schemes.ts`: `vat_sale_in_no_returns` on sales
carrying VAT in a `kor`/`exempt` period, `vat_eu_goods_threshold` on `eu_goods` purchases in a `kor`/`exempt` period
(explaining the €10,000/year acquisition threshold and new-transport / excise exceptions), and `vat_credit_note_scheme`
on a `kor`/`exempt` purchase credit note crediting a VAT-split or unknown invoice (all three mapped to `vat_no_returns`
for minors 39–60), `vat_gross_in_returns` on a purchase draft that puts the document's VAT in the cost on a `standard`
day while its VAT was set under KOR or exempt (`vat_set_under` on the proposal: the scheme and day when the draft was
made, set again only when an edit changes a line's VAT code, rate or base or the owner keeps its VAT as it is
(`keepVat` on `finance.proposalsUpdate`, “Keep the VAT in the cost” on the document's page), so a moved date or new
words keep it held; migration `0089` records KOR or exempt on the pending purchase drafts of a business that filed so,
and a document draft without a record counts as set under KOR when the business has a KOR or exempt period), and
`vat_credit_note_booking` on any day's purchase credit note whose VAT differs from how its credited invoice is booked
now (`booked_with_vat`, `booked_without_vat`, or `vat_due` when the two differ on reverse-charge VAT due, also when
both deduct input VAT: `creditedInvoiceVats` carries whether the invoice booked VAT due beside its booking mode). These
two are refusals (`refuses`), so no screen offers to book such a draft and every approval refuses it; below 61 both
read as `draft_outdated`, and `needs_look` details drop reasons the caller's minor doesn't know; with `vatFiling`
cleared, a gross draft of a purchase whose document shows
VAT gets `vat_unconfirmed`; `vat_sale_in_no_returns` needs VAT actually charged, `vat_unity` holds only outside
`kor`/`exempt` periods, and `vat_incomplete` holds a period that combines figures of different returns while its 5g
is unknown). `readyNotes` carries `unseen_account` (`{ code: 'unseen_account', side, direction }`) from minor 37,
`current_account_balance`, `current_account_interest` (above €17,500) and `incoming_not_counted_vat` from minor 40,
`ecb_rate` from minor 45 ([ECB rates](#ecb-rates)), and `incidental_vat_return` from minor 61 on reverse-charged service and domestic reverse-charge purchases in a
`kor`/`exempt` period so those drafts stay `ready` for *Book all* while carrying their note on the row. Sessions below
minor 37 omit `readyNotes` and the four minor-37 `lookReasons` codes on the wire while keeping placement accurate
(`filterLookReasonsForMinor` and `filterReadyNotesForMinor` adapt each release's codes below its minor). Approval also checks that an unedited quick-answer draft's role still points to the same single open account
and re-checks the payroll bound under the write lock (`draft_outdated`; assistant edits preserve the bound while owner
line-split edits lift it). To do,
`finance.bankLines`,
`finance.proposalsList`, `finance.proposalsGet`, *Book all*'s approval check and the assistant's `askPost` card all
share this one module.

## ECB rates

An invoice or credit note in another currency than its euro books is booked at the ECB's euro reference rate. One rule
says which documents take it automatically, for the drafter and the document page alike (`fx/rates.ts`
`takesEcbRate`): euro books, a purchase or sales invoice or credit note, and a currency whose decimals the box knows
(core's `currencyExponent`). A receipt, a bank line and a currency without known decimals never auto-draft at the ECB
rate and keep the owner's rate, as [Booking](#booking) says; a foreign receipt still receives a one-tap rate suggestion
(`receiptSuggestedRate`, core's `suggestReceiptRate`: its linked money-out euro bank line's implied rate first, else the
stored ECB rate of its day or the last published day before it) that stores as the owner's own rate when tapped.

**What the box keeps.** `finance_fx_rates` holds each quote as the ECB writes it (units of the currency for one euro,
`1.0827`), per box, currency and day. `finance_fx_currencies` holds what the box knows of each currency: `known` with
the last day it is complete through (`covered_through`, which never goes back and only plans the next request), or
`missing` when the ECB answered it doesn't quote it, and when it last asked. Finance's signer writes both (`finance_store_fx_rates`, one of
`FINANCE_COMMANDS`, at most 2,000 quotes a command, so a currency's whole history goes in a few short transactions; a
day stored again takes the newer quote). The command carries when its request went out (`askedAt`): for a currency
asked again since, a late answer only fills days the box doesn't have and leaves its state alone.

**When the box asks** (`fx/refresh.ts`). Only a box with Finance on, and only for the currencies of documents that
need ECB rates — invoices, credit notes and waiting foreign receipts dated on or after their business's `startDate`
(`wantsEcbRates`, `fxCurrenciesInUse`, statuses `new`, `needs_review`, `ready`, `proposed`): with none, nothing is asked. A currency it hasn't asked for yet gets its whole history, from the
ECB's first day (4 January 1999) to the day out, in pages of at most 3,000 currency-days, about eight years of one
currency, because the ECB takes longer the more years one request spans. Then each known currency
while a day is due: a day is out from 17:00 in Frankfurt (the ECB publishes around 16:00 CET on its working days), and
the day due is the last working day out (`dueDay`), so a weekend or a TARGET holiday (New Year's Day, Good Friday,
Easter Monday, 1 May, 25 and 26 December; core's `ecbPublishes`) never makes the box ask. A currency is complete
through a day only once an answer holds the quote of every working day up to it (`coveredThrough`), its history too: a
first answer is read from its last quote before the week before its newest one, so every working day of that week is
looked at, and a quote of a day not out yet (today's before 17:00) counts for nothing. A working day an answer skipped,
at its end or between two quotes, stays open and is asked again every round. The automatic retry ends once the ECB has
gone on for more than a week after it: the round takes it as a day the ECB published nothing on for that currency and
stops asking, and an invoice of that day still takes no earlier rate and keeps the question for a rate. The request
starts a week before the last day the currency is complete through, so a late or corrected quote is caught: currencies
whose requests reach back a month at most (`FX_JOINED_DAYS`, 31 days: complete through up to 24 days back) are asked
together, one further behind alone, and one more than a week behind (a currency the ECB stopped quoting) only once a
publication day. A currency the ECB doesn't quote is asked again after a week.

**One round at a time.** The round runs every hour for every box (housekeeping's “finance exchange rates”), and soon
after booking found a ready invoice, credit note or unlinked foreign receipt that needed an ECB rate (the
`ratesWanted` hand-off, naming the currencies, each at most once in ten minutes a box). Both take turns per box (`fxRound`), so two rounds never ask the
same thing at once. Before each request the round checks again that Finance is on and that a document still wants the
currency; switched off, it stops and stores nothing more. When it stored anything it publishes a `dossiers` change (so
open screens show fresh receipt rate suggestions) and drafts the ready invoices and credit notes that
waited (`draftStrandedDossiers`, which skips documents dated before `startDate`).

**The ECB's data service** (`fx/ecb.ts`, through the open-data fetch, so tests answer from recorded files). One request
names its currencies joined by `+`: `https://data-api.ecb.europa.eu/service/data/EXR/D.USD+JPY.EUR.SP00.A`, with
`detail=dataonly`, `format=csvdata`, `startPeriod` and `endPeriod`. The answer is CSV with `CURRENCY`, `TIME_PERIOD`
and `OBS_VALUE` among its columns, one row a working day. `404` means it has no such series (the currency is
`missing`); `200` with an empty body means no quotes in that period; anything else that isn't `200`, and a `200` that
can't be read (no such columns, a row with a bad currency, day or value, or no row of the currencies asked), is a
failure: it stores nothing, is logged with the reason, and the next round asks again. The ECB is slow to answer:
asked from a Whombat on 4 December 2026, two weeks took 6 seconds before the first byte, six years 13 and the whole
history 40. So its requests wait up to a minute without a byte and 90 seconds in all, not the open-data fetch's 10 and
15 (`ECB_TIMEOUT_MS`, `ECB_DEADLINE_MS`). The ECB's own pages and these
answers were read on 3 December 2026 (`data-api.ecb.europa.eu/help/`, the euro foreign exchange reference rates page).

**Which rate a document takes** (core's `pickEcbRate`, `fx/rates.ts` `ecbRateFor`, `fx/dossier-rate.ts`). An invoice and
an unlinked credit note take the quote of their own date. On a day the ECB publishes nothing (a weekend, a TARGET
holiday) they take the last one before it, stepping back over such days only, at most a week: a Saturday invoice takes
Friday's quote as soon as it is stored, at any hour. A working day without its stored quote is never stepped over: its
rate may still come, or the ECB left the currency out that day, and the document waits, or keeps the question for a
rate. A credit note linked to its invoice takes the invoice's rate (`fx/held.ts`). Booked, that is the rate of the
line that opened the invoice's item, and only that: a booking whose item line carries no rate (its euros changed by
hand) gives none, and the credit note waits for the owner's. Not booked yet, it is its draft's rate, else the ECB's of
the invoice's date. The document page names that rate (`invoiceRate` on `dossiersGet`, from minor 45) where the
question for a rate was, in a credit note's words also when it is the invoice's ECB rate (`ecbRate` then names it too,
for *Change rate*), so the owner proposes the booking without typing one; a rate they type is theirs. A credit that
converted would take back more euros than the invoice still has open asks about its link (`credit_link`,
`booking/facts.ts` `creditItem`); *Propose a booking* at the owner's own rate measures it at that rate in the same
request, both ways, and when it asks, the page keeps that rate beside the question, for the owner to change or leave,
and *Looks right* sends it. A document that comes to nothing at the rate it takes (a few won at the ECB's) makes no
draft: its page asks the drafter (`fx/page-rates.ts`, `dossierDraft`), so a ready document whose own rate it refuses
names no rate but why (`rateRefused`: it would come to nothing, or be too large to hold), and asks the owner's.

**A credit note's draft** (`fx/credit-check.ts`, `fx/credit-redraft.ts`). A credit note in another currency whose
invoice isn't booked yet waits for it: its draft shows `invoice_not_booked` in To do, naming the invoice's document, and
approval and *Book all* refuse it (`not_ready`), so it never posts at a rate its invoice is then not booked at. Approval
and the draft's live check measure it alike, by the credit note's currency rather than by whether a line still names
it: in another currency than its books' it counts with the euros its draft takes off the item, whatever rate or amounts
the draft holds now. Those must take something off the item: a draft whose sides were swapped or whose item line was
moved is outdated (`draft_outdated`), and so is one whose euros pass what is open (a raised rate, or amounts typed in
euros) unless the owner said yes to that (`credit_link`); a lowered rate that fits is not. The draft records where its
rate came from (`fx_from`): its invoice's, the ECB's, or a person's (*Change rate*, or *Propose a booking* at their
rate). Only a person's rate is theirs: choosing an account, a description or the VAT keeps an inherited rate inherited.
A draft whose inherited rate its invoice no longer holds (another rate, source or ECB day), or whose invoice was booked
holding no rate on its item (its euros typed by hand), is outdated in To do and at approval. When the invoice is
booked, drafted again (at the owner's rate, or at a corrected date) or its rate changes, such drafts follow it: one as
Whombat made it goes and its credit note is planned again, so booking drafts it at the invoice's rate and day now,
asks about the link when that would pass what is open, or leaves it to the owner's rate when the invoice holds none;
one someone edited is converted to the new rate and day (core's `linesAtFxRate`) with the edits kept, and stays
outdated when that can't be done exactly, or there is no rate to convert it at, until the owner gives it one. A draft
at a person's rate stays theirs; only the euros it takes off the item are checked.

**The rounding** (core's `invertEcbRate`). The draft's rate is euros per unit: 1 ÷ the ECB's quote, rounded half up to
ten decimals, trailing zeros left out (`1.0827` gives `0.9236168837`). Each line's euro amount is its amount in the
currency at that rate, rounded as drafting always does; a cent the lines then differ by goes onto the rounding account.
A purchase's reverse-charge pair is kept in the purchase's currency at its rate (core's `withReverseChargeVat` with the
books' currency), so it converts with the purchase; its VAT is reckoned on the foreign amount at that rate, also where a
pair came to nothing and is left out (core's `reverseChargeMisfits`).

**On the draft.** Its lines in the currency carry the rate (`fxSource: ecb`) and the draft keeps the ECB day
(`fx_date`, `fxDate` on the wire), which a VAT correction keeps when it keeps the lines. `look` gives it the ready note
`ecb_rate` (currency, rate, day; `booking/look-fx.ts`), read from the draft itself, and approval checks the rate the
draft's lines hold (core's `fxMisfits`): a quote the box stores later never moves a draft. A line whose rate is none
(zero) or whose amounts pass what a number holds is a line that doesn't fit, in that check and the reverse-charge one,
never a failure of the page.

**A rate the owner gives** (`finance.proposalsUpdate` with `fxRate`, `booking/fx-change.ts`). Only a document's draft
takes it, and never together with `lines`. A draft still as booking made it is drafted again at that rate, so a VAT line
that rounded to nothing comes back. Any other draft is converted line by line (core's `linesAtFxRate`: each line's own
amount at the new rate, the cents the lines then differ by on the rounding account, or beside the largest plain line
without one), with an account or VAT the owner chose kept, but only when that is exact: every line in euros alone is
rounding of at most a cent a line, the lines balance in their own currency, and no reverse-charge pair stops fitting. A
reverse-charge pair that came to nothing at the old rate and is worth a cent at the new one is made again. Otherwise it
is refused, and the owner rejects the draft and proposes the booking at their rate. The rate is then the
owner's (`manual`) and the draft names no ECB day; the ECB rate the document takes today puts it back on `ecb` with its
day. A refused rate is `bad_request` with words and a reason the apps word themselves (`details.reason`, core's
`FINANCE_FX_REFUSALS`: not a rate, no amounts in another currency, more than one, a line that would come to nothing,
amounts too large, or not exact; `booking/fx-refusal.ts`). After the owner rejected a draft at the ECB's rate, the
document page offers their own rate beside the ECB's for *Propose a booking*, which refuses a rate too large for the
amounts or so small the document comes to nothing with the same reasons.

**Older apps.** From session minor 45 (`FINANCE_ECB_RATES_MINOR`) a proposal carries `fxDate`, `readyNotes` may carry
`ecb_rate`, `dossiersGet` answers `ecbRate`, `invoiceRate` and `rateRefused`, and `proposalsUpdate` takes `fxRate`; below it none of them is sent, also
not in the proposal a stale change or approval answers with (`routes/booking.ts`), and an older app's body without
`fxRate` is read as before. From session minor 94 (`FINANCE_RATES_BEFORE_START_MINOR`), `dossiersGet` and `finance.todo`
carry `suggestedRate` on foreign receipts, dossiers and archive entries carry `beforeStart`, `finance.todo` carries
`beforeStart` groups, and `finance.dossiersSetAsideBeforeStart` is exposed; below minor 94 all of them are omitted.

## Receipts and own money

From session minor 62 (`FINANCE_RECEIPTS_MINOR`) the owner adds till receipts, types what they print, pairs them with
their payment and says how an open receipt or invoice was paid (`apps/server/src/finance/receipts/`, the pure rules in
core's `finance/receipts.ts`). Every new field on the wire is optional and left out below 62, in refusal and stale
details too (`minor-details.ts`): a stale dossier comes without `typeFirst`, and *Pays an invoice* refuses a held line
without naming the receipt that holds it (`holder`).

**Adding.** An upload with purpose `receipt` becomes a dossier of kind `receipt` in the business the upload names, else
in staging, placed by the owner (routing `person`) whatever its text says (`receipts/intake.ts`). A PDF's text is read
and kept as for any document, but only fills in the receipt form: a receipt the owner added is never drafted before it
is typed (`receipts/untyped.ts`; planning asks `check_fields`, and *Looks right* is refused with words). The dossier says
so (`typeFirst`, from minor 61, on its page and on To do's rows), so the apps hide *Looks right* there and only there. The box refuses
a `receipt` upload whose bytes are HEIC or HEIF (by the file's `ftyp` brands, an AVIF told apart,
`receipts/photo.ts`) before it is stored (`unsupported_photo`), since browsers can't show one.

**Photos lose their metadata on the device.** The phone converts every photo to JPEG, from the camera, the library or
*Choose file* (`prepareChosenFiles`, which reads a chosen file's first bytes: a picture is converted whatever its name
or type says, and only a file that isn't one goes as it is). The web tells every file by its contents on each Finance
picker (`@whombat/client/finance/photo`, `financeFileSource`): a JPEG keeps only JFIF (not a JFXX thumbnail, which can
carry its own Exif), its colour profile and Adobe's colour transform, a PNG and a WebP keep only a list of image chunks, and any other picture is drawn again as JPEG by the
browser; one it can't draw is refused before it goes up, in *Add receipt* when it is picked. Where and with what a photo was taken never reaches the
archive.

**Typing** (`finance.receiptType`, owner only, no assistant form, `receipts/type.ts`). The owner types the shop, the
date, the currency the receipt is printed in (confirmed or picked; left out, the one reading found; neither is refused
`currency_needed`), the total including VAT in that currency's own decimals, the VAT (an amount per printed rate, at most two and each once; only the printed rate; or
*No deductible VAT*), what was bought with the questions that choice asks (food and drink in horeca or elsewhere, a
gift for a relation or staff, a hotel's food or that there is none (a hotel bill with neither is refused `food_needed`,
and one with a second VAT rate `hotel_one_rate`: the room has one), and whose stay), whether the receipt shows the
shop's address and whether the shop is abroad, and from minor 108 how it was paid (`paidWith`: `card`, `own_money` or
`cash`, left out when the owner isn't sure; kept on the facts). It works on a receipt dossier (`expectedVersion`, refused with words for
another kind) or on a document just uploaded, making its dossier when intake hasn't yet. A PDF is read before the
command (`receipts/routes.ts`, `readIntoDossier`), so what it says of its shop decides its VAT; one still unread then
is refused `still_reading`. The same file uploaded again
reuses its dossier only while that is an untyped, unbooked receipt with no payment drafted for it, else it is refused.
Every refusal of receipts names a `details.reason` the web has words for (`receipts/refusals.ts`). The fields become the owner's (evidence `person`), the counterparty is found or made by the shop's name,
the facts are kept on the dossier (`finance_dossiers.receipt`), and the dossier is planned and drafted in the same
command as any document. A receipt in another currency keeps it: it is never deducted and waits for the exchange rate
on its page, as any document in another currency. What was bought sets the cost account (`receipts/accounts.ts`),
adding the template's account when the chart lacks it, at the next free code when another account holds the code, as
a recorded chart change; *Other* keeps the shop's learned account, and books `none` when nothing is deductible. Core's
`receiptDecision` decides the VAT: deductible only when the business files returns on the receipt's own day (its dated
VAT scheme on that day, `receiptVatFiling`: a KOR or exempt day drafts it at its full amount, as any purchase of that
day, and its draft records `vat_set_under`), the shop is Dutch, the total is at
most €100, the receipt shows the shop's address and the choice allows it (a shop the receipt's own reading places abroad,
by its VAT number's country or its address, `receiptShopCountry`, counts as abroad whatever the answer) (never food and drink in horeca or a hotel's
food; food and drink elsewhere and gifts only when the owner says so). Otherwise the VAT is booked as cost (code
`none`). The checks the accountant sees are recorded apart from that choice, and none where the VAT can never be
deducted. A receipt whose month is closed is drafted on the first open day after it (`receipts/draft.ts`). Typing is
refused on a booked dossier and while the owner's or the assistant's draft is on it (`has_draft`); Finance's own draft
is superseded. The facts count only while the dossier is a receipt: an edit of its day or shop moves them, an edit of
its VAT number or address that places the shop in another country, or of its day, decides its VAT again as typing does
(`receipts/decide.ts`), and so does a change of the business's dated VAT schemes for an untouched draft
(`booking/vat-redraft.ts`), an edit
of its amounts is refused with words that point to *Type receipt*, and changing its kind
clears them (`documents/commands.ts`). The web sends how many seconds the form was open; the root socket's `/finance/receipt-typing`
gives only counts of them, per business and month of the receipts' dates (`receipts/typing.ts`).

**The web's form** (`ReceiptModal.tsx`, its state in `receiptModel.ts`) changes through `changeReceiptForm`: a hotel
room's rate follows the bill's day (`hotelRoomRate`) until the owner picks one, a second rate is always the other one,
and a food amount and *no food or drink* exclude each other. Turning a receipt into a hotel bill clears every VAT
amount filled in while it was treated as a whole bill, read or typed (`vatWholeBill`), and a hotel bill keeps one rate
(no second rate, and no *Add a second rate*). `readReceiptForm` doesn't send a hotel bill without one of
them, nor a receipt without a currency or a rate. The currency is preselected only from the receipt itself (typed
before, or read), never from the bank line, and amounts are read in its decimals (a lone separator before three digits
is the decimals in a three-decimal currency, also with the currency code pasted around it). A shop the receipt places
abroad starts with *abroad* ticked, and the outcome says why when the owner unticks it; the outcome reads the
business's `vatSchemes` on the receipt's day as the box does (`receiptOutcomeKey`). Each VAT group reading found starts with its own rate and amount; with
only a total, the rate waits for the owner. The address box starts unticked. In the field editor a typed receipt's
amounts and currency are greyed out with a *Type receipt* button, and a receipt the box wants typed first (`typeFirst`)
offers *Type receipt* where *Looks right* and *The fields are right* would be, on its page and in To do. From minor 108
the form typing a receipt dossier asks “How was it paid?” (*Not sure* first) and sends the answer as `paidWith`.

**Paying from a bank line.** `finance.bankPayItems` with `receipts` lists only the business's open receipt items whose
open amount after pending drafts is what the line pays. `finance.receiptType` with `bankLineId` keeps the line on the
receipt's facts (`receipt.bankLineId`) under the line's write lock: from then on the line is that receipt's while it is
live (not set aside, a duplicate or unreadable), also before its payment is drafted (`receipts/holds.ts`). A second
receipt on it is refused (`line_has_receipt`, with `details.holder` naming the receipt, which the web links to), as is
the receipt typed again from another line still open (`receipt_on_other_line`); the line's list (`bankPayItems`) lists
only that receipt's item or refuses the same way, a receipt or invoice picked for the line (`bankPayItem`) is refused,
and To do points no other item to it; and the line's payment follows the receipt's draft
(`receipts/follow.ts`, `followReceiptPayment`): each new draft of the receipt (typed, edited, redrafted after a question
or a rate, `booking/dossiers.ts`) drafts the line's payment of that draft's item and amount (`origin: pays_item`, made
by the owner), replacing the earlier one, Finance's own draft on the line, or the draft the owner chose to replace
(`expectedDraft`, `stale` on a mismatch). When the receipt's draft is let go because the dossier changed
(`booking/proposals.ts`), the payment that waited for it goes too and the line waits for the next draft. The link ends
when the receipt's draft is rejected (`receiptDraftRejected`), when the line is booked, set aside or paired with
something else (a booking written by hand, *Make a booking*, an answer or the matcher: `endLineHold`, under the line's
lock, telling the apps), when the owner edits, approves or rejects that
payment, when the receipt is set aside or marked a duplicate, or when the dossier stops being a receipt; a second line can't take a receipt added to another line or whose payment is
drafted (`paymentWaitsOn`). When the receipt isn't drafted yet, the answer carries no payment and the web says it follows. The
payment's item isn't in the journal until the receipt posts, so its draft stays in `look` with `item_not_in_books`;
from minor 62 that reason names the pending document draft that opens the item (`waitsFor`,
`booking/look-receipts.ts`), and To do names those payments on the ready draft (`bookAfter`). *Book all* (`bookAll.ts`) books
each right after its draft, counts them in its number, shows only for two or more, and names a payment it couldn't
book, or that got a reason to look once its receipt posted, while it goes on with the rest.

**How an open item was paid** (`receipts/asks.ts`). A payable item opened by a receipt or purchase invoice (in the
books' currency as booked, whatever the document is printed in) that is still open after pending drafts asks once statements cover its receipt day plus three days, or
its invoice's due date (its date plus 30 days without one). Core's `statementsCover` decides that: every bank account
of the business with statements that was open on the document's day must have them without a gap from that day, each
from its own first day (its ledger account's start, else the start of a first statement that opens at zero and whose
lines add up to its closing balance from there, so a file without an opening balance doesn't make an older account
new); an account
closed since, with statements up to its last open day, covers every day after, and when every account did, coverage is
unbounded while it keeps the last statement day as the real day *Later* reckons from. A business without statements
never asks, except about what the owner said. What the owner said counts first (from minor 108): a receipt the
business's card paid (answered *Business card*, or typed with `paidWith: card`) waits for the card payment until the day
*Later* would put it off to, its row showing only once a line may be that payment (`pointOnly`) and then pointing to
it; in the days only that wait adds to the receipt's own, a line counts only when it shows it is the card payment (a
card's words, `readCardPayment`, the receipt's shop by name, or the receipt holding it), so a transfer of the same
amount weeks later is never taken for it; afterwards it asks again. A receipt typed as paid with own money or cash asks once it is booked, also without
statements and unless put off. Either way the question carries what the owner said (`said`), which the apps offer
first; an app below 108 gets it without. From minor 114 a question that asks because statements cover the days its
payment would show carries their last day (`statementsThrough`), which the document's sentence names; an older app gets
it without (`askForMinor`). To do (`financeTodo`, given today by its route) and the answers read today in the business's time zone. While a money-out line of exactly the open amount, not paired with anything, able to pay an item as the
pickers decide (`computeCanPaysItem`) and held by no other receipt, sits between the document's day and that ask day (for an invoice, from 14 days before its date for a purchase paid up
front, `INVOICE_PAID_BEFORE_DAYS`, up to the last day statements cover, so a late payment counts; a card payment by the
card's day, `bankLinePaidOn`), the row points to it (`paidBy`) instead of asking; when that payment pairs for
certain, Whombat books it by itself (“What Whombat pairs by itself” under To do). A line is one item's at most (core's
`itemPayments`): the fits rank by a name that agrees with the item's party (`pairParties` says `same`), then the
closest day, and a tie at the best rank points neither item to it; an invoice never points to a line whose party is
known to differ, while a receipt may, as a worse fit. The read weighs every waiting item of the business, also when an
answer reads one (`itemRef`), so it points where To do did. The row offers *Add receipt* for a
receipt, *Pays an invoice* with the invoice listed first for an invoice (the list's first read sends it as `itemRef`, so the
cap of 20 never leaves it out); the answers are then refused (`paid_by_line`). To do shows it as kind
`item` (key `i:<dossierId>`, group `choice`) with its `itemAsk`; nothing goes to the Inbox but the existing counts. The
answers (`finance.itemAnswer`, owner only, `receipts/items.ts`) read the question again under the write lock and refuse
(`stale`) when it no longer asks, points to a line or shows another open amount:

- *Paid with my own money* drafts a memorial paying the item from the owner's account: `current_account` for a BV,
  `private_deposits` for an eenmanszaak, chosen by name in one place (`ownMoneyAccount`). It is refused with words while
  the form isn't confirmed, is `other`, or the role has no single open account. For fuel whose posted entry deducts
  VAT, the memorial carries `origin.fuelVat`: when the owner approves it, and only then, that VAT goes out of the return
  through the VAT correction before the payment posts, in the same command (`receipts/fuel.ts`), while the draft still
  pays from the own-money account; rejecting it changes nothing, and an edit that changes what the draft moves drops the
  step (`receipts/fuel-terms.ts`). *Paid with my own money, keep VAT* keeps the VAT and lists the receipt `vat_kept_own_money`, as does VAT in a
  closed month. The row shows the VAT read from the posted entry.
- *Paid from the business's cash* drafts it against the business's one open `cash` account on the memorial's day. The
  first one gives the role to the chart's open asset `1000 Kas` without a role when the chart editor would (no bank
  account books on it, nothing with VAT is booked on it, no closed month shows a booking on it); else it adds a `Kas` (at `1000` or the next free code) with the role, raising the
  chart's version and recording the change in its history. Writing the role waits for this release's own schema
  (`financeGate.receiptsReady`, `not_built` before); the chart editor offers it from minor 62. The template's `1000 Kas` has
  no role until then.
- *Not a receipt* (receipts only, when nothing but its own booking is on the item after pending drafts) reverses the
  receipt's entry and marks the dossier not an invoice.
- *Later* puts it off in `finance_item_waits`: a receipt until statements cover the last day of the month after its
  date plus three days, an invoice until they cover 14 days after the day they cover now; always past what they cover
  now, so the question comes back with a later statement, or on that day once every account closed; then a day already
past today counts from today (the end of the month after it plus three days, or 14 days), so the row goes. A wait is removed once its item is settled.
- *Business card* (receipts only, from minor 108) puts it off as *Later* does with `paid_by = 'card'`: it waits for the
  card payment as above and points to it once it comes in.

**Many receipts at once** (from minor 108). To do's first page of everything or of the choices, without a `reason`,
`only` or `period` filter, carries `receiptGroups`: per business with two or more, the receipts whose question asks how
they were paid (not one a line may pay, not one waiting for its card payment), oldest first, at most 100
(`receiptGroupsOf`); its `count` is the receipts it lists, and those past the 100 stay rows of their own, counted
there. The card stands for their rows and their counts, and the app counts it as one choice; beside a filter no card
shows, and they are rows and counted as rows. `finance.itemAnswers` (owner only, no assistant form) answers the receipts the owner left ticked
with *Business card*, *My own money* or *Cash*, each against its item and open amount as `finance.itemAnswer` answers
one (fuel with own money takes its VAT out); one that refuses is named in `refused` and keeps its row, the rest go on.

From minor 113 (`FINANCE_INVOICE_GROUPS_MINOR`) the same first page carries `invoiceGroups` too: per supplier and
business with two or more, the booked purchase invoices whose question asks how they were paid and that no payment in
the statements may pay (no `paidBy`), oldest first, at most 100 a card and 100 cards, the biggest first
(`invoiceGroupsOf` in `receipts/asks.ts`, which reads each invoice's supplier from its dossier; one without a supplier
stays a row). The card stands for their rows and counts as the receipts' card does. `finance.itemAnswers` answers the
ticked invoices with *Paid with my own money*, the business's cash (offered only where it has a cash account), or
`later`, which puts each off as its own *Later* would; one a payment may pay by now is refused (`paid_by_line`) and
keeps its row. The assistant's To do summary counts the invoices of these cards with the receipts that wait.

A drafted answer is dated the document's day, moved to the books' start and then to the first open day after a closed
month (`memorialDay`; the accounts are looked up on that day), has `origin: item_answer` with the answer, made by the
owner and lines by Finance, and goes to *Book all*; To do names it by its answer and the account it is paid from (its
line that settles no item). Edited onto other terms, it says what it is now (`originAfterEdit`): the cash box or own
money by the account it comes from, else it keeps its answer, so it stays a payment of its item. Approval and the live
`look` refuse it once the item is no longer open for its amount, and an unedited one is superseded like other
chart-bound answers when the legal form or the role moves (`booking/answers.ts`). *For your accountant* lists posted
receipts whose facts carry a check as `receipt_check`, their shop and date read from the dossier's own fields and their
amount from what the booking holds, in the books' currency (`reports/accountant-receipts.ts`).

## Reading photos and scans with AI

From session minor 71 (`FINANCE_AI_READING_MINOR`), each business has an opt-in switch in Settings → Finance
(`AiReadingSection.tsx`, `finance.aiReadingSet`, owner only, no assistant form, off by default) picking one of the
box's own models (`claude`, `codex` or `local`, listed by `finance.aiReadingModels`; providers set up without a model
list yet come back as `unlisted`). Each model says where it takes a document (`FinanceAiModelWhere`, classified by
`currentAiRoute`): `local` for a private address on the owner's network, `internet` for a public one, `cloud` for the
vendor, `gateway` for the AI gateway, its address and the vendor, or nothing when Whombat can't reach it; the model
list names each option by that place, and the address it shows has its scheme and path. A route is known by its `id`
(the whole scheme, address, port and path of a model on the network, or the gateway's connection and whole address; one
too long to keep whole by its start and a SHA-256 of all of it, `routeId`), never by display names, so renaming a model
or a connection doesn't pause reads while an edited gateway address does, its path included (`sameAiRoute`). Switching on sends the place the owner saw (`where`): the box saves it as what they agreed to
(`aiReading.where`), or refuses a place that changed meanwhile (`ai_route_changed`, `details.where`) and the page shows
the new one. Picking another model while reading is on shows its place and saves nothing until the owner sends it;
switching off keeps the pick and its agreement, and a model picked while off is saved unagreed. A saved model that is
no longer listed shows as unavailable; one whose route moved asks the owner to agree again. All new fields on the wire
are optional and omitted below minor 71 (`dossierForMinor` and `detailsForMinor`, also for `finance.receiptType`'s
answer, a receipt's `aiPrefilled` and a 409's dossier).

**Starting a read.** When a receipt photo, a scanned PDF, or a PDF missing any required field (`requiredMissing`,
checked by `dossierNeedsAutoAiRead`) arrives in, is routed to, or is changed by read-again in a business with AI
reading on — or arrives from a shared mail folder whose every served business (the businesses the folder serves today,
as routing reads them, `sourcesToday`, while its mail source still reads the connection and folder the document came
from; else the list it came in with) has AI reading on with the exact same provider, model and consented route
(`sameAiRoute`; a business stopped before the document's known day isn't counted, while an undated document keeps the
stopped ones, `administrationMayOwnOn`, by the one rule `governingAdminIdsOn` that the
document's page, Settings' waiting count and every read share) — or the owner clicks
*Read with AI* (`finance.dossiersReadWithAi`, not offered on a typed receipt), `finance_start_ai_read` records a
`finance_ai_reads` row (using the routed business, or the canonical first sorted governing business for an unrouted
shared-source document) with the route it may go to and queues a private quiet turn (`trigger: 'finance_read'`) pinned
to that provider and model. Switching AI reading on never starts reads for already-waiting documents on its own: from
session minor 95 (`FINANCE_AI_SHARED_MAIL_MINOR`), `finance.aiReadingModels` and `finance.aiReadingSet` return the
disjoint breakdown of consented waiting documents (`waiting`: `unreadable`, `noSupplier`, `missingFields`, counted by
`waiting.ts` over `dossierNeedsWaitingAiRead`, which excludes `unsupported_file`, UBL, person-edited, typed receipts
and settled dossiers), `finance.aiReadingModels` lists shared-source waiting groups held back because a served
business is off or uses another model or place (`sharedBlocked`), and `finance.dossiersGet` includes `aiConsent` for
unrouted documents so the document page can name which business is off or differs. Pressing *Read the N waiting
documents now* in Settings calls `finance.aiReadingReadWaiting` (owner-only), which queues up to 50 eligible documents
per tap (`FINANCE_AI_READ_WAITING_MAX`) through `finance_start_ai_read`, which checks each again under the dossier's
lock: one changed since the scan found it (the owner filled something in) isn't read. A read Finance starts on arrival
is checked the same way (`dossierNeedsAutoAiRead`); the owner's own *Read with AI* isn't, and its read says so
(`aiRead.askedByOwner`, omitted below minor 95, a 409's stale dossier included). A model that isn't ready
fails the read (`provider_not_ready`), also a turn the gateway's route refuses at its claim; no other model is tried, by
the runner (no fallback for `finance_read`) or the gateway (never the vendor directly). While the release gate says the rollback target doesn't know these reads yet
(`financeGate.aiReadingReady`), a read Finance asks for waits (`aiRead.problem: not_yet`) and `resumeWaitingAiReads` starts
it once the gate opens, or tells it as stopped when it isn't needed any more (`finance_forget_waiting_ai_read`); a
save that leaves the dossier needing no reading (the owner typed or filled it in) takes the notice away. The owner's own
ask (including `finance.aiReadingReadWaiting`) is refused (`ai_not_yet`), and Settings says AI reading starts after the next update
(`waitsForUpdate`).

**Consent at every step** (`consent.ts`, `aiReadRefusal`). The turn's context, each file it fetches
(`financeReadAttachment`) and its report each check that every governing business (`governingAdminIdsOf`: the routed
business, or every business the unrouted document's sources serve, a mail folder's as it has them today while its
source still reads that folder) still has
the read's choice (on, same model, same route) and that the document is not private, not put aside and not a typed receipt. Loading a
file takes a moment, so a fetched file is checked again once it is loaded, right before it goes out, and the context
once its pictures are made, before the turn starts. When the turn is handed to a runner, for each file it fetches and
when its report comes in, the read also goes on only while the dossier is unchanged since the read was asked for or
still waits for reading (`readStillWanted`), so a read Finance asked for never takes, nor fills in, a document the owner
filled in meanwhile: the save that leaves the document no longer waiting ends that read at once (`saveDossier`); a read
the owner asked for (`aiRead.askedByOwner`, matched to the read by its start) goes on whatever changed on the document
meanwhile. A refusal at the start ends the read (`finance_stop_ai_read`), and a refused file stops the turn in the runner, which removes the
files it already fetched, so a document is never read in part. The AI gateway's relay (`gateway/relay.ts`) forwards a
`finance_read` turn only through the connection and address the read agreed to, and only while the read passes the same
consent check against that connection, asked right before it forwards (`financeReadRelayAllowed`), else 403.
Switching off or changing any governing business's model or route, a move to another business or out of its business
back to waiting, *Private*, putting the dossier aside, typing
its receipt, or a UBL file or readable PDF taking over a scan stop its queued and running reads (`stopAiReads`); a
copy that takes over also clears `aiRead`. A waiting document given its first business is no move: when that business
was one the read went with and still reads with its model and route, the read goes on under it
(`handWaitingReadsTo` moves `finance_ai_reads.admin_id` before the save stops the others). Every read that ends without a report ends one way (`endAiReads`): its
live turn is cancelled (a model still working is stopped), the read fails with its reason, its dossier says so, its
pictures are forgotten and `finance.ai_read_failed` is sent with ids and counts only. A tidy pass each minute
(`finance_tidy_ai_reads`) ends reads whose turn ended without a report, stayed queued over 60 minutes
(`FINANCE_AI_READ_QUEUED_MAX_MS`), or ran over 10 minutes since a runner claimed its turn (`FINANCE_AI_READ_MAX_MS`,
however long it waited in the queue before).

**What the model sees.** The turn's context carries only that one document and an empty window. The runner runs it apart
(`runsApart`) in an empty scratch folder removed after the turn, without the shared files cache, on the provider's own
credential and model (`canFallback` is false). A model on the network is resolved once by the server and the turn
carries the addresses it checked (`FinanceReadEndpoint`); the runner connects to those only. Digger runs it outside the person's pod in an ephemeral engine
with an empty persona, no toolsets, browser, search key or Vault. The runner empties the `profiles/_finance` profile
under the profile lock before and after each read.
When the turn ends only its own session pointer goes (`forgetAheadSession`).

The archive keeps every photo as it came. A photo goes as it is when a model can take it (JPEG, PNG, WebP or GIF up to
3.75 MB and 8000 px a side); else `photo-copy.ts` has the image worker (`feedback/image-worker.ts`) make a JPEG copy
for the read alone, scaled to fit (at most 8 megapixels), on white and upright as its Exif says. A photo no copy can be
made of (a HEIC, a WebP or GIF too large, or one over 25 megapixels) fails the read `unsupported_file`. A scanned PDF's page pictures are found
by `scan-read.ts` in a worker thread (`scan-worker.ts`, memory limits, 20 s, one at a time): it follows the page tree in
page order with inherited resources, `/Length` held in another object and nested dictionaries; takes the pictures a
page's resources name, telling those its content draws (`Do`, in forms too) from those it doesn't; sends JPEGs as they
are and deflated bitmaps as PNG (predictors undone) within the runtime's image budgets; leaves out pictures under
300 px. The PDF itself is planned only where the turn's engine gives the model PDFs with their pages
(`routeShowsPdfPages`: Digger with Claude), and goes when it fits. A PDF's
text goes as the read's own file (`att_fin_<run>_text`, at most 40,000 characters, `financeReadText`), fetched under
the same check as its bytes. A read with no text, no page picture and no PDF to send fails at once
(`unsupported_file`). How much of the document the model sees (`planScan`) counts what it receives: the whole PDF when
it goes; else the first pages each shown by a picture the page is proven to draw or by text sent whole, with none of its
page-sized pictures left out. When that is fewer pages than the PDF has, the turn, the page and the receipt form say how
many (`coverage`); when it can't be told, they say AI may not have seen every page (`coverageUnknown`). Both are stored
on `aiRead` with the report (coverage is counted only while the read runs), kept by a retry that can't start, so a
restart doesn't lose them. A read's
pictures (a scan's, or a photo's copy) are made once and kept in memory only while it runs (`scan-cache.ts`): a read
that ends forgets them, and a scan still being made then is never kept. MCP serves only `finance_document_report`.

**Suggestions, then confirmation.** `finance_document_report` commits `finance_apply_ai_read`, which runs core's
`applyFinanceAiReport` (`packages/core/src/finance/ai-reading.ts`), stores the result on `aiRead` and plans the dossier
again (`saveDossier`), so it waits for the owner. Stored are values for the empty fields the page shows and labels
(`suggested`, `AI_SUGGESTED_PATHS`), VAT rows while the dossier has none (`suggestedVat`, same rates summed; rows
without a rate, and amounts read in another currency than the dossier's, are dropped), a receipt's form (`receipt`,
without what the dossier already has: `receiptSuggestionKept`), and the totals check (`totalsCheck`: European rates as
the PDF reader checks them, a 9%–21% receipt split without a breakdown left alone; a receipt's figures checked as
reported, each VAT amount against its rate and the suggested VAT (amounts in all and at each rate, a rate, or none)
against the printed totals, before they become the form; *no VAT* is no contradiction for a shop abroad or VAT printed
only at rates the Netherlands doesn't have). A receipt's suggestion carries the currency its amounts are in (`receiptSuggestionInCurrency`): amounts in
another currency than the dossier's, or with none, are dropped. The dossier's fields, evidence,
counterparty and supplier stay as they are, so nothing drafts or matches from a suggestion. The document page lays the
suggestions over the empty fields, marked AI (`withAiShown`), each VAT row's base and rate and the total VAT among
them; *Confirm fields* (`ready` with `confirmAi`) takes in exactly those values as the owner's, and *Confirm and save*
(`finance.dossiersUpdateFields` with `confirmAi`) takes the form as saved. A `ready` without `confirmAi` from an app
that shows suggestions (To do's *Looks right*, an assistant card) is refused while they wait (`ai_unconfirmed`), and an
older app's `ready` drops them. A receipt's suggestion is confirmed only in *Type receipt* (`finance.receiptType`), and
goes when the document stops being a receipt.

The receipt form takes a suggestion through `receiptFormWith` and `receiptSuggestionArrived`
(`apps/web/src/features/finance/aiReadingModel.ts`): amounts in the suggestion's currency's decimals, its currency
filled while the form has none, and AI's *Hotel* through the form's own change of kind (`changeReceiptForm`), which
clears the whole bill's VAT. A suggestion arriving late settles the kind on screen first (the owner's choice wins), so
it fills only that kind's VAT. Another currency picked on the form empties the amounts AI filled in
(`receiptCurrencyChanged`), and keeps those the owner typed. *Add receipt* on a bank line uploads the photo when picked for a business with AI reading
on and fills the form in from that photo's reading when it arrives, in the fields not typed in and never over the bank
line's total and date, unless the receipt is in another currency than the line's: then its printed total (or nothing)
takes the line's amount's place. Picking another photo clears the first one's suggestions and keeps what the owner
typed; a photo cancelled or replaced is dropped by its upload (`finance.receiptDropEarly` with `uploadId`, `early.ts`,
the document locked first): that upload is marked dropped so the catch-up round doesn't read it again, and its
untouched receipt dossier (nothing typed, edited through *Edit*, answered, planned, linked or paid) goes, read stopped and Home's *Needs you* told, only when no other upload or mail of the
same file still counts (the file stays in the archive). Saving the typed receipt ends its read, with no warning on it,
and *Read with AI* is refused on a typed receipt. A form that opened with AI's reading sends `aiPrefilled`, and
`/finance/receipt-typing` counts those apart (`checkedAi`).

## The accountant's documents

The owner adds what the accountant made or filed (VAT returns and corrections, the EU sales list, corporate, dividend
and income tax returns, annual accounts and their public versions, the accountant's report, minutes, the client's
approvals, Digipoort receipts, tax assessments, letters), one file at a time or as a ZIP export from the accountant's
portal. Finance reads them to check the books against them: it keeps them apart from the purchase and sales documents
(they never become dossiers or invoices), and it changes, posts or files nothing by itself. Owner only, with no
assistant tools (FIN-3100…3111).

- **Upload.** Reports → For your accountant → From your accountant (and its button, Documents from your accountant,
  in Settings → Finance → For your accountant). A file goes up with upload purpose `accountant`; its original is archived (sha256, once) and gets a
  `finance_accountant_files` row (its source also carries the dropped-upload mark, `ACCOUNTANT_SOURCE_GUARD`, so a release
  without the accountant's documents never reads it as a dossier) in the business it was added in, `reading` until Finance has read it in the
  background (`finance_accountant_store_read`, Finance's own signer). A ZIP (by its `.zip` name, and by its type only
  when the name has no extension, so a report package `.xbri` is one document) goes up with purpose `accountant_zip` (up
  to `FINANCE_ACCOUNTANT_ZIP_MAX_BYTES`) and is never archived itself: it waits in Finance's `.partial/accountant/`
  folder, which backups leave out, for the owner's review (`finance_accountant_batches`). The list read names the box's
  open reviews (`reviews`), so a ZIP sent from one device can be reviewed on another.
- **Reading.** Deterministic readers first (`formats/`): NT XBRL filings recognised by their entry point
  (`accountantEntrypoint`), KvK Inline XBRL (alone or as a report package), Digipoort messages and status answers,
  PDFs (text through the PDF worker), HTML pages (scripts and styles dropped), Outlook `.msg` mail (its text, not its
  attachments) and the portal's own JSON index (recognised as `export_index`, never relied on). Facts carry where they
  stand: concept and context, Digipoort element, or page and quote. The XML parser refuses a DOCTYPE and entities, iXBRL
  with scripts, `base` or outside references is `unsafe`, and every reader is bounded in bytes, elements, pages and
  time. A private person's file (an income tax return, or a citizen service number's label anywhere in it, however
  the number is laid out) keeps no facts, no page text and no BSN, and can only go in an eenmanszaak; an eenmanszaak's
  VAT tax number is never matched as an RSIN, since it holds the owner's BSN. When the owner says such a file is
  something else, and no BSN named it, it is read again as what the owner says, and goes where its numbers say (only
  the owner's choice of business stands over them); one taken for income tax that the owner calls a letter or other
  paper no longer goes with income tax. Saying what a file is sets the part that kind plays (a print stays a print),
  unless the owner picked the part themselves. Any paper of a person's income tax (its return, or an approval, receipt,
  assessment, log or mail about it) is a person's own (`private_person`): it keeps no facts, page text or numbers, goes
  only in an eenmanszaak and never waits for AI; named another paper of that income tax it stays theirs, called a
  letter it no longer goes with income tax and is read again. Words of a person's income tax decide over VAT named only by a label or in passing (an eenmanszaak's
  “Btw-nummer”): the VAT words are then set aside and the other returns' words decide, so a corporate or dividend tax
  paper stays that, with income tax after them; a bare “btw” names VAT only when no other filing is named, and a paper
  no rule names that speaks of income tax is a person's own. A VAT return's own form (its boxes) stays a VAT return
  unless something only income tax has stands in it too (box 1 or 3, the national insurance premiums, taxable income,
  a citizen service number's label); its own wording near the top stays VAT unless an income tax filing is named near
  the top as well, as in a letter or approval about both returns, which goes with income tax. Once a file is a person's own
  (the owner says it is income tax or a paper of it, or makes it private; AI or a later read finds it), Finance clears
  what was read in one place (`forgetPersonalRead`): its page text unless a dossier of the same original reads it (the
  original is then marked unread, so a later dossier reads it again), its numbers but whether a citizen service number
  was in it, its period key, reference and stamp (its period and year stay), its facts, AI's explanation, its place in a filing, the owner's marks on findings that rested on it, and
  any AI reading still waiting or running (in an eenmanszaak it joins that business's income tax filing again, with
  nothing read). The original stays in the archive; put back in a business, the file is read
  again from it. Making a file private keeps the mark its reader found; only the owner's own mark (`private_person` at
  `owner`) leaves every business open.
- **A ZIP's review.** Read once in the background, centrally (`reviewZipOnDisk`): an encrypted, nested, linked,
  overlapping or absolute entry, too many entries, too many bytes or a compression ratio past
  `FINANCE_ACCOUNTANT_ZIP_MAX_RATIO` refuses it or the entry. The folders are the files' own: a single wrapper folder
  around several businesses' folders is looked through (the portal's index files beside them keep the wrapper as their
  folder; a business's year folders are never split off), and directory records and system clutter (`__MACOSX`)
  aren't listed. One file larger than a document may be is listed with its own `too_large` problem and never unpacked or
  added. Each folder gets the business its files' numbers name
  (VAT number, RSIN, KvK number, a legal name only as the weakest hint; a folder's name never decides). When only one
  folder belongs to a business and no number matches, it starts in the business the ZIP was added in, without a
  suggestion. A private person's folder is left out. The owner sees every folder and file with its kind, period, whether
  Finance already has the same bytes, and its problems, and saves choices, adds or drops (each with the review's
  `version`; a decision on figures the owner didn't see is refused as stale). Nothing is kept before Add; then only the
  chosen files become originals and are read into their businesses in small steps a restart (or a failed step) picks
  up again; a finished review no longer lists the folders left out. A review
  not decided within `FINANCE_ACCOUNTANT_BATCH_HOURS` expires, and Finance's hourly round removes its ZIP.
- **Which business.** A file goes to the business it was added for unless its own numbers name another: then it is
  held in none (`other_business`), as is a file whose numbers name no business on the box but contradict the chosen one
  (`unknown_business`), and one whose numbers name another business by a number the chosen one doesn't have (a VAT
  number two businesses share as a fiscal unity alone keeps the chosen one). Held files, private ones included, show
  only as counts in the held list, never in another business's screens; each opens its own page there and can be
  removed; it and a file's *Assign* offer a person's own papers only the box's eenmanszaak businesses (papers the owner
  marked private themselves, `private_person` at `owner`, any business). A trade-register number nobody
  on the box has doesn't hold a file whose VAT number or RSIN names the chosen business alone (an accountant's
  letterhead carries the firm's own); a VAT number a fiscal unity shares doesn't waive it. The owner's own choice (assign, private)
  stays (an assign records `placed_at`, so a read after a restart keeps that business, except that a person's own
  papers still leave a BV; private, remove or no business clears it), a file put back in a business is read again, and any AI read of the file that is still going ends.
- **Filings and versions** (`group.ts`, core `accountant-groups.ts`). Each live file joins the filing its topic and
  period name; a receipt without a period joins the return whose reference it answers, or the filing of a receipt with the same
  delivery mark (`kenmerk`); a refused file, like one still being read, joins no filing. A VAT file whose period is not
  one of the business's own VAT periods waits loose (`ambiguous_period`) until the owner gives one of those periods; a
  VAT correction over several periods (a whole year) is a filing of its own, with only its old and new totals. A file's
  fiscal year follows its period and the business's first month. Within a filing one version is current: the one the
  owner made current, else a filed format (XBRL, iXBRL, Digipoort) before a print or what AI read, else the newest made;
  the others stay visible as `superseded` or `same_filing`. A filing known only from its prints has them as its
  versions; beside a filed version a print stays a copy (*Make current* shows only on a superseded version). Of the
  annual accounts' two forms, a filed one leads the filing before a print of the other form. A VAT correction without
  its return is its group's filing. The same bytes are kept once (`same_content`).
- **The comparison** (`findings.ts`, core `accountant-findings.ts`), read again whenever it is asked for, per filing of
  the business's own files and only against its own books: a VAT return against the period's return as Reports makes it
  (whole euros, as filed; a box a filed XBRL return leaves out counts as 0, and the boxes it has no concept for, 5c–5f,
  aren't compared; a return whose filed figures are all in another currency than the books' isn't compared), against
  the figures kept to compare with
  and against whether the period is marked filed; a VAT correction; a refused or missing Digipoort receipt; the annual
  accounts (their closing figures from the context ending on the year's last day) against the balance at the year's end
  and the next year's opening; whether the accounts were adopted (by minutes naming that year, or of that year);
  corporate tax against the recorded tax (a year with no tax and none recorded is not a difference); dividend against
  the year-end checklist's dividend answers. Corporate and dividend tax years that ended before the books start are not compared,
  nor is an annual accounts year's adoption asked for (otherwise it is, whenever the year has current full accounts, also
  when the published accounts' filed version leads) (its closing is still compared with the opening). A refusal
  later than every acceptance of the return still counts when a correction is in the filing. The VAT boxes are mapped from the concepts' labels
  (`ACCOUNTANT_VAT_BOXES_INFERRED`), so the screens show them as to check. Dividend tax is compared with the bank per month the dividend
  was made available: the tax of all the business's dividend tax returns of that month (whatever year they're filed
  under) against its bank lines with the tax office's dividend tax accounts (spaces, dots and dashes ignored) whose
  return number names that month and the business's RSIN, booked or not, a payment returned from those accounts taken
  off (an exempt return expects none). One finding per month, carrying all its returns and the month as its period:
  nothing paid five days past the month's latest due day (one calendar month after the made-available day), with the
  bank covering that window without gaps, is `dividend_tax_unpaid`; too little paid by then, or too much at once, is
  `dividend_tax_paid_differs` (with the lines that still wait in the Bank tab, `bankLineIds`; booked ones count but
  aren't linked). Neither offers a press, and apps below `FINANCE_ACCOUNTANT_DIVIDEND_MINOR` get neither. The EU sales
  list and the dividend paid to shareholders (the chart has no dividend account) are not compared. Only the accountant's figures in the books' currency are compared, shown in a finding or used by a press,
  and a press reads them again that way. A difference is the books' figure minus the accountant's, as in With your accountant.
- **Findings and presses.** Each open finding is a To do row of kind `accountant` (key `a:<business>:<finding>`, only for
  apps from `FINANCE_ACCOUNTANT_MINOR`; it counts in To do's totals but stays out of a VAT period's review and the
  subsets). A finding offers at most one press, which runs through Finance's own change with that change's checks and
  only for the figures the owner saw: use the accountant's VAT figures to compare with (`finance.referenceSetVat`, for one of the business's VAT periods by the cadence it had then,
  replacing figures typed before, which the finding says and labels as kept to compare), mark the return filed by the
  accountant (only from a Digipoort answer, in whole euros), save the dividend answer, or add the tax assessment. Each
  finding carries a `digest` of what it shows; a press sends it back and is refused as stale when it moved, and a
  finding the owner put away (`finance_accountant_finding_marks`) comes back when its digest changes.
- **AI** (`accountant/ai/`, core `accountant-ai.ts`). A file the rules could not tell waits (`waits_for_ai`) in a
  business whose AI reading is on and is read at once (`accountantFileWaitsForAi`, and a one-minute round for the rest),
  at most three of a box's files at a time (counted again inside each start's own commit). Switching a business's AI
  reading on, or to another model, puts its files the rules couldn't tell that came in meanwhile in line too, except
  those AI may never read or already tried;
  the owner's Read with AI asks again, refused for a refused, still-reading or filed-format file (`not_ready` with
  `refused`, `reading` or `final`). The round skips files it may never send (refused, filed formats, a person's own). It is never sent when it has no business, is a person's own, private, removed
  or described by the owner. Each read is a quiet `finance_read` turn tied to its file by its thread id (`msg_` and the
  file id's body); it sees only the file's text and its business's name, legal form, VAT cadence and fiscal-year
  start, and its only tool is `finance_accountant_report`. Consent is checked when the read starts, when its context
  is built, at each file fetch, at the AI gateway and when the report comes in; switching AI off or changing the model
  stops running reads and the files wait again. Text with a citizen service number's label is never sent. A reported fact is kept only when its quote is on the page it names
  and an amount or date is in its quote; unknown keys, wrong types and repeats are dropped, and a fact that doesn't
  hold adds `unchecked_fact`. AI never replaces facts from a filing (XBRL, iXBRL, Digipoort), and reads only prints: a return,
  correction or accounts it reads is a copy whatever it says (minutes stay the filing). What AI says the file is
  and its period regroup it; when AI finds a person's income tax, nothing it read stays and the file is never sent
  again. At most three tries (after 1 and 15 minutes; a read stopped by consent, or one that never left the queue,
  doesn't count), then the file is
  `unread` with a problem. Log events carry ids, counts and models, never the file's words.
- **Events.** Changes publish Finance's `documents` and `reports` areas.
- **Screens** (`AccountantDocuments.tsx`, `AccountantFile.tsx`, `AccountantBatch.tsx`, `AccountantFindings.tsx`,
  `AccountantUpload.tsx`, `AccountantParts.tsx`, the words' rules in `accountantWords.ts`; the client's model and hooks in
  `packages/client/src/finance/accountant.ts` and `accountantReact.ts`). The list shows a business's filings by year,
  files waiting for a business or for AI, open ZIP reviews and the findings with their press; a file's page shows its
  facts with where each stands (VAT boxes marked to check) and the owner's actions; a ZIP's page is its review. Findings
  also show in To do with their press first (a finding that names bank lines offers “Show the payment” beside “Show the
  document”, opening the Bank tab on its first payment; To do keeps Open for the return and the payment in its menu), except taking the accountant's VAT figures, which replaces the kept ones:
  To do opens its document for that. The phone shows a finding as a To do question that opens the web page.
  The fixture world's part is `financeFixtureAccountant.ts`, behind its own switch
  (`whombat:fixture-finance-accountant`), with words in `en-finance-accountant.ts` and its `nl-` twin.

## To do and the overview

From `FINANCE_FOCUSED_REVIEW_MINOR`, Overview resolves `nextAction` with `completeUpTo` in the same read. It opens
one payment by `bankLineId`, one document, or a statement import with the account and missing days. The VAT
checklist uses the same statement spans, capped at yesterday for an import. A linked account catching up, an
import in progress or a recent statement end in an open period can wait. A hole between statements still counts.

The web list, its one-at-a-time review and the phone read `finance.todo` with `period` and `individual` for a VAT
review. They use the return's booking days, keep the same business and dates in their links, and count only that
period's rows. A supplier's drafts are individual rows. A booking in another period cannot follow a selected draft.
With the last question gone, `finance.vatFiling` gives the same readiness checklist as Reports. An empty list alone
says only that To do has no questions.

On a payment missing its invoice, the web and phone check possible documents against the supplier, reference and
amount before offering an upload (`likelyInvoices`, `invoiceUploadStep`). The owner picks the match. A PDF or XML
file follows invoice intake for the payment's business. A photo follows receipt intake. Opening a document for
approval keeps a way back to that payment. The optional first invoice in manual setup shares the web's
`useUploadedInvoice` read. Both stop polling after one minute and let intake finish in Documents.

**To do** (`finance.todo`, `todo.ts`, the pure rules in core's `finance/todo.ts`) is one list of everything that waits on
the owner, read in one batched snapshot (`inSnapshot`: open items, reservations, settled items, own IBANs, counterparty
IBANs and posting bounds loaded once). It gathers open questions, dossiers still to finish, drafts (with their problems
and live `look` evaluation), bank lines `new` or `proposed`, and open differences, filtering by business in SQL
(preserving cross-business `paid_by_other` hiding) and scanning pre-start bank lines (`bookingDate < startDate`) apart
from current ones, each query up to `TODO_SCAN` (5,000) rows, oldest first, so old pre-start lines or another business's
lines never push current lines off To do. From `FINANCE_FORMS_MINOR` (39) it also returns `strips` (one per business
that has work in To do — including a held `vat_unconfirmed` document draft — and still needs `formKind`/`vatFiling`
confirmed or lacks unskipped roles from `stripRolesFor(formKind)`, together with `vatHeldCount`, `rolesReady`,
`bankMappedCodes`, `vatBlockedCodes` and any non-zero `0700` balance). Core's `placeTodo` places them in groups, in this
order:

- `ready`: a draft with no problems, no live `look` reasons and not refused, whose dossier (if any) passed its checks;
- `choice`: a question the owner answers by picking (which business, a possible duplicate), a dossier to check whose
  checks passed, a `new` bank line on or after the first day in an open month with no draft and nothing to link it to;
- `look`: other questions, a dossier with failing checks, a problem or an error, a ready dossier without a draft, a
  draft with problems, a refusal or any live `look` reason, a purchase's draft that waits on the day its document
  arrived (from minor 72 with `waitsOn: 'arrival'`, `vat-filing/late.ts`'s `arrivalWaits`; from minor 96
  `waitsOn: 'arrival_lookup'` while Finance still looks up a mail's own date), a `new` bank line before
  the business's first day or in a closed month, a bank line that a document fits (from `FINANCE_TODO_SETUP_MINOR`,
  91, only when that document isn't in To do itself, see below), a difference (dated at its period's end), and (from `FINANCE_DEADLINES_MINOR`) unpaid sales invoices past their payment term (`kind: 'overdue_invoice'`,
  dated at due date, keyed by their dossier or else a digest of the business and the full item reference,
  `overdueInvoiceTodoKey`, so two long invoice numbers never share a row) and active tax, KVK and handover reminders
  (`kind: 'deadline'`, dated at due date, carrying structured fields only and no amounts or notes).

A question hides its dossier and that dossier's draft; a `paid_by_other` question hides its bank line and its draft too,
except when that bank line has a `for_accountant` or `decide_later` answer draft, in which case To do shows the draft in
the question's place until it posts.
A `new` dossier without a problem is still being read: it only counts as `reading`. Within a group items go by date,
undated last, then by key. The counts are of the scope; the group, `reason` and `only` (`bank` from minor 40; `overdue`
and `deadlines` from `FINANCE_DEADLINES_MINOR`) filters apply after counting, then a page
by the cursor `group|date|key`. Only the page's items are filled in: the dossier's summary (from session minor 108 with
its `version`, which a row's *Private* sends back so a document changed since refuses it), the business routing leans to
(`suggestedAdministrationId`: a routing that asks with one candidate it had evidence for), the dossier a possible
duplicate copies, what is related, each bank line's live `notes` (`bank/notes.ts`) and (from session minor 37)
`canPaysItem` (`booking/pays-item.ts`), (from session minor 36) each draft's main account (`draftAccount`: code and
name) so the web doesn't load charts for To do, and (from session minor 75, `FINANCE_NO_DRAFT_REASON_MINOR`) why each
`ready` dossier without a draft on the page got no draft (`noDraftReason`, evaluated read-only by
`readyDossierTodoDetails` through `buildDossierDraft` with `bookingChart` cached once per business: unconfirmed AI
fields, `buildDossierDraft` refusal including late-purchase booking-day schemes, ECB/manual FX rate or missing account
role, rejected draft, reversed booking, or waiting draft), and (from session minor 94,
`FINANCE_RATES_BEFORE_START_MINOR`) `suggestedRate` on ready foreign receipts whose rate is suggested from a linked
money-out bank line or stored ECB quote, so To do shows the real reason and its settling
action. Documents dated before their business's `startDate` are never drafted (`before_start` refusal in
`dossierDraft`) and never booked: a draft for one, whatever its own day, has the `before_start` problem
(`problemFacts`' and `withProblems`' `documentDate`), so it waits in *Needs a look*, approval refuses it and it holds
nothing of an invoice's open amount, and making one by hand is refused (`proposal_problems`, `before_start`); outside
staging, reason filters and the filter to a VAT period at minor 94+, eligible waiting pre-start documents (including
open questions and untouched rule-made drafts, excluding edited, person or assistant drafts) are grouped once per
business under `beforeStart` (up to 100 summaries oldest first) with one-tap `finance.dossiersSetAsideBeforeStart`. A bank line and a document
relate when the line doesn't name another of the business's own bank accounts and core's `scoreBankMatch` finds the exact
amount and one more sign (an invoice number, payment reference, IBAN or name; a card payment the bank gave no name has
the shop its words name, core's `readCardPayment`) in the same business, and exactly one
fits, or of several that fit (a supplier's same-amount monthly bills) exactly one is named by the line's own number or
payment reference; a document dated before its business's `startDate` relates to no line either way, as Whombat never books it, so a
payment of one is a choice of its own rather than waiting in *Needs a look*. From `FINANCE_TODO_SETUP_MINOR` (93) a bank line whose only wait is that document (`relatedDossierOf`) leaves To
do while the document's own item is in it (beside `period`, while that period holds the item): that item carries
`paymentsHere` (how many such lines wait under it), and the line comes back once the document is booked, set aside or
otherwise leaves To do. From `FINANCE_ONE_PAYMENT_ROW_MINOR` (99) a line that waits for nothing else but that a booked
invoice's or receipt's question points to (`paidBy`) waits under that `item` row the same way, and one whose invoice a
supplier's card stands for waits under the card, counted on it (`FinanceSupplierCard.payments`; beside `period` only
where the card shows, else in its own row). The item asks book in no period, so beside `period` a line pointed to keeps
its own row. The bank lines' own list (`only: 'bank'`, which the Bank tab reads for its hints) keeps every
line in its row, and so does an older app. The line stays on the Bank tab and in `finance.bankLines` throughout.

**The top of To do** (from `FINANCE_TODO_SETUP_MINOR`, 93, with the deadlines minor; `todo-top.ts`, core's
`finance/setup.ts`). On the first page of a group (no cursor), outside staging, To do also returns, for the businesses
in scope:

- `vatLines`: each business's next VAT return (`nextVatReturn`: the earliest period begun by today whose return is due
  today or later, from the deadlines `loadBusinessDeadlines` resolves, and that no live `finance_vat_filings` row or
  done mark settles), with its period, due day and how many items of the whole To do (every group) book in its days,
  counted as `period` lists them: `documents` (about a document, and each invoice a supplier's card covers once),
  `bankLines` (about a bank line alone) and `others` (a difference). A business that files no returns has none.
- `setup`: what stands in the way of the books and that return, per business in the businesses' order, as facts with
  their own keys (`FinanceSetupFact`): each bank account the bank link doesn't read without any statement
  (`no_statements:<account>`); each such account whose statements stop (`statementGaps`' `after`) before the next
  return's period ends (`statements_stop:<account>:<period>`), asked only when newer ones can exist (core's
  `statementsAsk`): once that period is over (`periodEnded: true`, the return needs them up to its last day), or while it
  runs when the last statement day is more than a week before today (`periodEnded: false`, from minor 97); no opening balance in force (an
  `opening` entry not reversed), asked as whether the business existed before the books' first day
  (`opening_balance`); and the return periods before the next one (`vatReturnPeriods`, from the books' first day) that
  no filing, done mark or accountant's figures (`finance_reference_vat`) settle, as one fact from the first to the last
  (`earlier_returns:<last period>`). The owner leaves a fact out for good with `finance.setupDismiss` (owner only, no
  assistant form; `finance_setup_dismissals`, an event `finance.setup_dismissed` naming the business and the kind of
  fact): it isn't shown again, and leaving out `earlier_returns` covers every period up to the one it names. From minor
  97 the same op with `later: true` puts the fact off instead: the box stores the day it asks again, four weeks from its
  own today (`setupLaterUntil`, `until`), answers with that day (omitted for an older app) and leaves the key out of the
  list until then; *Later* again puts it off again from that day, a later “no” makes it for good, and *Later* never
  undoes a “no” (an upsert that only changes a row with a day). A put-off key covers only itself. A business
  that stops within the next return's period needs its statements only up to its stop day, and one that stopped with
  no return left to file shows only its unsettled earlier returns.

`period` (from minor 93) narrows the page to the items that book in that period as the VAT return dates them
(`booksInPeriod`): a document by its draft's day unless that draft waits on the day it arrived, else by the return's
rules (`bookingDayOf`: its invoice date, a late purchase's arrival, every day it may fall on while the owner is still
asked), and one dated before its business's first day in none (`dossierBookingDays` gives it `null`), also when
someone's draft of it waits in *Needs a look*; a bank line, its draft or a question about it by the line's day, also
when it names an invoice (another
business's payment of it; To do reads that line's day with the question, `bankLineDate`, as the list of one business
doesn't read the other's lines); a difference at its period's end. Overdue invoices,
deadlines and receipts asking how they were paid book in no period. Beside it a payment waits under its invoice only
when the period holds the invoice (core's `placeTodo` with `shows`), else it has a row of its own there;
`supplierCards` keeps only the cards with an invoice that books in the period (one the card covers while it waits for
the first choice, or, once chosen, one of that supplier's waiting drafts Whombat made, in a stopped business only one
dated on or before its `endedOn`, as the cards count them); and neither `beforeStart` nor
`businessGroups` is sent.
The counts stay those of the scope. An older app sends no `period` and gets none of the top.

**A payment and the one invoice it pays** (from `FINANCE_PAYMENT_PAIRS_MINOR`, 86; `todo-pairs.ts`, core's
`finance/payment-pairs.ts`). A waiting payment (a `new` line without a draft or an open question, on a day the books
take, in the books' currency, not a batch, not to another of the business's own accounts) *fits* an invoice when the
money is exactly what it comes to (once booked, what is still open on it after pending drafts) the right way, it is
dated from 14 days before to 60 days after the invoice's date (a card payment by the card's day, `bankLinePaidOn`), and
the double check on costs calls the two the same party (`pairParties`: the line's account is the party's, it names the
invoice's number or payment reference in full, else the names match, a nameless card payment's shop counting only
toward the same party, never another; an account another party is known by is another party; a line whose name is exactly another
known party's, or else is another's as bank lines compare names (`counterpartyNamesMatch`, also when it is the invoice
party's as well), or is the name of several, fits only by the invoice party's own account, except that a name several
parties match and nobody holds exactly fits an invoice of one of them when the exact amount sets that party apart: none
of the others has a bill of that amount (open or paid, as billed too) in the line's business or in none that the line
could pay by its date (`amountSetsApart`: a card's “VOORBEELD AI” for “Voorbeeld AI, PBC” and “Voorbeeld AI Ireland,
Limited”); an account several parties hold fits only with the name or a reference as well; on a line a provider collected (“… via Stichting Mollie
Payments”) only the name before “via” counts, and its account, the provider's, says nothing). A credit note read
below zero fits nothing. A line held by a receipt, one whose reference hits only a bill paid already (its `settled_reference` note,
read on both sides, so a second refund of a credit note counts), or one a line of the opposite amount from the same
sender (by account when both carry one, else by name) undoes within two weeks, booked or not (a reversed direct debit),
is no waiting payment. Invoices are the dossiers not booked yet (`needs_review`, `ready`, `proposed`, not set aside) and the open items of booked ones (items
two documents share left out); a line fits only its own business's invoices, and an invoice that waits for “Which
business?” fits any business's line. Receipts, open or not booked yet, and the items paid already count as their
party's bills without ever pairing, except a booked receipt the owner said the business's card paid (answered
*Business card*, or typed with `paidWith: card`; `cardPaidReceipts` in `receipts/asks.ts`), which pairs as a booked
invoice's open item does, with its card payment by the shop. A pair is a line and an invoice that each fit only the other, after naming narrows
them: a line *names an invoice apart* when it names its number or payment reference and every other invoice weighed
with it has its own value in that field that a payment could name, which the line doesn't name; a line fits only the
one invoice it names apart,
an invoice several lines fit takes the one line that names it, and a line that names two of the invoices it fits pairs
with nothing. A bill whose party has another bill of the same amount in the line's business (as billed, before part
payments; a bill of nothing or of an unknown total has no amount), open or paid, at any date (a monthly fee), pairs
only with a line that names it apart from those, or with a card payment whose card's own day sets it apart
(`dayApart`): the bill is dated within a day of the card's day, no other of those bills is within a day of the card's
day or of the bill's (one without a date could be any day's), and no other line that fits the bill was made within a
day of it (a card payment by its card's day, any other by its booking day). When no line names it, the same day narrows
a card payment's fitting bills to that bill and the bill's fitting lines to that payment, so a subscription's payment
pairs with the bill of its card's day and a month whose bill isn't in pairs with nothing. A bill in the same business
whose party isn't known counts for every party. A line that names another of its party's invoices pairs with nothing. A pair
stands only when the payment's own check would book it as the tap does (`evaluatePaysItemChoice` in
`booking/match.ts`): a line whose name is another party's as rows compare names, without a reference of seven
characters or more, is no pair.

Every To do and the tap weigh pairs over one read of the whole box (`readPairWorld`): every business's waiting lines,
the dossiers not booked yet, every business's open items with their reservations, the bills paid in the last two
years, the lines of any status that could undo a payment, and every party with its accounts. To do reads it only when
its page has a bank line, a ready draft or a “Which business?” question. When any of these reads, or any of To do's
own (`TODO_SCAN`), stops at its limit (`PAIR_SCAN`), nothing pairs: what was left out could make a pair two-way. Then:

- a `ready` invoice draft whose booking leaves one open item the payment settles exactly (`draftSettledBy`), under its
  document's party, with none open on that item in the books already and no other draft taking from it (a credit
  note's, a payment's), and its
  payment's row, carry `pair` with the line, the dossier and the draft (`proposal`: id and version);
- a payment of a booked invoice carries `pair` with the item (`itemRef`, `side`, `open`), and from minor 99 so does the
  `item` row the payment waits under, when the line's pair is that same item at that open amount;
- “Which business?” carries `paidFrom` (the paying business and its line) and suggests that business, unless the
  routing's candidates leave it out.

`finance.bookPair` (`booking/book-pair.ts`, owner only, no assistant form) books what the row showed in the command's
one transaction, or refuses as `stale`. With the line locked it weighs the line's pair again over the same read as
To do (`pairOfLine`) and refuses unless it is still the row's. With the draft, the invoice is booked with what
*Book all* checks (`approveDraft` with `checkAsBookAll`: the draft's problems and live `look` reasons;
`booking/approve-draft.ts`, which `finance_approve_proposal` uses too), then the payment of the item that booking made
(its document as the books now name it) is drafted as *Pays an invoice* drafts it (`payBankLineItem`) and booked with
the same checks but one: another open item of the same amount (`same_amount_other_item`, which `look` counts over every
party) was weighed already by the pair, among the party's own bills, its receipts and those of no known party
(`weighed`); with an item, only the payment. The payment
must take exactly what is open. The tap's key books the invoice under `<key>-inv` and the payment under `<key>-pay`, so
the same tap again answers the first one (`replay`). The web offers *Book invoice and payment* (or *Book payment*) as
the row's first, highlighted button; *Book all* books the draft alone, and the payment then pairs with its item.

**What Whombat pairs by itself** (`booking/sure-pairs.ts`, from `FINANCE_SURE_PAIRS_MINOR`, 112, on the apps' side). A
payment whose pair is a booked item (kind `item`: a booked invoice's open amount, or a booked receipt the owner said the
card paid) is booked without the press, exactly as `finance.bookPair` books it (`bookItemPayment`: `payBankLineItem`,
then `approveDraft` with *Book all*'s checks and the pair's `weighed`), its draft made by `rule` with origin
`{ kind: 'pays_item', pairedBy: 'whombat' }`, each pair in a savepoint so a check that refuses leaves it in To do for the
one press. An invoice not booked yet still waits for its own booking. It runs in matching's transaction before the
owner's rules (`bookSurePairs` in `finance_match_bank_lines`, after a statement import and the bank link), after a
document is booked (the `itemsBooked` listener, for that document's items, `finance_pair_sure` signed by Finance's
signer), and in matching's hourly catch-up and at the server's start (`bookSureEverywhere`, every box with Finance on
and an undrafted `new` line, `finance_book_sure` with the tax answers below), so payments that waited before the update
pair too. A payment that had a booking or
draft the owner took back or rejected (`answeredBefore`) is never paired by itself again; To do still offers it in one
press. What it booked shows with what the rules booked (`finance.bankRuleBooked`, `ruleBooked.paired`) and is undone
the same way (`finance.bankRuleUndo`). An app below 112 reads none of it there, and reads the origin as `pays_item`.

**What Whombat books by itself on a sure answer** (`booking/sure-taxes.ts`, core's `booksByItself`, from
`FINANCE_SURE_TAXES_MINOR`, 116, on the apps' side; salaries and own transfers from
`FINANCE_SALARY_TRANSFER_SURE_MINOR`, 118). A waiting payment whose sure answer (`sureAnswerOf`, “Quick answers”)
Whombat may give alone is answered and booked without the press, exactly as the press and *Book* would: `applyBankLineAnswer` with `sureAnswerBody`, then `approveDraft` with *Book all*'s checks, in
one savepoint, so a check that refuses (a VAT payment that differs from its return, `vat_amount_differs`) leaves the
payment in To do with its one press. Booked: `vat` paid or refunded, `vpb`, `payroll` with `payroll_tax`,
`for_accountant` with dividend tax, payroll tax or a net salary, and `own_transfer` (bank ↔ `transit`); the draft's
words are the press's (“VAT · 2026-Q3”, “Payroll tax · 2026-06”, “Net salary · 2026-06”, never the reference), made by
`rule` with origin `{ kind: 'answer', …, bookedBy: 'whombat' }`. Not booked: `decide_later`, a salary a payroll run
pays (`payroll` with `net_salary`), payroll tax or a net salary for the accountant in a business with a payroll run in
Whombat in the 13 months before (`hasRecentPayroll`: this month's run may still come), a net salary to a party that
sends the business purchase invoices (`invoiceSendersOf`: its words may be its name's), a payment answered before
(`answeredBefore`), one a document or open invoice fits or a receipt or invoice may be paid by (`answerFacts`,
`claimedLines`), a closed month or a day before the books. The database hands it only the lines that may be sure (the
tax office's accounts or name, money out with a salary word, a party whose name holds the business's name or legal
name, a savings product without an account; `maySureSql`), and core's reading decides. It runs after the sure pairs and before the owner's rules in `finance_match_bank_lines`
(`bookSureTaxes`), and with the pairs in `finance_book_sure` in the hourly catch-up and at the server's start. What it
booked shows with the rest in `finance.bankRuleBooked` (`sure`: the answer with its period, read back by core's
`sureAnswerOfBooking` from the origin and the payment's words; `answer`), counted in `ruleBooked.sure`, and is undone by
`finance.bankRuleUndo` (“Taken back: booked by Whombat”). An app below 116 reads none of it there, and reads the origin
without `bookedBy`; one below 118 reads a salary's or an own transfer's booking without `sure`.

From `FINANCE_BUSINESS_GROUPS_MINOR` (91), the first page of everything (no business, or only what waits for one) or
of only “Which business?” questions also carries `businessGroups`, the questions one answer can settle (Dossiers,
“Which business?” in groups), except beside `period`, as a group gathers documents of every period; To do reads its
pairs for their payments then too.

**One plain choice per supplier** (from `FINANCE_SUPPLIER_CHOICE_MINOR`, 90; `booking/supplier-choice.ts`, core's
`finance/supplier-choice.ts`). Outside staging, the first page of To do carries `supplierCards`: one per supplier and
business whose purchase invoices or credit notes wait in Whombat's own draft (`madeBy: 'rule'`, unedited, its dossier
`proposed`) on the suspense account as a placeholder, or after a choice on the card that nothing of theirs was booked
after (`approvedAt` later than the choice). In a business that stopped, only drafts dated on or before its `endedOn`
count (`beforeBusinessStop`): a later or undated one is routing's to move. Each names the supplier, how many such
drafts the choice makes again, the first and last day they book on (`firstDay`, `lastDay`), the choice made (while it
can still change), a suggestion (`suggested`, core's `suggestSupplierChoice`) with where it comes from
(`suggestedFrom`): the same supplier's choice or learned account in another business (an account for *Something else…*
only when this chart has it, open on every day the card's drafts book on, as the picker lists it), else Whombat's list
of well-known suppliers (core's `known-suppliers.ts`: by VAT id, then an email address's domain, then the name's first
words, a short or common name only whole, a card payment's 3-D Secure marker glued to the shop's name or standing on
its own left out (`OpenProvider3DS ROTTERDAM` is Openprovider); a supermarket, streaming service or health insurer
suggests *Private*), else
the words on its drafts' invoice lines (core's `invoice-words.ts`: each word once per choice, the choice with the most
words, none on a tie, never *Private*; the words AI reading put in count like any other, and nothing else goes to a
model), with the word it rests on (`suggestedWord`). Then its options: the plain choices, the most common first (from
software to bank costs), each on one account of the chart template found in this chart by code and name, else by name
(bank costs on the chart's `bank_costs` account), open on every day the card's drafts book on, as the choice finds it
(`accountCode: null` when the chart has none such: the choice adds one), then *Private*, then *Let my accountant
decide* on the suspense account; *Something else…* is the chart's own picker. Most drafts first, at most 200 cards.
While a card waits for its first choice the drafts it covers and their documents leave the list and the counts. Below
`FINANCE_DOCUMENT_GUESSES_MINOR` (108) a card goes out as an older app knows it (`supplierCardForMinor`): a newer
choice made as *Something else…* on its account (*Private* as none), the newer options left out, and only a suggestion
from another business.

`finance.supplierChoice` (`financeSupplierChoice`, owner only, no assistant form) locks the supplier, reads the card
again and refuses as `stale` unless it shows the choice and account the app sent as `expected` (what the card showed as
`chosen`; null while it waited). A plain choice books on its account, added to the chart when missing
(`addTemplateAccount`: the account the template of the business's legal form has, `supplierChoiceTemplateAccount`, at
the next free code when another holds it); `other` on a chosen open cost or asset account without a role, or the
`bank_costs` account (the one role a supplier may learn, `fitsSupplierAccount`). The VAT follows where the supplier is
(`supplierChoiceVat`): a Dutch one keeps the Dutch code most of its drafts show, Insurance and Bank costs `nl_exempt`,
one in the EU reverse charge at 21% (`eu_services`, goods `eu_goods`), one outside it services only
(`non_eu_services`), nothing for a supplier nothing places, for Insurance or Bank costs from abroad, or for Travel, Car
and fuel, Rent or Food and drinks from abroad (their rule is `local`: taxed where it happens, never reverse charged). An account picked with *Something else…* takes the
rule of the plain choice it stands for (`choiceOfAccount`), else that of a service (goods for an asset). The account, the code and the rate go where a booking
teaches them; a choice that teaches no code leaves each invoice's VAT question open rather than the account's default
answering it; *To sort out with my accountant* teaches no account and takes back what an earlier choice on the card taught,
and its drafts leave out an account learned from the party's sales and the VAT learned with it (`dossierDraft`), keeping
the choice's own VAT. The card's record (`supplier_choice`) keeps the choice, account, VAT, rate and when; a choice newer than minor 108
is kept as `other` on its account with `plain` naming it (`storedSupplierChoice`, read back by `recordedChoice`), so a
box that goes back to the release before reads every card and books on the same account. Then
`redraftForSupplierChoice` (`booking/vat-redraft.ts`) makes every untouched rule draft of that supplier's purchase
invoices and credit notes in that business again (in a stopped business only those the card counts); a learned
reverse-charge code fits only the invoices from where it says, so a Swiss invoice of a supplier that learned
`eu_services` from its Belgian ones keeps its VAT on `review`; the answer counts them and those core's `placeTodo` puts in *Ready*
(`ready`: no problem, no look reason, nothing approval refuses, no open question about the document), and the event
`finance.supplier_chosen` carries ids, the choice and those counts. *Private* (from minor 108) instead puts aside as
private only the invoices the card listed (`dossiers` on the card, each id with the version shown, at most 500,
required with *Private* and only there, on the card and the assistant's card): one of them changed, read again or gone
since refuses as `stale` (each must still be Whombat's untouched draft at the version shown), and one that arrived after the card was shown stays in To do
on the card that comes back. It forgets
what an earlier choice taught in that business, marks the supplier as one that sent private invoices, and the card
goes; the answer counts them (`private`). `finance.supplierChoices` (`financeSupplierChoices`, from minor 108, owner
only, no assistant form, at most 200) makes the choices the owner left ticked under *Use all suggestions*, each as
`finance.supplierChoice` makes it against its own `expected`, never *Private* (the body refuses it: its effect on the
supplier's later mail is said only on its own card); a card that refuses is named in `refused` with its code
and left as it is, and the rest go on.

From `FINANCE_YEAR_END_MINOR` (48), outside staging, To do also returns `yearEnd`: one row per business (narrowed to the
query's) and fiscal year whose year-end checklist is open and not yet handed to the accountant, with how many of its
questions are answered (`reports/year-end.ts`, `yearEndTodo`), once that year is over: from the day after it ends, or
after `endedOn` when the business stopped inside it (core's `yearEndAsksOn`, `yearEndYearsAsked`). A checklist opens on
the first day of its fiscal year's last three months (core's `yearEndWindow`), or the day after `endedOn` when that
comes first (`yearEndOpensOn`), and stays until the owner hands it over, however many years roll over
(`yearEndYearsOpen`): back to the fiscal year before the one the business came into Whombat in (its `created_at`, on
the box's day), and every older year the owner saved answers for (a stored checklist without answers counts as nothing
saved, `yearEndHasAnswers`, as in Settings), never before the books' first and never past the fiscal year holding
`endedOn` (`yearEndAfterBusiness`, none when `endedOn < startDate`), at most the newest ten (`YEAR_END_OPEN_MAX`). The rows carry counts only, and the box's
today comes from its clock in the burrow's time zone. Bank lines dated strictly after `endedOn` (`lineAfterBusinessEnd`)
are skipped by matching, To do, status counts and 14-day waiting reminders, and so are the questions and drafts about
them in To do, the Inbox's groups and status counts (`notAboutLineAfterBusinessEnd`; the rows stay and come back when
`endedOn` is cleared or moved past them), while ledger bookings on later days remain allowed so final VAT or corporate
tax returns can still settle.

**The overview** (`finance.overview`, `overview.ts`) gives each business's figures, by name, on the box's today:

- the result from the fiscal year's start (or the books' first day, when later) to today (capped at `endedOn` once
  stopped, or €0 when stopped before `startDate`), from the trial balance's
  revenue and expenses, and last year's over the same days when the books go back that far, plus (from minor 40)
  `waitingPayments` (unbooked `new` bank lines + uncleared suspense answer entries) and `beforeCorporateTax` (true for
  BVs without a posted entry on `9000` in the fiscal year);
- for books in euros, the VAT of the current period (rubric 5g), its due day (the period's row from
  `loadBusinessDeadlines`, so an owner-entered notice date wins over the standard VAT date and the cadence and filing
  in force for the period decide whether it has one), how many lines wait
  to be placed, and (from minor 40) `incomingWaiting` and `incomingOtherAnswers` counts (excluding own-IBAN transfers) —
  omitted (`vat: null`) for `kor` and `exempt` businesses, once stopped past the final period with no open VAT return
  (a return is done when its deadline is marked done or the return is marked filed, a live `finance_vat_filings` row;
  the final return, of the period holding `endedOn` by the cadence in force that day, is read as `finalVat` by
  `loadBusinessDeadlines` and keeps the tile, however long past its due day, until then),
  and for `unity` businesses sent without `due` at
  `FINANCE_FORMS_MINOR` (39) and `vat: null` below minor 39;
- the bank: the last statement's closing balance of each bank account in the books' currency, plus the ledger's balance
  of a ledger account no statement covers (a ledger account two bank accounts share counts once, and one that also
  holds an account with a statement adds nothing: that statement holds its money), the earliest statement day,
  the sum of the gaps between statements up to `endedOn` (none when there are no gaps), (from minor 93) how many of
  those accounts have no statement yet (`withoutStatements`), (from minor 109) `fromBooks`, the books' part of that sum
  when there is one, and (from minor 109) `otherCurrencies` for any bank
  accounts kept in another currency than the books' base currency (reporting `accounts: 0` with `otherCurrencies` when a
  business has only foreign bank accounts rather than hiding them or showing €0.00). No bank accounts, no bank figure;
- what is owed to the business and what it owes (open items today, excluding `receipt` items), with how many items and
  parties, plus (from `FINANCE_DEADLINES_MINOR`) `overdueSalesCount` (open receivables less pending drafts via
  `booking/reservations.ts`, both read in one snapshot) and `nextDeadline` (`pickNextDeadline`: reminded dates first, else the earliest upcoming
  open date, or `null`), and (from minor 109) `payableDueSoon` (open purchase invoices due within 30 days, overdue or
  without a due date), `completeUpTo` (`vat-filing/readiness.ts`: the last day through which statements continuously
  cover every account from `startDate`, every payment is explained, none waits on suspense for the accountant or for
  later (`set_aside_payments`, `setAsidePaymentDays`), and no document waits, in the business or still asking “Which
  business?” (`unrouted_documents`: any business's books may miss it until the owner answers), each document by its
  invoice date when that is a real day, else the day it was stored; or the first blocker, statements that simply end
  being `statements_end` on their last day rather than a gap), `periodReadiness` (short accountant checklist for an
  open VAT period due within 30 days; statements and payments checked on the days *Mark as filed* checks
  (`statementDays`: from the books' first day when the business starts within the period), `setAsidePayments` counted
  apart from the unexplained ones, holding `ready` up only when they wait for the owner (no accountant files, so they
  were set aside to decide later), and `unroutedDocuments` holding it up) and `hasEuB2bSales` (whether the business has EU B2B sales or ICP settings);
- from minor 72, what to keep aside for tax (`setAside`, `vat-filing/set-aside.ts`, `vat-filing/keep-aside.ts`), each
  part on its own and never netted against another: each return marked filed by its 5g as filed less what was paid on
  it, with corrections booked after its cut-off as a part of their own (leaving out a purchase that arrived the next
  fiscal year and its reversal, `laterYearEntries`, and less what a later return took in, `included_corrections`);
  each period not filed yet by its own VAT on the VAT accounts (from the day the owner ended KOR, not the KOR days
  before it, `korDaysBeforeEnd`) plus what the settlements standing today moved for it
  (the days a return marked filed holds go to that return first, whatever the cadence now; a settlement and its
  reversal stay with the period it settled; one dated after today doesn't count yet; under the cash scheme a sales
  invoice's VAT and its credit notes' count in the period of each payment by the share it paid, and nowhere while
  unpaid, `cashSalesVat`); the balance from before the books with its settlements; and payments the *VAT* answer
  tagged with a period, for that period; one whose reference named an additional assessment pays what a filed return
  still lacks first and then its correction, and for a period not filed (or before the books) its own VAT. What `vat_settlement` holds beyond those pays what is owed, or takes off what is due back.
  A part that is VAT to get back is named as `vatRefund` and never taken off. Books not in euros or in a fiscal unity
  have no VAT part, and when the VAT can't be read (past what Whombat counts to the cent) it is left out while the
  assessments still show. Then each provisional assessment the owner entered, less what was paid on it: a BV enters
  corporate tax per fiscal year, paid read from posted *Corporate tax* answers for that year; an eenmanszaak enters
  income tax per calendar year with what it paid (`finance_tax_assessments`, `finance.taxAssessments`,
  `finance.taxAssessmentSet`, owner only). Only the business's current kind counts and is listed: one entered under
  the other legal form stays saved and stops counting. The editor lists every year with a saved assessment beside the
  three around today. From minor 109, when no provisional tax bill is entered for the current year on euro books with
  positive profit, `setAside.estimate` adds a labelled rough tax estimate (`estimateTax` in
  `@whombat/core/finance/money-picture.ts`: Dutch VPB 19 %/25.8 % less booked VPB payments for a BV while
  `beforeCorporateTax` isn't false, or a rough 30 % IB estimate for an eenmanszaak).

**A document's payment** (`finance.dossiersGet`'s `payment`, `booking/payment.ts`): the bank line a proposal of a
proposed or booked line settles on the document's item (from its live draft or unreversed posting in this business, or
`dossierItemRef`), with that proposal; else a `new` bank line without a draft that does not name another of the
business's own bank accounts (`ownBankAccounts`) and is the document's one fit (as To do relates them), with no
proposal; else none.

**A booked document's money** (`finance.dossiersGet`'s `item`, from minor 114, `booking/dossier-item.ts`): for a booked
purchase invoice, receipt or sales invoice whose own unreversed booking opened an item on its receivables or payables
account, the item's side, what is still open after the payments waiting as drafts (`paymentDrafted` when one waits),
and once nothing is open the day its newest settling booking paid it and how (`paid`: a bank line's day the money went,
a card payment by its card's day; own money or cash by the answer's memorial; else `other`). While the item asks how it
was paid, `ask` is To do's question for it, read as To do reads it among every waiting item of the business, and `pair`
the one press To do offers when the payment it points to fits only that item. A document not booked, another kind, or
one whose booking opened no item has none; an older app gets none.

## Reports

`reports/` reads the journal of one administration. Balances are signed, debit positive.

- **Trial balance** (`balances.ts`): each account's opening, debits, credits and closing for a span within one fiscal
  year; a span across a year's start is refused (`bad_request`). Revenue and expense accounts start each fiscal year
  at zero; earlier years' result is added to the retained earnings account's opening, and while no account has that
  role and there is such a result the trial balance is refused (`no_retained_earnings`). Sums come from Postgres as
  numerics and become numbers only while they hold every cent; past that a report is refused (`too_large`). Its sums
  and the accounts they are shown under are read in one snapshot (`inSnapshot`: a repeatable-read, read-only
  transaction on the pool, or the caller's own transaction), so a chart change while it reads shows in all of it or
  in none.
- **General ledger**: one account's lines in date and entry order with the balance after each, a page at a time
  (cursor `date|number|line`). A revenue or expense account's balance starts again at zero on each fiscal year's first
  day, as in the trial balance, so a ledger or its file across a year's start never carries last year's result. Each
  row names its document, dossier and bank line. A page's account, opening, the sum before its cursor, its lines and
  their dossiers are read in one snapshot.
- **Open items**: what is open on a day per `item_ref` and side, with the invoice's number, kind and date
  (`documentKind`, `documentDate`, sent from session minor 36), due date (from its dossier's fields, or for an item an
  opening import brought, the opening in force's date), original amount
  (reversals come off it; for an item an opening import brought, what the opening imports posted on it and what
  reversals of those entries undid, so a later file's correction, or reversing it, changes it and is never read as
  paid), dossier, and how many distinct opening-direction documents share the item (`documentCount`). Each item's
  details and entry date come from its winning active line as of the query day (reversals and entries reversed by that
  day left out), ranked by document in the opening direction, then an opening entry's line in the opening direction (an
  imported invoice keeps its identity when a credit note on it is booked later), then any document, then opening
  direction, then earliest line. Sums
  are exact or refused (`too_large`). A page at a time, in day, item and side order compared code unit by code unit
  (cursor `date|side|item`), so the same item open on both sides is never lost at a page's edge. Receipt items stay
  apart from unpaid bills: Reports' open items lists them under “Receipts without a payment yet”, the open-items CSV
  places them in their own section and shows numberless documents by kind and date without `~` keys, and the
  assistant's `finance_report` (`open_items`) adds a note when receipt items are present.
- **VAT return** (`vat.ts`), for books kept in euros only: in another base currency it, the comparison and their
  exports are refused (`vat_not_eur`). Every line of the period counted by core's Dutch rules (`vat-nl.ts`), except
  opening entries an import posted (and their reversals) and lines on the VAT accounts marked `none` (a settlement with
  the tax office, a transfer between the VAT accounts), which carry VAT an earlier return counted; an entry merely
  labelled `opening` counts. A line whose VAT code doesn't fit where it stands (core's `vatLineMisfits`, as posting
  checks it) is listed to review and counts nowhere. An entry at 21% or 9% whose VAT isn't that rate of what it is on
  (core's `dutchVatMisfits`: a sale as posting checks it, and a purchase's input VAT against its base, input VAT without
  a code counted with it) counts as booked and is listed as `vat_mismatch`, its first base line; only entries that
  don't fit by their own lines have their invoice's lines read (`entryInvoiceLines`). A reversal and the entry it undoes
  cancel each other out, and neither is listed, to review or as a mismatch, only when the return holds both (`reversalPairs`); a return that holds
  one of them judges it on its own, a reversal measured by the invoice of the entry it undoes, whose lines it copies.
  Lines are read in the journal's order, so the list follows it. An account a bank account books on is the bank, whatever role the
  chart gives it: its lines count nowhere, and one with a VAT code is listed to review. Settings change which accounts
  are the bank only while the return reads none of their lines, so a mapping never changes a return already counted.
  A base is always the line's booked amount, never the VAT base the line names. The return is read in one
  snapshot. Cents are added per
  rubric, then shown in whole euros: what is owed rounded down, what is claimed back rounded up, and 5a adds the rounded
  rubrics; sums past what a number holds to the cent are refused (`too_large`). Each rubric carries a coverage note: `computed`, `partial` (1d, 3a, 4a) or `not_covered` (3c, 5d to 5f). A
  line Whombat can't place is listed to review and counts nowhere: 500 at a time in the journal's order, with how many
  there are in all (`toReviewCount`) and a cursor to the rest (`toReviewNext`, `date|number|line`); the figures are the
  same on every page. The return is `closed` when every month of the period is. From minor 40 it also carries
  `incomingWaiting` and `incomingOtherAnswers` (incoming bank lines waiting or answered outside sales invoices, excluding
  own-IBAN transfers), and from minor 108 `vatGuesses`: how many bookings dated in the period still wait on the suspense
  account as of its last day with a VAT code on their suspense line (`vatGuessCount`), VAT taken from the document while
  the account is the accountant's to choose (*To sort out with my accountant*, or Whombat's draft that didn't know it).
- **For your accountant** (`finance.reportsAccountant`, `reports/accountant.ts` and `accountant-checks.ts`, gated on
  `FINANCE_ANSWERS_MINOR` 40): lists every item in the chosen date range that needs the accountant's attention, in one
  snapshot — uncleared `for_accountant` / `decide_later` suspense payments and unpaired clearing memorials (with
  `suspenseZeroHint` when suspense nets to zero), tax (`vat`, `vpb`), payroll rounding/anomalies, current-account and
  private (`money_to_you`, `money_from_you`) movements on non-bank lines of entries posted from a bank line (preferring
  an assigned private role over code `0700` — `0700` counts as `current_account` only on `nl_small_business` when
  unroled or when carrying `current_account` — and taking role-classified direction from the private line's debit or
  credit (`debit > credit` → `to_you`, else `from_you`), keeping debit and credit as booked), VPB debit balances,
  balances on BV accounts (`0500` and `1800` on `nl_small_business`, `0700` on `nl_small_business` or holding
  `current_account`) and any eligible posting activity on `9000` on `nl_small_business` (with its net amount beside it,
  even when netting to zero, excluding reversal pairs and imported opening balances) in an eenmanszaak
  (`bv_account_on_eenmanszaak`), non-bank `transit` entries since B's day (earliest
  `transit` role placement in `finance_admin_changes`, else `c1_answers`), uncovered ignored own transfers, closed-month
  or stale foreign `new` lines, posted answers whose matching invoice was booked later, statement gaps and (from minor
  62, `receipt_check`) posted receipts whose typed facts leave a case to the accountant, and (from minor 67) every pair
  the double check finds by the cost booking's day (`possibly_same_purchase`, with `partyMatch`): each hold while
  either side is a draft (`held`), each same-party pair booked on both sides without *Different purchase* for those
  facts, and a posted cost booking that a booked document matches by amount alone (`partiesDiffer` when the parties are
  known to differ, so the note says another supplier was paid only then); and each payment booked as a cost without a
  receipt (`cost_answer`), found by its origin whatever the owner made of it, with every line of its posting but the
  bank's (a split across costs, part of it on a loan; a CSV row each), `edited` unless posted at its first version,
  never edited (a VAT correction after posting counts as changed). Posted entries are classified by
  their first-version `origin` when posted unedited and otherwise by account role; payment references are masked to the
  last four digits, and normal invoice payments and balanced payroll are omitted. From minor 72 it adds the VAT
  returns' items (`vat-filing/accountant.ts`): a balance on the VAT accounts from before the first period filed (with
  that period), what a filed return's settlement put on suspense (instead of listing it as an unpaired memorial; a
  posted one as its entry holds it while that stands, also after *Not filed after all*, gone once reversed; a draft's
  only while its filing and the draft are live), a filed return that changed since with its correction rule, and
  purchase documents that arrived after their period (with the period of their invoice date and their booking day).
  From minor 107 a supplier's refund booked back on a cost is listed as a `cost_answer` (`supplier_refund`): booked
  without VAT, its credit note's VAT is the accountant's to check. From minor 108 an open suspense item whose suspense
  line carries a VAT code is marked `vatGuess` and the report counts them (`vatGuesses`): its VAT is a guess for the
  accountant to check. Also available as CSV (`accountant`: a note counting the guesses and “VAT is a guess” on each
  such row) and through the assistant's `finance_report` (`kind: 'accountant'`). The VAT return's CSV, in Reports and
  in the package, carries a `vat guesses` row with the same count when there are any.
- **Year-end checklist** (`finance.yearEnd`, `finance.yearEndSave`, `reports/year-end.ts`, `commands/year-end.ts`, gated
  on `FINANCE_YEAR_END_MINOR` 48): the facts an accountant asks once a year, stored per business and fiscal year in
  `finance_year_ends` and shown above the list for your accountant. The questions follow the confirmed legal form (core's
  `YEAR_END_TOPICS`): every form is asked about the car (none, the business's with private kilometres and a trip log, or
  their own with business kilometres), a room at home (and whether it has its own entrance and toilet) and purchases of
  €450 or more that last longer than a year (without the VAT the business can reclaim, so with it under the KOR or for
  exempt work); an eenmanszaak or other form also about hours and whether the business
  took more time than other work; a BV also about the director's gross salary, a dividend (its day, amount and whether
  its return was filed) and whether a written loan agreement covers the current account. An unconfirmed form gets only
  the questions every form gets. Each answer is optional; follow-ups are kept only under the answer that asks them
  (`cleanYearEndAnswers`), and a free note goes with every form. For a BV the read adds the current account from the
  posted journal (the account with role `current_account`, `yearEndCurrentAccount`), entry by entry in posting order
  (date, an opening balance before anything else on its day, then entry number), with a reversed entry and its reversal both left out as on the list for your accountant:
  the most owed each way after any entry of the fiscal year (opening balance included), and the balance at the end of
  the 31 December inside the fiscal year once that day has ended on the box (`final`), else the balance so far on the
  box's today (`balanceOn`; until the year's last day only entries to today count, `yearEndMeasure`), and none at all
  (`balance` null, never zero) when that day comes before the books' first day (`balanceKnown`). In euros, that
  gives two notes (`yearEndNotes`): the account above `CURRENT_ACCOUNT_INTEREST_NOTE_CENTS` (€17,500) either way at
  any time of the year so far, and, once 31 December has ended, owing the BV more than that year's standard
  excessive-borrowing limit on that day (from 2023, `currentAccountLimitForYear`). When the chart has no
  current-account account, or the books start after that 31 December, a BV's checklist asks instead how the account stood on 31 December (`currentAccountEnd`:
  owed the BV, owed by the BV, nothing) and how much (`currentAccountEndAmount`), only once that day has ended on the
  box (`december31Ended`; a save giving either before then is refused, and the CSV has no row for it), and that
  figure gives the same notes. The notes only prompt the question: the limit counts every debt to all the owner's and their
  partner's BVs together, not netted, less a home loan (one from 2023 on only with a mortgage right), so one
  business's figure can't decide it. No tax is computed. The read lists, newest first and in one snapshot, the open
  checklists not yet handed over and those whose last quarter Reports' period reaches into (`yearEndInRange`, never
  for a period turned round), handed over or not, each with the day it was handed over in the burrow's time zone
  (`handedOverOn`), and the questions with answers still stored from another legal form the business had
  (`otherFormTopics`, `yearEndOtherFormTopics`; left out when none). A save carries the fields to change (null clears
  one, unknown fields are refused), the version read (0 before the first save), and the legal form, currency and fiscal
  year's first day the owner saw (`expectedFormKind`, `expectedCurrency`, `expectedFrom`); another version, form,
  currency or first day is refused as `stale` with the checklist as it is, before anything else is checked, so a year
  moved in Settings answers with its new days. It may mark the checklist handed to the accountant or not yet
  (`handed_over_at`). A stored checklist counts as saved only with answers in it or a handover (`yearEndHasAnswers`).
  Only the legal form's own fields are taken from a save; stored answers outside them (another form's, a newer app's)
  stay exactly as they were (`mergeYearEndAnswers`), unless the save clears another form's (`clearOtherForms`; a newer
  app's always stay). The dividend's day is checked on the answers as they will be stored, so one left under a *No*
  is dropped, and one that isn't a calendar day inside the fiscal year is refused (`yearEndDividendDayWrong`,
  `bad_request`). A year not yet open is refused with the day it opens, a year before the books' first fiscal year with
  the books' first day (`bad_request`). Both ops refuse an app below `FINANCE_YEAR_END_MINOR`
  (`unavailable`). The command is the owner's only, with no assistant form, and the assistant's `finance_report`
  doesn't carry the checklist. Reports lists a year from the day it opens, before To do asks for it, so the owner can
  start early.
- **Comparison** (`comparison.ts`): per VAT rubric, Whombat's return against the accountant's
  (`finance_reference_vat`), each column the rubric has on its own row (`column`), in whole euros (in cents when the
  accountant's figure has cents). A rubric's main column (its VAT where it has one, else its base) is keyed by the
  rubric; the base beside a VAT column is keyed `<rubric>.base`. A column the accountant's figures leave out (a return
  of the VAT only, a blank cell) isn't compared. Per account, the balance at the period's last day against the
  accountant's (`finance_reference_balances`); an account one side lacks counts as zero there. A row's difference is
  exact or refused (`too_large`). An explained row carries the owner's explanation and when it was given; a row whose
  figure the accountant's leave out is `no_reference`, not compared. Beside the rows, how many lines the books' return
  still waits on (`vatToReview`): while any stay, its figures can still change. And for each side, the import that
  stored all of the period's figures there, with its file and when (`sources`): none for figures typed in, or stored by
  more than one import, so a preview or another period's import is never named.
  An audit file of the accountant's balances replaces the months it covers in chunks, the first clearing them. While
  one that covers the period's last day runs, or stopped or failed with rows of its own written, and no other import's
  rows are on that day (they would have come after its first chunk cleared the month), the comparison waits: `waiting`
  names the import and whether it runs or failed, there are no rows, and its CSV is one line saying so. It ends when
  the import runs to the end, or another export that covers the month replaces it there. Whether it waits and the
  figures are read in one snapshot: a repeatable-read transaction on the pool, or the command's own under the burrow's
  lock.

**Differences** are kept in `finance_differences` until the owner explains them. Reading the comparison records them
first when something changed (`finance_track_differences`):

- a new difference is added as open;
- an explained one whose amounts changed opens again, its explanation kept to read;
- an open one that went away is removed.

While the comparison waits, the differences stay as they are and explaining one is refused as `stale`.
`finance.differencesExplain` carries the amounts the owner saw; when the figures moved since, it is refused as `stale`
with the difference as it is now. `finance.referenceSetVat` replaces the accountant's return for a period as typed.

**CSV** (`csv.ts`): the journal, one account's ledger, the trial balance, profit and loss (each revenue and expense
account, then the totals and the result), open items, the VAT return (including a `vat filing` row with its note when
`vatFiling` is set or `vatCashScheme` is on, keeping the 7-column header; in a KOR or exempt period that deducts input
VAT the note says so, as `finance_report` (`vat`) does), the ICP listing (`icp`), the quarterly EU-KOR turnover report
(`eu_kor`), the comparison, and the list for your accountant (`accountant`, with masked tax references, followed, for an app from `FINANCE_YEAR_END_MINOR` on, by a
`year end` row per answer, figure and note of each checklist the report shows for the period, its fiscal year in the
period column, and the day it went to the accountant in the burrow's time zone).
Column names are English, amounts are decimals with a point, dates are `YYYY-MM-DD`, and formulas are neutralised. A
file is whole or refused: everything in it is read in one snapshot, a ledger is read page after page (10,000 lines a
page) to its end, the VAT return holds every line it waits on (`vatReturnWhole`), and a journal, ledger or list to
review with more than 250,000 lines is refused (`too_large`) rather than cut off.

**Period package** (`finance.exportsPackage`, `reports/package.ts`, `package-originals.ts`, `zip-stream.ts`,
`exif-strip.ts`, `heif-strip.ts`): one ZIP per quarter (`YYYY-Q[1-4]`) or fiscal year (`YYYY`) for the accountant. It is
the owner's only (`financeOwner` in `financeRoute`), with no accountant login and no assistant tool (`finance_report`
stays lists only), and the route refuses a session below `FINANCE_PERIOD_PACKAGE_MINOR` (`unavailable`, `update_app`).
It streams through `RawStream` as a session export stream without holding the archive in memory: Finance switched off
cuts it mid-stream with `STREAM_RESET.forbidden`, and the app's cancel (the stream's reset) aborts both photo passes
and destroys the ZIP deflater so no further original is opened. One short repeatable-read snapshot reads the business,
the chart, the reports' figures, the last entry number, Compare's differences and the list of originals; the
transaction closes before the first byte goes out.

Every file covers the package's dates (`packagePeriodBounds`). VAT runs by calendar, so a fiscal year that doesn't
start in January gets the VAT returns and comparisons of its own quarters (its months when the business files monthly
or the year doesn't start on a quarter), each named after its period (`reports/vat-2027-Q3.csv`); a quarter or a
January year has one `vat.csv` and one `comparison.csv`. From minor 109 a year asked for with `vatYear` is the calendar
year a yearly VAT return counts, January to December, with that return's `vat.csv` and its trial balance in two spans
where the fiscal year starts inside it. The ZIP holds:

- `reports/`: `profit-loss.csv`, `trial-balance.csv` (in two spans when a quarter crosses the fiscal year's start),
  `journal.csv` streamed in pages of 1,000 lines up to the snapshot's last entry number, `open-items.csv`, and for euro
  books the VAT returns and comparisons (otherwise left out as `vat_not_eur`), each VAT return's `vat filing` row
  saying what the CSV export says: the dated VAT scheme over its own period, not today's filing. The ledger CSVs aren't
  in it: the journal holds every line with its account;
- `accountant/`: `for-your-accountant.csv` (its bank-linked entries found inside the query, never as a list of ids,
  and its open items' documents looked up as one array, like `reports/open-items.csv`'s items) and `differences.csv`,
  the differences inside the package as Compare shows them now (`comparisonView`, read without writing): reference
  balances and waiting imports trigger a comparison only at Compare's cadence (for an annual filer, the periods its
  fiscal year's package uses, so a quarter lists no balance the year wouldn't), stored differences and VAT figures count
  for every covered period, and account or waiting rows appear at most once per closing date (`waitingPeriods` in the
  manifest). An account's difference is matched by its closing day and account, whatever period Compare stored it under:
  the explanation whose own saved figures are today's wins, and the balance reads explained in both CSVs even when
  Compare reopened it while the figures were away; an earlier one keeps its own. So a cadence change, a quarter and the
  year's `reports/comparison.csv` agree with `differences.csv`. When an explanation is written, a trigger on
  `finance_differences` copies the row's figures into `explained_ours` and `explained_theirs` (whichever release writes
  it; Compare's refreshes leave them), so an explanation given before the figures moved reports the figures it was given
  for; and, when there are any, `missing-invoices.csv`: the period's payments to suppliers that send invoices with none
  yet, said to have none or set aside on suspense, with their days waiting (`readPackageMissingInvoices`);
- `originals/`: the business's originals for the period in Files' folders (`purchases`, `sales`, `receipts`, `other`,
  `imports`, placed by `shelf.ts`, without a duplicate's copy or mail put aside), every document the period's journal
  cites, and the statements and imports of the period, plus `originals/evidence.csv` linking each file to its dossiers,
  entries, imports and statements (capping long list cells at 200 items / 16,000 characters and pointing to
  `manifest.json` for the rest). The queries are bounded by the business and the dates, never by a list of ids.
  The same bytes stored for two businesses are one archive document; the package selects undated dossiers and fills
  names, receipt times and sources only from this business's own sources, falling back to a neutral name, null
  `firstSource`/`receivedAt` and this business's own link date where only its dossier or booking links the file. Each
  original is checked against its archived length on disk and opened before its entry starts, and its raw byte count is
  verified before the entry completes: one missing on disk (`missing_file`) or truncated/unreadable (`unreadable`) is
  left out with a localized reason (EN/NL), and a short read after an entry starts cuts the stream. Each read listens
  for the cancel only while it waits, so no part of an original stays in memory once it is written. A file's name is
  cut on whole characters so each path segment, with its date, collision suffix and extension, fits in 255 UTF-8
  bytes. A photo's copy (JPEG, PNG, WebP, HEIC, AVIF, recognised by its first bytes) keeps only allow-listed boxes,
  chunks, items, item properties and versions, losing EXIF, XMP, comments, a JPEG's JFXX thumbnail and other metadata
  without re-encoding while keeping its colour profile and its EXIF Orientation. A HEIF keeps every byte in place, with
  zeros over its Exif and XMP items, the contents of its padding and vendor boxes, every image byte no kept image
  reads, and its items' and handler's names (same length; an XMP item keeps its content type); its item references
  and groups pass only when they hold nothing but ids. Any photo, unlisted ISO-BMFF `ftyp`, TIFF-based raw, corrupt
  WebP or HEIF holding an image of another format, an unknown property or text beside its ids that Whombat can't make
  a clean copy of is left out (`photo_metadata`). The archive's original stays byte for byte;
- `icp/` (from `FINANCE_ICP_MINOR`, `icpPackageSection` in `reports/icp-package.ts`): the Opgaaf ICP files of the
  filings the package's quarters go in, chosen per quarter the same way in a quarter and a year package (a quarter that
  is one filing is its own file, a quarter inside a yearly filing goes in the year's file, a quarter filed per month or
  split as goods pass €50,000 gives one file per month, each naming its filing), each report read once and only periods
  with supplies written (`icp/icp.csv` when the one file is the package's own period, else `icp/icp-<period>.csv`); and
  the EU-KOR quarterly report of every calendar quarter the package touches in which EU-KOR applied, each quarter in
  full with its own dates in the manifest when a broken fiscal year cuts it (`icp/eu-kor.csv`, or
  `icp/eu-kor-<quarter>.csv` for more than one). Books not kept in euros record a `vat_not_eur` omission; euro books
  without EU supplies get a section note;
- `manifest.json`, written last: every file's size, SHA-256, dates and source (and a photo's `originalSha256` and
  `exifStripped`), what was left out and why (in the box's language, EN or NL, like the sections' notes), and the
  `vat_filing` section (`PeriodPackageSection`, `vat-filing/package.ts`): each return inside the package's dates marked
  filed as `vat-filing/<period>.json` (its figures as filed, the cut-off, the settlement, the payment and a correction)
  and `vat-filing/filed-returns.csv`, or a note in the package's language that none is.

Every entry is DEFLATE with a data descriptor (level 0 for files already compressed, never STORE with a descriptor, so
streaming readers such as Java's `ZipInputStream` read it), an entry that may reach 4 GiB carries the ZIP64 extra in
its local header, the central directory switches to ZIP64 when it needs it, the times are the box's time zone, aborting
destroys the deflater and throws before writing any descriptor or central directory, and the output leaves in pieces
the size of one session data frame.

**VAT return: filed, settled, paid** (`finance.vatFiling`, `finance.vatFile`, `finance.vatFilingUndo`, `vat-filing/`,
core's `finance/vat-filing.ts`; from `FINANCE_VAT_FILED_MINOR` 72, owner only, no assistant tool). Whombat files
nothing: *Filed* records that the owner or the accountant filed the return. The rules come from the tax office's own
pages, read on the day core's `VAT_FILING_FACTS_READ_ON` names.

- Which returns: an ended period of the cadence the business had on its days (`cadence.ts`'s `vatCadence`, reading the
  settings' history as the deadlines do, `deadlines.ts`'s `vatCadenceOnDay`: a change counts from the first filing
  period that starts on or after its day; the gate, the settlements, the arrival rule, *Keep aside* and the choices all
  read it), on or after the books'
  first day, in books kept in euros, under the standard scheme on every day of the period (a switch to or from KOR
  inside it leaves it out, and so does End KOR's kept day, `kor_ended_on`, also when no KOR day was left before it)
  and outside a fiscal unity, sharing no day with a return marked filed for another period,
  nor with a settlement standing in the books for another period (`settled_undone`, `facts.ts`'s `settledPeriods`:
  the posted draft of a return marked not filed after all, or a settlement by hand stored with its period, filed or
  not: reverse that settlement first). Under the cash scheme (`vatCashScheme`) there is none: a return made on payments can't be settled from
  these books, and the accountant does it. A return already marked filed stays in view, with its payment and *Not
  filed after all*, whatever changed since, its scheme included; the view's `periods` (`vatPeriodsBack`) offer every
  period marked filed and every period the cadence of its days gives, which Reports' picker shows.
- What waits (`blocks`): statements for every bank account and every day of the period the business kept books on:
  from its `startDate` when it started within the period, up to `endedOn` when it stopped within it (`statementDays`,
  `coverage.ts`, the same days the period's checklist reads), documents not
  booked yet whose booking day falls in the period (`documents.ts`: their draft's day, or the rule's when they have
  none or the draft waits on the day they arrived: the invoice date, the day a late purchase arrived, the arrival of
  one without an invoice date; not booked, a duplicate, not an invoice, set aside or private; one whose arrival the
  owner still gives counts while its days may fall in the period; one dated before the business's `startDate` never
  counts, also with a draft someone made, as it can't be booked in these books), lines the return waits on, and the accounts the
  settlement needs. Statements cover days as the Bank tab orders them (`bank/order.ts`): overlapping or nested
  statements together, by the bank's times and then balances; two of one day whose times show one ending before the
  other starts follow each other and must meet by balance, also on the period's first and last day; days between two are quiet when the second opens at the
  first's closing balance; days before the first are known when it opens at zero, after the last when the account was
  left at zero before the period. An account with no statement up to the period's end, none at all, or none from the
  period's start is `confirmable` (the words say so): the owner imports one or confirms it had no movement, which the
  filing keeps (`quietAccounts`) up to the last day its statements cover, at most the period's own last day (its stop
  day, once stopped within it). The bank
  link's days count as an imported statement's (`linkSpans`, read by `facts.ts`'s `bankStatementSpans`): its stored
  statements hold the days with lines, and the days its account's last settled day (`through`) proves, from the day
  after the day it started from or from its last statement, count as days without movement; the days after it stay
  open. A VAT payment the link brings in is a bank line like any other: its reference is read and it is answered and
  paid the same way.
- What it shows beside that: every box Whombat counts only in part (`checkYourself`, also when the books have nothing
  in it), how many items For your accountant holds for the period, each VAT account's balance from before the first
  period filed (an imported opening, whatever its date, or lines dated before it, less a settlement by hand counted
  for it), and the settlements by hand it counted.
- The settlement (`vatSettlementPlan`), from the period's posted lines: each VAT account (`vat_payable`,
  `vat_receivable`, `vat_reverse_charge`) to zero for the period, the 5g as filed on `vat_settlement`, the computed
  whole-euro difference on `rounding` and anything else (boxes filled in by hand, a 5g that differs) on `suspense` for
  the accountant, each on its own line even when they cancel; a missing role is named, never put on suspense. Every
  line is coded `none`, so no return counts it again. What settlements already in the books moved is read first
  (`attribution.ts`), each for one period that it keeps: a filed return's own posted settlement for its period, and a
  settlement by hand (an entry that touches no bank account and isn't an imported opening, with a `none` line on a VAT
  account) weighed once, in journal order, against the books as they stood when it was booked (entries numbered
  before it, and for a period marked filed no further than its cut-off), the period it counts for then stored with it
  (`finance_vat_settled_periods`), or at the latest when a return is marked filed or not filed after all or the cadence
  changes (`storeSettledPeriods`, under the write lock, before the change), so a later correction, a change of cadence
  or *Not filed after all* never moves it. Dated up to the due date of the period
  before its own, it counts for that period when it takes exactly what that period still had unsettled off each VAT
  account it touches; else for the balance from before the books (`BEFORE_BOOKS`) when it takes exactly what is left
  of that; else for the period it is dated in. A reversed one counts for no period. Filing again, or a nil return
  after a settlement by hand, drafts nothing. It is dated on the
  period's last day, or the first day of the first open month after it when that month is closed: *Filed* doesn't
  wait for the months to be closed, and closing them stays the owner's act.
- *Filed* (`finance.vatFile`) takes the day it was filed (after the period, not after today), who filed it, the 5g as
  filed in whole euros (or none), the boxes filled in by hand (3c, 5d to 5f) and the quiet accounts confirmed, with the
  `figuresKey` of the figures it showed: figures that moved since are refused as `stale`, something still waiting or a
  missing role as `not_ready`, and so is a period already filed. The dialog (`VatFilingMark.tsx`) keeps the reading
  it opened with: when the books change meanwhile it says so and shows the new figures before the owner confirms
  again. Amounts are read as the page writes them (core's `parseAmount`), and a 5g that differs from the books says
  what goes on suspense. It keeps the filing in `finance_vat_filings` (the rubrics and computed 5g frozen, the boxes
  filled in by hand, the journal's last entry number as its cut-off) and drafts the settlement as a `memorial` made by
  rule, for the owner to approve. Approving it checks again, under the write lock, that it still books what the return
  needs (the planned lines themselves, each account with its debit and credit in any order, rounding and the
  difference on suspense included, no other line, and every line coded `none`) on a day it may be booked on, the day
  checked on its own, and that no settlement counted for another period covers its days (`vat_settled_elsewhere`,
  for which no new draft is made either): an edit that keeps that,
  such as another open day, is approved; one that breaks it is refused as `not_ready` with the rule it breaks
  (`vat_settlement_codes`, `_amounts`, `_day`), which the web names. After an entry is posted, reversed or corrected, or a month closed or opened
  (`refresh.ts`), a waiting draft is drafted again or withdrawn, and a return whose settlement by hand was reversed
  gets a draft again. *Not filed after all* (`finance.vatFilingUndo`) asks first, then withdraws the filing and
  supersedes its settlement while that is a draft; a posted one stays, and filing again reads it.
- Paid and settled follow the journal in force: what posted *VAT* answers for the period moved on `vat_settlement`,
  less what was reversed, is what was paid (a payment whose reference named an additional assessment pays what the
  return still lacks first and only the rest its correction, `assessmentPaysReturn`: the answer keeps only `vatFor`
  on its origin, never the reference) (`open`, `part`, `paid` within €1, `nothing` to pay, or `unknown` without
  a 5g as filed). A filed return is `settled` when the books need no settlement for its frozen figures (a later
  correction doesn't unsettle it, a reversed settlement does) and it is paid; a reversed settlement shows as
  `reversed`, not rejected. A VAT answer for a filed period is matched to the 5g as filed. The answer's periods
  (`finance.bankAnswers`) are the same `periods` as the view's, and a payment reference names its period when that
  period was marked filed or is of the cadence its days had.
- After filing: when entries after the cut-off change the return, the change in 5g gets its rule (`vatCorrection`): up
  to €1,000 either way in the next return, above that a correction (suppletie) within eight weeks of the day the
  change was found, and none after the fifth year after the period. That day is when the first entry that changes the
  filed figures (any box) was booked after filing, stored with the filing while the live figures differ from the
  filed ones and cleared when they match again; a VAT code corrected on a posted line is read once, after its reversal
  and its copy; a purchase that arrived in a later fiscal year, booked after filing, is left out
  (`documents.ts`'s `laterYearEntries`); without one no deadline is shown. A correction that adds VAT is paid
  once the additional assessment comes. When marking a return *Filed* with a 5g, the dialog lists earlier returns'
  untaken corrections up to €1,000 found on or before the filing date (`eligibleCorrections`) so the owner ticks which
  ones went into this return (`includedCorrectionPeriods`, saved as `included_corrections` in cents), so *Keep aside*
  counts them once; older apps that omit the field take in every eligible correction found on or before the filing date.
- Late purchases (`arrival.ts`, `late.ts`, core's `documentArrival`): a purchase invoice or credit note that arrived
  after its invoice-date period ended is booked on the day it arrived, whether or not that period is marked filed (the
  first open month's first day when that month is closed), so its input VAT goes in the return of the period it
  arrived in; one that arrived in a later fiscal year keeps its invoice date, so its cost stays in its year, and is
  listed for the accountant (`nextYear` on the late list: the accountant places its VAT). A late one is drafted by the
  VAT scheme of the day it books on (`buildDossierDraft`): arriving under KOR or an exemption, its VAT is a cost; a
  change of scheme drafts an untouched one again when its invoice date or its booking day moved between a standard
  and a KOR or exempt day (`redraftForSchemeChange`). The day it arrived is the owner's (`finance.dossierArrivalSet`, `arrived_on`), else the
  mailbox's own date for a mail when it isn't after the first day Whombat had the document (stored earlier from a mail
  whose own date isn't known yet, or uploaded earlier, it had come in by then: it waits for the lookup, or asks), else
  the day Whombat stored it; an upload or photo stored only after its period asks
  the owner (`finance.dossierArrival`'s `ask`, the stored day filled in) and is drafted on the day the rule gives for
  that day (`bookingDayOf`'s `draftDay`). That draft waits (`arrivalWait`): from minor 72 To do holds it in `look`
  with `waitsOn: 'arrival'` (“Say when it arrived”, opening the document) and approval refuses it (`not_ready`,
  `arrival`) until the owner answers, which drafts it again; below minor 72 it books on that day. A mail stored without
  its own date waits for the mailbox's (“Mail intake”, the day stored mail came in): until the round asked, its page
  says Finance is still looking it up and asks nothing, though it offers *Change* so the owner can give the day, which
  wins (`looking_up` from minor 96, `unknown` below), its draft is on its
  invoice date and waits (`lookup`): To do says so with `waitsOn: 'arrival_lookup'` from minor 96 (held in `look`
  below) and approval refuses it at any minor (`not_ready`, `arrival_lookup`), also when its period ends with the
  fiscal year and it books on its invoice date either way (arriving the next year, it goes to the accountant). When the mailbox couldn't say, it asks
  as an upload does, but with no day filled in (an app below minor 96 is offered the stored day, as before) and drafted
  on its invoice date: a later day, which moves its VAT to a later return, comes only from the mailbox's date, an
  upload's stored day or the owner. A draft the rule made
  on a day the rule no longer gives (made before this rule, or before its month was closed) is refused at any minor
  (`arrival_day`), and its page asks the day (`ask`, filled in with the day known) until the owner says it, which dates
  the draft again, or dates it themselves. New words or lines leave the rule's day in charge (`rule_day`, `ruleDated`);
  a day the owner or the assistant picked is theirs. Whombat's untouched draft is only made again when its day becomes
  known (`draftFollowsArrival`), never moved in place, which would make it look touched: one the rule can't make again
  now waits as it is, refused at approval until its day is given (`arrival_day`). A document dated before its
  business's `startDate` keeps its draft as it is: it waits to be set aside, and moving the draft would take it out of
  *Set aside*'s group; so does one sitting untouched in a business that stopped before its day
  (`untouchedInStoppedBusiness`), which routing moves to the right business. Once the document is booked nothing asks: a
  day nobody gave stays
  `unknown` and the late list leaves it out. Nothing asks where the day
  can't move VAT between returns (`datingRules`' `noVatOn`: a day under KOR or exemption, books not in euros; or a
  period ending with the fiscal year). A till receipt is received on its own day (the next open month's first day
  when its month is closed, as it is drafted): its input VAT counts in the return of that day and, not booked yet, it
  holds up *Filed* for it. One typed only after that return was marked filed reached the books that day: typing keeps
  the day (`arrived_on`, `late.ts`'s `receiptArrival`) and it is booked as a late purchase, drafted by that day's
  scheme and listed with the late purchases, so the filed return stays as filed. A receipt drafted in the next open
  month only because its own is closed keeps its own day's scheme, and a change of scheme drafts an untouched receipt
  again by either day, as a late invoice. A document without an invoice date is dated by its arrival, and a reversed
  posting books it no more. The panel and the accountant's list show the invoice date,
  the arrival and the booking day (or that it is asked). One that arrived in time and is booked after filing keeps
  its invoice date and shows as a correction.

The chart (`finance.accountsList`) answers its accounts and the administration's version from one snapshot, so the
version a change is sent with is the one those accounts were read at.

**Opgaaf ICP** (`finance.reportsIcp`, `@whombat/core/finance/icp.ts`, `vat-id-format.ts`, `reports/icp.ts`,
`IcpReport.tsx`; the tax office's rules read on belastingdienst.nl on 2026-12-04): for euro books, the box 3b lines
(`eu_goods`, `eu_services`) per customer VAT id, goods and services apart. Each line counts in the period of its ICP day
(`icpSupplyDay`): goods on the invoice date, at the latest the 15th of the month after the supply; services on the day
they were supplied (the sales document's `supplyDate`, from UBL's delivery date or the end of its invoice period, shown
and set by the owner on a sales invoice's dossier before it is booked), else on the invoice date, counted in `servicesDatedByInvoice` to check. Lines whose ICP day falls in another period than
their booking are listed (`listedHere`, `listedElsewhere`). A credit nets within its own filing; a credit for a supply in
an earlier filing is a correction of that filing's period (`corrections`, with `correctsFrom` and `correctsTo`). The
report reads lines from four quarters back, and older originals of credits, so the €50,000 history and the corrections
are whole. VAT ids are checked per prefix (`EL` for Greece, `XI` for goods only); a missing, malformed or non-EU id is an
issue with an *Open* link. A row's VAT id is the booked invoice's buyer VAT id, the customer record's only when the
invoice has none, so a later edit of the customer doesn't change a filed row. Box 3b is compared over the same period:
`differenceCents = icpTotalBase + icpCorrectionsBase − box3bBase`, explained by the corrections, `unassignedBase` (the
issues) and `timingBase`.

The cadence (`evaluateIcpCadence`) reads the settings of each quarter on its first day (`icpSettingsFor` in
`dated-settings.ts`, from `finance_admin_changes`), so a change counts from the first quarter that starts on or after
its date: quarterly by default, monthly when chosen or when goods passed €50,000 in the quarter or one of the four
before it (quarterly again after four quarters at or below it). For that €50,000 a correction counts on the day of the
supply it corrects (`icpGoodsCadenceDay`), in the report and the Overview alike. In the quarter goods pass €50,000 a
quarterly filer follows the crossing schedule (in month 1: three months; in month 2: months 1 and 2 together, then month
3; in month 3: the quarter), and a monthly filer keeps its monthly dates. A yearly filing needs the permit and books that
meet its conditions (yearly VAT returns, turnover at most €200,000 without income that isn't a sale, EU supplies at most
€15,000 counted in the year the listing puts them in, read from the months after the year too), and the permit, the
yearly choice and yearly VAT returns holding on every day of the year (`yearlyThroughout`, `vatYearlyThroughout`),
decided once for the year so every period of it reads the same answer; otherwise every quarter of it is filed, and with
the permit the business is told to tell the tax office. The yearly due date is the one entered from the permit, also
when it was entered after the year ended, `null` and asked for while it is empty; a date cleared while the permit stays
on is forgotten, and ending the permit (which clears its date in the same change) keeps it for the years it covered.
`cadence.filings` lists the filings the period's figures go in with their due dates; a period that is exactly one filing
has `periodIsFiling` and `due`, and a month inside a combined filing points to it. The CSV starts with the same filings,
then the rows, corrections, issues, timing lines and the box 3b comparison. An empty period has no date to file by, in
the report and its CSV, unless it is a month inside a larger filing. Without a chosen period the Reports tab opens the
ICP list on the newest filing that is over, by the cadence the box reports for this quarter (else the one before). The
period package's ICP notes are in the box's language (`tServer`).

**VAT limits** (`finance.reportsThresholds`, `@whombat/core/finance/vat-thresholds.ts`, `kor-crossing.ts`,
`threshold-notes.ts`, `reports/thresholds.ts`, `booking/look-kor.ts`, `VatThresholds.tsx`): for euro books, per
calendar year, this year and last (each year's placement reading the year before it), with the dated settings and VAT
schemes of each day. Each revenue line carries what its account holds (`revenueAccountKind` in
`@whombat/core/finance/revenue-accounts.ts`): the owner's choice (`finance_accounts.revenue_kind`, set in Settings →
Accounts or by the assistant: goods, services, digital services, rent, financial or insurance services, not a sale)
first, else the RGS code an import set, else the template's 8100 as made (not a sale) and 8900 as made (can't tell);
any other account holds sales of a kind the books can't tell. An app below `FINANCE_ICP_MINOR` gets no `revenueKind`
and its save keeps the saved one (`savedRevenueKind`). Each revenue line has its own customer: the line's, then the
entry's (a pending draft's alike). A credit or reversal linked to its sale (`creditsEntryId`) is placed where that sale
was.

- **KOR (€20,000):** turnover as the tax office counts it: Dutch sales, 0%, reverse charge, exports, EU goods, and exempt
  rent, financial and insurance services (`exemptCounted`). Other exempt sales, and exempt sales whose kind the books
  can't tell, are listed to check (`exemptToCheck`) and not counted; so is income without VAT on an account that can't
  tell whether it holds sales (`incomeToCheck`, the `sale_check` treatment). Each list names its accounts so the owner
  can say what they hold. Sales taxed in another EU country or outside the EU, private use, income that isn't
  a sale, and sales without VAT on days outside KOR are left out (`noneOnStandardExcluded` holds the last two).
  `korCountedTimeline` orders booked sales and pending sales drafts by date, each placed by the €10,000 rule as it will
  be once booked; pending credits, reversals and drafts whose document is a duplicate or not an invoice are left out, so
  they never make room. The crossing sale is the one that takes the year past €20,000. Live look forecasts with the
  other pending drafts and marks a KOR-day draft of that year that credits a sales account, of any kind (a sales
  invoice, a memorial cash sale, a bank booking), `kor_threshold_crossed` (`crossing`: `this`, `after`, or `later` when
  an earlier-dated draft makes a booked sale the crossing; `taxed` when every sales line has its VAT treatment: a rate,
  reverse charge, 0% or an exemption; a line with no VAT code counts, and a sale the €10,000 places abroad is left out),
  and such a draft with a line without one dated on a standard day after KOR ended (`kor_ended_on`, kept by End KOR even
  when the crossing was on KOR's first day) `kor_ended_no_vat`, unless the €10,000 places that goods or digital sale in
  the customer's country (booked entries plus the draft). An untaxed `this` or `after` and `kor_ended_no_vat` are
  refusals in live look and are never booked. A VAT settlement (lines coded `none` moving VAT off the VAT accounts,
  touching no bank account: the one a filed return drafts, or one by hand, `settlesVat`) is no sale, booked or pending,
  whatever account its rounding is on. A sale is held when either of two counts holds it: booked entries plus the
  one draft, placed by its own place of supply, or booked entries plus the pending drafts dated before it. Book, Book
  all and the assistant's card check again under the write lock (`korReasonsHoldingBook`) and refuse with `needs_look`;
  apps below `FINANCE_ICP_MINOR` see `draft_outdated`, and a taxed crossing reaches them as `vat_sale_in_no_returns`
  only when the draft charges Dutch VAT. A taxed crossing waits in Book all and offers End KOR in the dossier and the
  panel. *End KOR from {date}* (`finance.korEnd`, `commands/kor-end.ts`) checks the crossing again as it stands, ends
  the dated `kor` period the day before and starts standard VAT on that day whatever `vatFiling` says, makes unedited
  rule-made purchase and receipt drafts again with the VAT that can now be claimed back when their invoice day or the
  day they book on moved out of KOR (`redraftForSchemeChange`, `redraftedDrafts`; a late purchase books on the day it
  arrived), and refuses with
  `kor_end_refused` (`reason`: `not_kor`, `later_period`, `crossing_changed`) or `closed_period`.
- **EU-KOR (€100,000):** from the day it applies (never before 1 January 2025 or the books' first day), turnover across
  the EU, the 15-day notice above €100,000, and the quarterly turnover report for each quarter it applied in on any day
  (`appliedQuarters`): the Netherlands and every EU-KOR country, even at €0, each sale in the country where it is taxed
  (sales to private customers abroad stay Dutch until the sale that passes €10,000, or go abroad from the start when
  the business charges the customer's country's VAT); a sale whose place the books can't tell is on the unknown-country
  line. After EU-KOR ends, the quarters it applied in keep their reports, CSVs and package files. The panel picks the
  report's quarter on its own (a yearly filer starts on the latest finished quarter) and the CSV follows it.
- **€10,000 for sales to private customers in other EU countries:** a sale counts by its customer (in another EU country
  without a valid VAT id of it, whatever its VAT code, booked or pending alike) and by what its account holds: only
  goods and digital services count; other services stay Dutch. The sale that passes €10,000 and those after it stay
  abroad when a later credit brings the year back under it (`firstThresholdCrossing`); the counter shows the year's net.
  A sale coded `eu_goods` or `eu_services` without that id and an uncoded one are listed to check (`toCheck`), and one
  on an account that doesn't say what it holds is listed with the account's name and stays Dutch turnover for KOR.
  `distanceSalesForeignVat` (the business charges the customer's country's VAT) and `distanceSalesOptedForeign` (it
  chose that below €10,000, for at least two years) are separate settings: choosing sets the first, and clearing the
  first clears the choice. Sales taxed abroad stay out of the KOR count.

Overview (`overviewThresholdsForAdmins`: one query for the lines and one for the settings history of all businesses;
skipped for stopped businesses past `endedOn`)
shows a calm note near (80%) or past a limit that opens today's period; KOR notes stop once KOR has ended, a note set
off by last year says so, and an ICP goods note says when an earlier quarter set it off. The Inbox item `finance:<adminId>:vat_threshold` is a count without
amounts (FIN-04), dated when the threshold was passed, gone once addressed, and left out for apps below
`FINANCE_ICP_MINOR`, also when it is their only Finance item. Apps below that minor get the reports and the ICP and
EU-KOR CSVs refused (`unavailable`, `update_app`) and the new fields left out; a dossier reaches them without
`fields.supplyDate` and its evidence (`dossierAnswerFor`), also from the dossier routes and a stale edit's `current`,
and their edits keep the saved date. Whombat files nothing (FIN-05).

## The assistant

Starting help from To do with a business or VAT period selected passes `finance` to `chats.start`. Only the
owner in their own Chat with Finance on can start that thread. Its first message carries a structured
`financeScope`. The To do digest, question cards and proposed answers check that selection against live rows
(`assistant/scope.ts`). For a business and period the digest includes the VAT report's readiness checklist.

The assistant gets Finance tools (`packages/core/src/contracts/mcp-finance.ts`, handlers in
`apps/server/src/finance/assistant/tools.ts`) only in the owner's own turns while Finance is on. A turn is the owner's
own (`ownersOwnTurn` in `module.ts`) when:

- the owner started it: they wrote (`dm`), mentioned the assistant in a message of their own (`mention`), asked for
  more (`expand`) or answered its card (`approval_granted`, `approval_declined`); a `retry` counts when the turn it
  tries again (followed back through `retry_of_id`) did;
- it is a chat reply, not a run or a search answer;
- it acts for the owner, nobody else asked it, and it isn't capped;
- its conversation is the owner's private Chat with this assistant: their DM or one of their task chats (`dm`, with the
  owner as its person and this assistant as its agent), which nobody else reads.

Branch rooms and channels, turns a member asked for, outsiders' turns, turns Whombat or the assistant woke by itself (a
schedule, a background job's notice, a finished task), Looks ahead, triage, search answers, update notes, automation
steps and T3 Code reports never get them. `served.ts` leaves them out of the tool list (the `finance` selection,
loaded with `financeServedIn`), every handler checks the turn again, and every command checks it a third time.

| Kind | Tools | What happens |
|---|---|---|
| Read | `finance_overview`, `_dossiers`, `_dossier`, `_document_text`, `_proposals`, `_entries`, `_bank_lines`, `_report`, `_mail_test` | Reads the books through the same reads as the routes (`reads.ts`). Lists are pages of at most 50; a document's text comes a few pages at a time, at most 20,000 characters. A read Finance was switched off during answers `finance_off`. |
| Propose | `finance_set_fields`, `_propose`, `finance_bank_act` with `propose` | Runs the command directly, marked as the assistant's: fields with their source (a page of one of the dossier's own documents), a draft booking of any kind, a draft from a bank line. Nothing is booked. |
| Act | `finance_post`, `_route`, `_dossier_act`, `_bank_act` (ignore, restore), `_reverse`, `_explain_difference`, `_settings` | Asks the owner on a card and answers `pending_approval`. |
| Help with To do | `finance_money_summary`, `finance_todo_digest`, `finance_propose_answers`, `finance_add_document`, `finance_show_question` | Two reads, saving many of To do's answers the owner gave in their own message, a file from the owner's Chat put into Finance, and one of To do's questions shown in the owner's Chat as a card (below). |

`finance_mail_test` runs a mailbox's test run (`assistant/mail-test.ts`, see Mail intake): the mailbox it names, else
the one Finance reads, else the only one there is; the folders Finance reads of it with their businesses, or for one
not added yet its suggested folder (all received mail on Gmail, else the inbox) for every business. One call waits up
to 50 seconds; a run still reading answers how far it got, and a call with its `trialId` waits for the rest.

**Help with To do** (`assistant/money.ts`, `digest.ts`, `answers.ts`, `add-document.ts`, `show-question.ts`; tools in
`packages/core/src/contracts/mcp-finance-help.ts`). The tools' descriptions tell the assistant to talk like a colleague,
in plain words without account numbers, ids or bookkeeping words, and to ask one question at a time. The owner sees no
document in Chat, so each question says what it is about: who the documents are from, what for, how many, their dates
and amounts, and why Whombat thinks what it thinks (“9 bills sent to you at home: 5 from an energy company and 4 from
an internet provider, all paid from your own account. Are they private?”), never a count or a name alone. Reply
buttons it offers (`REPLIES:`) each answer the one question asked, never several.

- `finance_money_summary` reads, per business, the figures Finance's overview shows (`overview.ts`): the bank balance
  with the day of its latest statement, this year's result, this period's VAT, what to keep aside, what is owed both
  ways and how many customer invoices are late, on the box's today in the owner's time zone, as the Overview route reads
  them. `yoursToSpend` is what the owner may spend, from `yoursToSpendOf`; while that answers null the assistant says the
  balance and what to keep aside, never a sum of its own.
- `finance_todo_digest` reads To do itself (`todo.ts`, as the newest app reads it, a page of 50 at a time) and gives
  it by kind as counts with a few samples: ready to book, payments asking what they were for grouped by who was paid
  (card payments by the shop their words name) with every payment's id, suppliers waiting for one choice with the
  suggested one (`ownBooks` on a business whose owner keeps the books, where `for_accountant` is “decide later”),
  each payment group with the answer its words make sure of (`sure`: the answer, and what it is for a payroll part,
  the accountant or an own transfer, `for_accountant: net salary`, `own_transfer: own account`) and, for money out to
  a supplier on Whombat's list, the cost category it usually is (`likely`, core's `likelyCostOf`: `hosting` for a
  domain registrar), a guess for the assistant to ask about, never to save,
  “Which business?” groups, receipts asking how they were paid, setup questions and the next VAT returns. A question
  about documents comes with the documents: each “Which business?” group with its first 8 documents (oldest first:
  supplier, date, total, invoice number, the business whose account paid it, `about`), who they are from with how
  many (up to 10, most first) and To do's own reasons (`why`: the business each speaks for or private, what it rests
  on, how many documents, and the likely answer); a single “Which business?” document with its invoice number and
  `about`; each supplier card with its newest 5 invoices (date, total, invoice number), its first and last day and
  `about` for the newest that says. `about` is a few words of what a document is for, the first of its first three
  lines' descriptions that says something (at most 80 characters, null when none was read), read for only the
  documents the digest names in one query of a few fields (`dossierReads`).
- `finance_propose_answers` saves the answers the owner gave in the message the turn answers, at once and without a
  card: their message is their word. It takes only these: a waiting payment's quick answer
  (`finance.bankAnswer`'s answers, a cost with *receipt lost* or *no receipt for this* in its category included), a
  supplier's choice (`finance.supplierChoice`), the business of one document waiting for “Which business?”
  (`finance.dossiersRoute`), a “Which business?” group's business or *Private* (`finance.dossiersAnswerGroup`),
  how a receipt or other item was paid (`finance.itemAnswer`: own money, the business's cash, *Later*) and *Later* on a
  setup question (`finance.setupDismiss` with `later`). Up to 200, each item once. The box first reads what waits now
  (`readyAnswers`) and turns each answer into the owner command's own input, with its draft, version or open amount as
  To do shows it. An answer To do doesn't offer, an item that no longer waits, one given twice or a payment something
  may be paired with now (`pairedFirst`, `document_fits`) refuses the whole call with `not_ready`, naming each one and
  why, and nothing is saved. The payroll answer says why it can't be used and what to give instead: no payroll runs in
  Whombat (`payroll_no_run`, the accountant's: `for_accountant`), or no run covers it yet or it is more than the run
  left (`payroll_run_first`, `payroll_more_than_run`: the owner books that month's run first).
- `finance_add_document` takes a file the owner sent in this turn's own Chat (the same check as reading it): a photo,
  PDF or e-invoice. A photo goes as a receipt, a PDF as a document, unless the assistant says which. It is stored as
  the owner's own upload (`financeAddDocument`: their upload row, the same archive, HEIF refused for a receipt), so
  reading, routing and a receipt to type follow as for their upload. A document keeps the business the owner named as
  the hint routing weighs, as a mail folder's; a receipt goes in the owner's only business, and with more than one it
  waits for their choice (`waitsForBusiness`), since placing a receipt is the owner's own choice. Nothing is booked, so
  it has no card.

**Saving the answers** (`financeAnswerBatch`, a `direct` Finance command). Only a turn the owner's own message
started may save them (`ownersAnswerTurn` in `module.ts`: a message to the assistant or a mention the owner wrote in
their private Chat, or a retry of one); a turn woken by a card's yes or no, by an automation or by anything else is
refused, so the assistant asks first and saves what the owner answers. Each answer runs its owner command's own work
(`financeOwnWork` in `module.ts`: the command's apply, its input read by its own schema, past its actor check) in a
savepoint of its own (`ctx.attempt`). A payment something may be paired with now (`pairedFirst`, read again in the
transaction after each answer that isn't a payment, as a receipt or document answered in the same call may be what it
waits for) is refused as `stale`, `document_fits`, before its command. An answer its own command refuses (an item
answered meanwhile, a draft changed, a group that no longer waits, *Later* on a setup question put off, left out or
solved meanwhile) is rolled back alone and named in the result with its code and reason; the others are saved. A
“Which business?” group whose documents partly changed is saved for those still waiting and named in `partly` with how
many were left. A call that saved nothing fails as `stale`. The result comes back to the assistant in the same turn,
which says in one short sentence what it saved and asks its next question in the same message. The answers make
drafts, so nothing is in the books before the owner presses Book; a wrong one is changed in Finance or by telling the
assistant. A card an earlier release asked runs on its yes the same way, without waking the assistant.
Remembering an answer for new payments, *for good* on a setup question, the same answer for a party's other lines
(`finance.bankAnswerSame`), a payment paired with an invoice (`finance.bankPayItem`) and booking stay the owner's own.

**To do's questions in Chat** (`finance_show_question`, `assistant/show-question.ts`). The digest names the card that
asks each question (`card`: To do's own key, `questionEntryKind` in `@whombat/core/finance`): a payment group's (a
payment on its own by its row; none for payments To do asks one by one), a supplier card's while it waits for its first
choice, a “Which business?” group's or document's, a receipt's (its business's receipts card, its supplier's invoices
card or its own row) and a setup question's. The tool takes that key and the question in one plain sentence (at most
300 characters). It finds the question as the owner's newest app reads To do now, for every business: a card on the
first page of its section (the choices; *before the books* with what needs a look), a row in its section page by page
(the choices, then what needs a look, then what is ready; five pages of 200 at most each). A supplier's card that has
its choice, a row nothing settles now (a late customer invoice, a mail still looked up) and *Book all* are no question;
one not found is refused (`details.code` `not_waiting`: it was answered or changed, read the digest again). Then a
`direct` Finance command (`financeShowQuestion`, which checks the turn a third time and that the conversation is the
owner's private Chat with this assistant) posts, as the assistant, a message in the turn's own conversation and thread,
where its reply goes, with the question as its words and a `FinanceQuestionCard`: the key, and the documents the
question was about when asked (a group's, a supplier card's, the receipts' or invoices', the documents from before the
books, a row's own, the one it asks how was paid, the invoice a payment pays; at most 50). At most three such cards a
turn, counted in the commit; a fourth is refused (`cards_per_turn`). The message queues no turn and tells nobody by
itself: the turn's reply after it does.

The apps read the question itself live from To do by its key and show it with To do's own card and answers, so a tap
runs the owner's own command as in To do; each document opens from the card. Once To do no longer holds the key, the
card shows as answered, its documents still listed. The message is a Finance answer whatever the turn's mark
(`finance: true`), and a `finance_question` card counts as a Finance card by itself (`financeCard` in
`runtime/finance-mark.ts`): only the owner's private Chat shows the card. Search leaves it out, and another thread, a
channel, a member's or an outsiders' turn, a shared link, the desk and a push read only the fixed line, without the
card. The tool's description tells the assistant to show each question about documents or payments this way, one call
per question, never to repeat the question in its reply, never to ask the owner to confirm a tap or save it again with
`finance_propose_answers`, and to end the turn with one short line and the replies *Next questions* and *Enough for
now*.

**Ask {assistant} to help.** At the top of To do, while something waits and the box speaks session minor 111
(`FINANCE_ASSISTANT_HELP_MINOR`), a card offers *Ask {assistant} to help* (`AskAssistantTodo.tsx`). It starts a thread
in the owner's Chat with the first message in their own words (“Can you go through my To do in Finance with me? Show me
what each question is about.”) and opens it; the owner's message makes it their own Finance turn.

`finance_set_fields` never changes a field the owner set themselves, and each value names one of the dossier's own
documents and the words there, which must be on its page. A new currency converts the amounts it doesn't give again to
the same value in its decimals (refused when one can't be held or is the owner's). A comparison the assistant reads keeps the differences up to date as the route does.

**The owner's card.** An act command names a card builder in its `assistant` option (`assistant/cards.ts`). Its
`requiredKey` refuses outside the owner's turn or while Finance is off, then returns the key `billing.write` forced to
Ask, whatever the assistant holds, so the card never offers “Always allow”. The approvals engine makes the card in the
turn's conversation. Its words are in the owner's language (EN or NL): a generic title with at most the business's
short name, a question that names nothing at all (one of the fixed `finance.card.*.question` sentences, which take no
values: “Put this document in this business?”, “Close this month?”), and in “What happens” the exact payload: every line's account, side and amount in the business's own
currency (with its amount in another currency and the rate, when it has one), the date, the draft's version that the
yes posts, the business, the dossier's party and number. A settings card shows the whole change: every account in the
save, a new one with its kind and whatever else it is given, a changed one field by field from what it is to what it
becomes (a field the save leaves out is emptied, so that shows too, except a stored role the runtime doesn't know,
which stays unchanged with a note and refuses a type change up front; `accountValue` falls back for unknown roles); a
bank account with its currency, and a change to
one field by field.

Those words stay on the card (`approvals/finance-card.ts`, a card whose action carries `data.finance`). The action the
log signs keeps only its type, and every event text names only the act: “Asked to post a booking in Finance”, “Approved
Dusty’s request to post a booking in Finance”. A note the owner adds to a no is never signed, and a failure's reason
stays on the card. The reply a no posts under the card (`commands/approvals.ts`) says only “@Dusty, I declined the
Finance step.” in the owner's language (`financeCardDeclined`); with the owner's note after it, the reply is marked as a
Finance message, so a link and the desk show it as the fixed line and search leaves it out. The Inbox row, the push that previews it and the lock screen's live activity say only “A Finance
step waits for your OK”. The live activity's words come from core's `approvalLiveActivity`, which the server's pushes and
the phone's own realtime updates and reloads share: for a Finance card it shows those words (`liveActivity.financeWaits`)
whatever the card's question says, and an app installed before that shows the question itself, which names nothing.
Search never indexes the card, and a member's copy of it names only the kind of change.

So a Finance card is said yes to only on the approval itself, where its words are. Home's Inbox (`home/overview.ts`)
offers only *Open approval*, a link to `/chat?approval=<number>`, and the web's Inbox opens the approval from it. The
work list (`read/work-overview.ts`) offers decline and open, with no yes. The Desk Display (`desk/glance.ts`) shows it
with `financeCardOutside`'s words as waiting on the phone (`phoneReason: 'money'`), with a no and no yes, also when the
display holds the PIN, and `desk/service.ts` refuses a yes from it. *Approve later* is refused for it
(`commands/approvals.ts`): a Finance step runs now or not at all.

`finance_post` makes no card for a draft that still has problems (`proposalView`'s `problems`). It answers
`proposal_problems` with the list, as posting would, so the assistant fixes the draft first. Nor for a draft that no
longer fits what it books: it runs approval's own `checkDraftFits` first inside one `inSnapshot` and answers
`draft_outdated` (including a payment whose invoice isn't in the books yet, with its own words, and an own-account line
still settling an item) or `bank_line_mismatch`. When `checkDraftFits` passes, `askPost` also evaluates the draft's live
`lookReasons` (`loadSingleDraftLookSnapshot` + `evaluateDraftLook`), writes every reason into the card's "What happens"
lines and includes `lookReasons` in the card's `facts`, so any `look` reason that appears after the card was shown makes
the owner's yes `stale` (`cardStillTrue`) and the assistant asks again. Signer-only maintenance commands such as
`finance_close_own_account_questions` have no assistant form.

On the owner's yes the engine runs the command again as the assistant. `financeActor` lets that run through only when
the owner decided the card, it was asked for them, and the turn that asked was neither capped nor a member's. The
command checks the version it was asked with, so a draft changed since then is refused as `stale`. Every card carries
its whole facts (`FinanceCard.facts`: the ids, versions, amounts, names and values its words are written from, in full
and in no language), and the approval keeps a digest of the act and those facts in its action (`data.facts`), which
the signed log leaves out. At the yes its `requiredKey` makes the card again from the books as they are, inside the
transaction, and compares the digests (`cardStillTrue`): facts that changed (an account renamed, a value a change
starts from, a line's account remapped, a bank account changed), or a card asked before its facts were kept, are
refused as `stale`, and the assistant asks again. A card's lines show every change: each changed field of an account or
a bank account has a line of its own; a name that only says which account or party a line is about is shortened inside
it (60 characters), so the line's amount or change stays on it; and a line longer than an approval keeps (280
characters) goes on over the next, never cut (`cardLines`). A posting records
the card as its `decisionRef`, and the journal's trail shows it. `finance_post` derives its key from the proposal and
its version, `finance_reverse` from the entry, so two cards for the same draft or entry book it once.

**Sessions.** What Finance gave back lands in the engine's session. A turn that has it in view is marked for good
(`dispatches.finance`, migration 0067; below), and a session holds it (`financeHeldIn` in `runtime/sessions.ts`) when a
turn that ran in it was marked or called a Finance tool. Every later turn on such a session is a Finance turn, however far
the window has moved since. Such a session, and one a turn served Finance ran in (its `served_tools` hold a Finance
tool), is carried on only by another turn served Finance: a chat reply's next turn, a retry and a run's next turn alike
(`financeSession`). Any other turn there starts a fresh session with the thread's recent messages, so turning Finance
off, or a turn that isn't the owner's own, never brings it back.

The engines' own search of past sessions (`session_search`) reads every session of the owner's profile, Finance's
included. It runs inside the engine, and the server hears of it only as a late activity beat, while the agent's posts go
straight to the server, so a reply built from what it found could not be marked in time. So once Finance was ever on (a
`finance_module` row, whether it is on or off now), no turn keeps it, the owner's private Chat included: the server
sends `pastSessions: false` in every turn's dispatch context (`pastSessionsOf` in `module.ts`, called from
`runtime/context.ts`). The turn's tool policy (`hermes/policy.ts`) then blocks `session_search` with a plain reason that
points to Whombat's own `search` and `read_conversation`, which still give the owner's recall and keep Finance's answers
private (below). Digger, whose tool list follows that policy, neither offers the tool nor names it in its prompt. A turn
a member asked for has its own block there already. On a box that never had Finance the field is absent and nothing
changes.

**Memory.** The engines' memory and skills go into every later prompt, channels and members' turns included, so a
turn in which a Finance tool ran, or that has a Finance answer in view, writes nothing there. The turn's tool policy names Finance's tools as `privateTools`
(`FINANCE_PRIVATE_TOOLS` in `hermes/policy.ts`), and Digger decides per call. Once one is let through, `memory`, `skill_manage` and `write_file` or `patch` under the profile's skills are
refused with a plain reason, and the turn gets no post-answer review. Digger's compiled policy keeps it for the turn (`withPrivateTools` in `digger/src/tools/policy.ts`). A
turn that calls no Finance tool and has no Finance answer in view keeps memory, also in the owner's Chat with Finance
served.

**Finance answers.** A turn has what Finance gave back in view (`financeInView` in `runtime/finance-view.ts`) when it
may read it at all and holds it. One check decides the first (`financeReader` in `module.ts`): a turn for the owner, in
their private Chat with this assistant, not from the desk (by what its dispatch stored, below; a retry by its first try
too), not a search answer and not asked by a member. Its prompt, `read_conversation`, the files on messages and whether
its posts are marked all ask it, so any other turn reads a Finance answer as the fixed line and gets none of its files.
It holds it when it is marked already, when a Finance tool ran in it, when the session it continues holds it (`financeHeldIn`), when it
carries on after a yes to a Finance card, or when its request, its whole thread, or without a thread the room's latest
30 messages as of the turn's start, and every message since, hold a Finance answer or a Finance card (so what its window
showed stays in view until the turn ends). Such a turn is marked (`markFinanceTurn` in `runtime/finance-mark.ts`) as its
context is built, with the activity row of its first Finance call, or when `read_conversation`, `read_attachment` or the
runner's file fetch shows it an answer or a file on one in full (`financeTurnNow`). It gets `memoryWrites: false` and
`financeTurn: true` in its dispatch context, and its policy closes memory, skill files and the review from the start. A
turn marked already gets them too, also one that may not read the books in full (a desk question that called a Finance
tool by name): the mark closes, it never opens a read. The prompt itself shows Finance answers as
`read_conversation` does (below): a turn in a thread of a flat room reads the room's top-level answers as one line.
A running turn's follow-ups (`runtime/steering.ts`) bring a Finance answer or card, the owner's note under a Finance
card or a message with a Finance file only into a turn marked as a Finance turn, its words and files read by the same
check as its prompt; for any other turn the offer stops before such a message (`ownTurnMessages` with the turn's mark),
and it runs as its own turn, a Finance turn from its start. The mark is what the turn's engine was told, so a turn that
runs with every tool never takes one in.
What the assistant posts in such a turn, or in any turn marked already, is a Finance answer: `postMessage` stores
`messages.finance` (migration 0066), asking the same question as it posts (`postedWithFinance`), so a reply before the first Finance call isn't one and every reply after is. A
card that moves to the end of its thread off a Finance answer (`domain/card-move.ts`) keeps the mark, whoever moves it. The
view is told by the place, not the session id, so a fresh session in that thread (a reminder, a task report, Finance
switched off, a yes to a card) and an engine's shortened session under a new id are covered alike. A box that never had
Finance is asked one read. A Finance tool's call is known by its activity row, written before the call runs
(`withToolActivity` in `runtime/activity-mcp.ts`), so a Finance card it posts is marked too. When that row can't be
written (the turn isn't claimed or running any more, or the write fails), the Finance call doesn't run and the agent
reads `unavailable`.

Search never indexes a Finance answer (`unsearchable` in `domain/search-index.ts`). `read_conversation` shows a
Finance answer or card (`financeMessage` in `runtime/finance-mark.ts`) in full only to a turn that has Finance in view
as it reads, and only in that turn's own thread (or, without one, at the room's top level). Any other turn reads one
fixed line (`financeAnswersAsLines` in `runtime/outsiders-view.ts`): one in another thread of the owner's Chat or in a
channel, and one in a flat room (a task chat) whose window of 30 has moved past an old answer and reads back with
`before` or a long `limit`. A turn that does have Finance in view writes nothing to memory and marks what it posts. Its push and its ask on the desk say only “{agent} answered in Finance” in the owner's language
(`finance.answer.notice`, `domain/message-notify.ts`). A Finance answer that asks (`asks`) is the same line wherever a
question is read: Home (`questionItems` in `home/overview.ts`) without its quick replies or its chat's title, the
work list (`read/work-overview.ts`) with only *Open*, and the Desk Display (`questionAsk` in `desk/glance.ts`) with no
detail, answered on the phone (`onDesk: false`, `phoneReason: 'money'`). A turn with Finance in view lists nothing in
Done today: its `report_done` answers ok and records nothing, so its words never reach the desk. Its `report_change`
answers ok without a `changeId` and records nothing for Home's Done recently or the signed log, and `set_chat_title`
keeps the chat's title (`mcp/tools.ts`).

**Finance turns.** A turn with what Finance gave back in view runs only Finance's short list (`FINANCE_TURN_TOOL_NAMES`
in `packages/core/src/contracts/runner-finance.ts`): the 23 Finance tools, `post_message`, `reply_in_thread` and
`post_card` in its own conversation (the owner's private Chat), `read_conversation`, `search`, and `report_done`,
`report_change` and `set_chat_title`, which record nothing there. The server checks it in `callTool` (`mcp/server.ts`,
`mcp/finance-turn.ts`), where every call of Whombat's tools runs, from the turn's mark alone: the prompt, a Finance call,
a `read_conversation` that shows an answer in full and a read of a file on one each mark the turn before the agent sees
anything, so the check reads nothing more. Every answer of Whombat's tools in a marked turn says so in its `_meta`
(`FINANCE_TURN_META`, `whombat/financeTurn`), the answer of the call that marked it included. Any other tool is refused as `forbidden` before its arguments are read, and a post to another
conversation is refused too. The agent reads that the owner's books are open
and that anything else needs a new chat. A turn that starts without Finance in view becomes one at its first Finance
call. Digger keeps its own tools to the same list (`hermes/policy.ts`): from the start when the dispatch context
says `financeTurn`, only Whombat's short list and the local reads (`read_file`, `search_files`, Claude Code's `Read`,
`Glob`, `Grep`, `LS`, the skills' list and pages, `clarify`) run; otherwise the policy's `privateTools.allow` and
`refused` switch them to it at the first Finance call, in Digger (`withPrivateTools`, which also drops the rest from the model's tool list; helpers share its policy; `turn.start`
carries `allow` and `refused` in `DiggerToolPolicy`). Commands,
file writes, the browser, the web, pictures, helpers, to-dos, past sessions and the Vault are refused. A turn that becomes
one through a read switches the same way before its model reads that answer, from the `_meta` mark: Digger's MCP tool
(`digger/src/tools/mcp.ts`) marks the shared policy (`markPrivate`) and flags the result (`outcome.financeTurn`). Digger's
`turn.start` says `financeTurn` when the dispatch context does, and Digger marks the turn's policy before its first call
(`buildTurnTools` in `digger/src/turn-tools.ts`). It flags every tool result it hands on once its policy has Finance in
view (`privateInView`), at the one place the loop's events leave for the runner (`toWireEvent` in
`digger/src/turn-runner.ts`): a tool's own answer and the loop's refusal of a call it never ran (an unknown tool, bad
arguments, a repeat) alike, and a helper's or a code run's call that showed the books, whose own events stay inside
that call, reaches the runner on the parent's result. A result cut down to fit the wire keeps the flag
(`digger/src/wire-bounds.ts`). A missing answer's recovery (`replyOnly`) runs no tools and
has no post-answer review in either engine, and when the runner's activity saw the books in the first run, the runner
starts it with `financeTurn: true` and `memoryWrites: false` (`carriedContext` in `runner/src/turn/attempts.ts`): the
bridge's file ended with that run.

What such a turn leaves behind keeps no words. Its activity rows from the server keep the tool, the state, their ids and
an error code (`failureCodeOf` in `runtime/activity-mcp.ts`), never an object or a reason; the runner's rows of its
engine's tools keep kind and state only (`ActivityRecorder` with `finance`, from the first Finance call it sees, or from
the first result flagged `financeTurn`), and the server keeps a marked turn's runner rows to that too, whatever a runner
sends (`recordActivity` in `runtime/activity.ts`; a Whombat row keeps its error code). Its
failure keeps no detail and posts only Whombat's own sentence (`runtime/failure.ts`), its stored error and the log keep
the failure's kind (`keptError`), any error of one of its tool calls is logged by kind (`toolFailureLog`), and an MCP
request that fails on a box where Finance ever was is logged by kind too.

The desk never runs Finance: a turn from the desk is not the owner's own turn (`ownersOwnTurn` in `module.ts`), so it is
served no Finance tools and carries on no Finance session. Where a turn came from is stored on its dispatch when it is
made (`dispatches.from_desk`, `newTurnFromDesk` in `desk/origin.ts`): from the desk when its request is a question asked
at the desk screen (its client id `desk:…`, which `postMessage` hands to the queue), when the person decided a card
there (`atTheDesk` around that commit in `desk/service.ts`), when the card it carries on after was decided there, or
when it carries on a turn from the desk: the turn the agent acts in, the turn it tries again or requeues after a usage
limit (`runtime/failure.ts`), the turn that started its run, the turn that asked for the card it carries on after (a yes
or a no: `carriesOnApprovalId` on the decline's reply and its wake), or the turn that posted the card its request is (a
Vault or connect card the person answered, which `guides/` names as `carriesOnDispatchId`) (`domain/dispatch.ts`,
`domain/wake.ts`, `commands/run-recovery.ts`). A request that is only a message a turn wrote carries on nothing of that
turn by itself: More detail asked for on the phone under an answer the desk got is a phone turn (`requestMore`). Where a card was
decided is kept on it (`approvals.decided_at_desk`, set with every decision and cleared by Undo), and the approval
engine carries out an answer from the desk, or a desk turn's card, inside `atTheDesk` (`approvals/engine.ts`), so what
the action wakes is the desk's whenever and in whichever process it runs. The check reads that, never the question, so
deleting the question while the turn runs changes nothing; a dispatch made before it was stored (null) is told by its
question while that is there and gets no Finance once it is gone (`turnFromDesk`), and a new turn whose origin can't be
told is stored as from the desk (`storedOrigin`), never as that null. A request from the desk and one from anywhere else
never share a turn: the queue, a wake a queued turn would take over and a running turn's live follow-ups
(`runtime/steering.ts`, which also carries only the person's messages from the turn's own side) match on it, and one
whose origin can't be told joins none. A Finance answer or card that still reaches a desk
conversation (a phone turn in the desk thread) is shown, said and listed there as the fixed line in the owner's
language, with nothing of its own. A turn answering a desk question (a follow-up included)
reads it as the line in its prompt and its `read_conversation`, and gets none of its files (`financeReader`), and the screen shows no step of a turn with Finance
in view (`desk/finance-line.ts`, used by the desk's live answer, its follow and its conversation read in
`desk/talk.ts`). A shared link shows such a message as the same line, without its pictures, pages or card, keeps its
files out under any other message that lists them, and takes neither its title nor its warnings from it; the thread's
first message is checked for the mark also when the link starts at a later reply, since it names the link
(`shares/snapshot.ts`, for the Share sheet, the copy at control and `share_link` alike). When a
turn says its last message's words again after Finance came into view and that message isn't a Finance answer, the
words are posted as a new Finance answer rather than adding their buttons to it (`joinRepeatedPost` in
`domain/turn-post.ts`). A Finance file is one on a Finance answer or card, or one that was: it carries the mark of its
own (`attachments.finance`), set wherever its link changes (`markFinanceFiles` in `runtime/finance-mark.ts`: linked to
a message, saved into Files from one, moved with a card, or kept in Files when its message, thread or room is deleted
or its page set replaced) and never cleared, and every check reads it beside its message's (`financeFile`). Only the
owner reads a Finance file, and a turn only with Finance in view on a message in its own place (`files/access.ts`); one
whose message is gone has no such place, so no turn reads it, and it isn't sent again on another message. A turn that
reads one in the middle of its run (`read_attachment`, the runner's fetch) is marked as for its words; it is in no
agent's Files (`notFinanceFile` in `files/space.ts`). A reaction to one is signed without its words (the `react` command), and neither the message nor a
reaction to it starts an automation (`eventFacts`).

Whatever copies a message's words somewhere else copies a Finance answer or card as the fixed line, “{agent} answered in
Finance” in the owner's language (`financeAnswerLine` in `runtime/finance-line.ts`), and never copies a Finance file.
An automation's agent step that runs in the owner's Chat, in a thread with a Finance answer, has it in view like any
turn there, and what it says is a Finance answer. Its result is collected as the line, before anything reads it
(`dispatchResult` in `automations/steps/dispatch-agent.ts`): its `text`, `reply` and verdict, and so every later step's
template and condition, the step's error and the run's page. It hands on none of that answer's files. The copies an
automation makes of a step's files or of what started its run (`copyAttachments` and the mail run's handed files in
`automations/steps/post-message.ts`) leave out a Finance file at the source (`notFinanceFile`), whichever ids name it.
A run's question that is a Finance answer becomes its attention line as the same line (`awaitAnswer` in
`commands/run-answers.ts`), so the run card, its page and Work say only that. Inbox rows, pushes and their email
digest read the line already (`domain/message-notify.ts`); a shared link and the desk have their own (above).

A message's words and its Finance mark are read together, so a delete between two reads can't leave words without
their mark (a deleted message's row is gone, and with it its mark). Whatever reads a message's words to use them
elsewhere reads the mark, the answer's and the card's alike, as a column of the same query (`financeMarked` in
`runtime/finance-mark.ts`): the automation collector (`dispatchResult`), what starts an automation (`eventFacts`), a
run's question (`awaitAnswer`), a shared link's thread, its files and its first message (`loadShareThread`), and the
desk's conversation read and its questions (`desk/talk.ts`, `questionAsk`). Where the words came from elsewhere, the
mark is read after them and a message that is gone counts as marked (`financeOrGone`): the assistant's conversation
read, whose words come from the shared message loaders (`financeAnswersAsLines`), and a reaction's signed event. A
desk answer heard on the bus has its row read again: a Finance one is said as the line, and one deleted meanwhile is
dropped, so the talk ends without an answer (`deskAnswer`). A mark is written with its message and never taken off,
so a message found unmarked after its words were read was unmarked when they were.

**Settings.** `finance_settings` adds a business in the Netherlands, in euros, with the Dutch chart (naming the chart
template on the card and taking `formKind`, `vatFiling`, `vatSchemes` and `vatCashScheme`); changes its facts (including
`formKind`, `vatFiling`, `vatSchemes` and `vatCashScheme`, reporting `freedAnswerDrafts` in card lines and facts so a yes
after another draft appeared goes stale); adds or renames accounts (`askAccounts` checks `rolesFor`, type, form and
release gate, and binds `freedAnswerDrafts` and `leftBehindBalances` in card facts); adds or changes a bank account;
closes or reopens a month. Every one is a card. Turning Finance on or off, the chart template, addresses, trade and
former names, account roles, quick answers (`finance.bankAnswer`, but for the card of answers above), mail folders
and imports stay the owner's own, in
Settings → Finance. The session's settings map keeps every Finance op at `NONE` for the assistant; its settings skill
points to `finance_settings` instead. `finance_report` (`vat`) carries `vatFiling`, `vatScheme` (for the requested
period) and `note` when a period or business uses `kor`, `exempt`, `unity`, `mixed` or `vatCashScheme`.

The tools' descriptions say amounts are in cents and are shown with `formatEuro`, and that Finance figures never go
into memory notes. Finance adds no events of its own for the assistant: its commands write the same events as the
owner's, and the approval events carry no amounts or names.

## Events and the apps

Finance's audit events are `finance.*`. They carry ids, counts and versions only. Its log lines name an error by its
kind and code (`loggedError` in `log.ts`), never by its message, which can quote a document, an amount or a name. A
Finance tool's unexpected failure in the MCP server logs only its kind too (`mcp/failure-log.ts`).

The dossier events are `finance.dossier_changed` (its version and status, and how many questions were asked and
closed), `finance.dossier_routed` and `finance.question_answered`. A year-end save signs `finance.year_end_saved` with
the business, the fiscal year, how many questions are answered of how many and whether it went to the accountant.

Every change publishes `finance.changed` on the owner's `me:` topic. It names the administration and which areas
changed, for example `administrations`, `accounts`, `documents`, `dossiers` or `questions`. A change to the questions
also refreshes the owner's Inbox. The client's handler invalidates every Finance
query, so every open screen reads again. A resync of the `me` topic refetches the Finance reads too.

Over the session, Finance ops arrive at minor 30. Every change is a secret op, never resent by itself. Reads that can
be long go through an export stream.

## The web app

The owner of a box that speaks Finance (`financeAvailable`) has Settings → Finance, under This Whombat. It holds the
switch, a note when the disk isn't encrypted, a *Guided setup* link while setup steps are open, the businesses, their
bank accounts (and bank link where piloted), where invoices arrive (the mailboxes Finance reads, defaulting `activeFrom`
to the earliest business `startDate`, with the messages that left a folder before they could be read until marked dealt
with), opt-in AI reading, and one closed *For your accountant* section folding accountant imports (`xaf`, `opening_csv`,
`reference_vat_csv`, `payroll_csv`), *Accounts* (chart and account roles) and *Months* (closed and reopened with a
reason, a fiscal year at a time), and from minor 107 *What Whombat does by itself* (`BankRulesSection.tsx`): each
rule with its party, answer, business, direction, how many payments it booked and when last, and *Stop* (a stopped
one says since when), with *See what Whombat booked by itself*, shown whenever the rules booked something or Whombat
paired or booked a payment by itself (the first page of `finance.bankRuleBooked`, the list's own read), opening the list
with *Undo*: a pair's row says “Paired with invoice {number}”, a tax payment's what it was booked as
(`sureBookedWords`: “VAT refund for Q3 2026”, “Corporate tax 2026”, “Payroll tax for June 2026 · for your
accountant”, “Dividend tax for May 2026 · for your accountant”, from minor 118 “Net salary for June 2026 · for your
accountant” and “Between your own accounts”), and To do's quiet line says “Whombat booked {n}
payments by itself” when any is a pair or a tax payment. A business's accounts row names
its chart template. Its chart dialog saves an account against the chart it showed: the version a picked row was read
at, or the one on screen when a new account's first field was filled, so a change another device made meanwhile is
refused as stale rather than overwritten; from `FINANCE_FORMS_MINOR` (39) its role picker takes `rolesFor(formKind)`
(adding `private_withdrawals` and `private_deposits` and applying `nl_eenmanszaak` for an eenmanszaak from
`FINANCE_EENMANSZAAK_MINOR` 43), keeps an account's stored role selectable even when `rolesFor` omits it, and reports
any left-behind balance or freed answer drafts after saving. A business's form opens on the same page
(`?tab=finance&admin=<id|new>`); from minor 39 its one legal form choice also sets `formKind` (`formKindOf`: B.V. and
N.V. `bv`, Eenmanszaak `eenmanszaak`, any other form `other`; an unconfirmed business takes it from the form it shows),
it asks `vatFiling` (hiding cadence on `kor`/`exempt`) and `vatCashScheme`, offers only the chosen form's template
(`templateForForm(formKind)` at minor 43, `nl_small_business` below 43) plus *Empty chart* on creation, and when
leaving `kor`/`exempt` offers “It changed on <day>” vs “It was
always so” (sending the start date) before saving; from minor 61 it also edits dated VAT scheme periods
(`VatSchemesField.tsx`) in the `FormerNames` style and keeps `vatFiling` in sync. For an existing business from
`FINANCE_DEADLINES_MINOR`,
`BusinessDeadlines.tsx` sits below the form to show what applies, who files each obligation (VAT and accountant handover
first, then IB, VPB and KVK with the verified Dutch rules), standard VAT dates with weekend pay-before reminders, and
owner-entered notice, KVK and handover dates with *Mark done*. A change that touches VAT asks from which day it counts. It shows the business's first
address; one cleared is left out when saved and the others stay (`savedDraft`, which also trims what was typed and
makes an empty short name from the legal name, `shortNameOf`). On a
box at session minor 31 (`financeAddressLookup`) a Dutch address is asked as its postcode and house number: the box
looks up the street and town in the address register (`finance.addressFind`, `apps/server/src/finance/address.ts`:
PDOK's Locatieserver over the BAG, on the open-data path, each answer kept a day; only the postcode and number leave
the box) and the form shows the address it found. *Type the address yourself* gives the three fields for any other
address, and an older box always shows them.

Once Finance is on (`financeShown`), the sidebar has Finance after Automations. `/finance` is one place
(`FinanceScreen`, `FinanceHeader`) with a title, one business picker, *Add* and five tabs, each at `/finance/<tab>`
(`FINANCE_TABS`): Overview, To do, Documents, Bank and Reports, plus `/finance/setup` (`GuidedStart.tsx`, shown
automatically when Finance has no business yet and reachable via a quiet *Set up* tab while any setup step is open).
Guided start walks the owner through four steps (*Your business*, *Where invoices arrive*, *Your bank*, *Your
accountant*) with `done`/`now`/`later` states, asking up to which day the accountant finished everything (starting the
books on the next day, defaulting to 1 January when unknown), folding extra tax fields under *More tax settings*,
offering *I’ll ask my accountant* on VAT while the accountant keeps the books (which puts the VAT question in the
accountant email; choosing *Me* takes it away and goes back to filing returns), the VAT choices pressed the way the
form's other choices are, showing Dutch CAMT.053 bank download guides and a copyable accountant email for starting
figures opening on the start date (and the VAT returns already filed since then, unless the business files none
under the KOR or wholly exempt, `filesVatReturns`), with *Import* on the export (auditfile) when the books start on the fiscal year's
first day and, when they start later in the year, the email asking only for the starting figures as a CSV and the
button (*Import your starting figures*) on the starting figures CSV (`openingImportKind`; To do's opening-balance row
does the same). A business whose official
books the owner keeps (*Me*, `officialFiler: whombat`) gets *Your starting figures* as step 4, from the program the
books were kept in so far, and no accountant email (in To do's setup rows neither); before the first business is saved,
step 4's folded header follows step 1's choice. The steps read To do's setup facts
of every business themselves (`useGuidedStart`, not the header's business), and show only once those are in. The end
card says how many things already wait in To do, else how many documents Whombat is still reading (`counts.reading`
only), else that it is ready for the first invoices. The picker offers all businesses together except on
Reports and Import, which always show one business (the address's, else the list's first, which the box orders by short name, given to them as
`admin`), and is hidden on `/finance/setup`, which its tab and the phone's *More* menu open without the page's business
(`keptSearch`); “Waiting for a business” is offered on To do and Documents while something waits for one. Moving between
tabs keeps the business. *Add* is a menu: invoices or receipts (Documents' own file field on Documents; elsewhere the
header sends the files and says how it went; either cleans every photo first, `financeFileSource`) and a bank
statement on Import (`/finance/import`, a page without a tab); accountant imports open from Settings → Finance → *For
your accountant*, the guided start or To do's setup rows. To do's tab counts what the owner sees in To do for the business shown,
each once (`todoCountsShown` in `@whombat/client/finance/review`): the box's rows, plus each card that stands for rows
the box leaves out of its counts (a supplier's card still waiting for its first choice, a “Which business?” group from
minor 99, a setup fact, a business's documents from before its books, a bank link that needs the owner, a year end);
the Overview's bar shows the same number. The Finance Inbox items stay one per business and reason.
The old tabs' addresses still open what took their place (`financeAlias`): `/finance/questions?…` is To do with the
same search and `/finance/journal?…` is Reports' All bookings (`report=bookings`); `financeQuestionsHref` is
`financeTodoHref`'s other name.

- **Overview** (`Overview.tsx`, `MoneyPicture.tsx`, `PeriodReadiness.tsx`): one bar of what waits in To do, by group,
  with *Start*, which walks To do one card at a time (`/finance/todo/review`, below), or a calm “Nothing waits for you.”, and the documents still being read; then the three-part money
  picture row (*Yours to spend*, *Keep aside*, *Coming in*, computed via `@whombat/core/finance/money-picture.ts` across
  all businesses in the primary currency or the chosen business; *Yours to spend* counts only statements' balances, never
  `fromBooks`, and adds up each business whose bank balance is known less its own *Keep aside* and bills due soon, naming
  beside the figure the businesses left out (`notCounted`) and the accounts without statements (`accountsNotCounted`)
  with *Add statements* where an account lacks statements (none for a business without a bank account or with only
  foreign ones; none having an account in the currency, it says “No euro balance” with the foreign balances, as one
  business does); *Why?* unfolds the arithmetic of what the figure counts and describes only the businesses in it
  (`spendableFrom`: their VAT to claim back, bills due later and caveats), saying of each business left out only why;
  an old balance, past 7 days, puts its day right beside the figure, rounded down to whole euros; rough tax estimate
  labels and *Coming in* opening Open invoices); then a card per business (only the one
  chosen in the header) headed by *Complete up to `{day}`* (or a one-line blocker) and four clean one-line tiles from
  `finance.overview` (moving long small-print caveats behind card *Why?*, which repeats nothing a tile says and puts
  each as a whole sentence naming its figure, without an accountant where the owner keeps the books): in the bank
  (the latest statements' balances, naming the books' part (“€5,000 from the books”) when an account no statement
  covers adds one, also under a difference nobody explained, or “No euro balance” with foreign balances in their own currency when only foreign accounts exist, or “No statements
  yet · Import” when none has one), the result this fiscal year beside last year's, this period's VAT to pay or
  claim back with its due day and lines to decide (not for books outside euros; at minor 61+
  `kor` and `exempt` periods show the VAT tile with `scheme`, replacing the due date with a KOR/exempt or incidental
  return note and the €20,000 KOR turnover reminder (wherever the period holds a KOR day, `rangeIncludesKor`), while
  sessions below 61 omit the tile for `kor`/`exempt`; when such a period deducts input VAT (`vat.inputVat`, its 5b, sent only for such a period, not 0)
  the tile says no incidental return but that some bookings deduct VAT although the business didn't file returns then,
  to check with the accountant, as Reports → VAT does; in a `changed` period the tile shows the regular return's
  amount (`vat.split.regular`, the 5g of its standard days) next to the due date and the VAT due on its KOR or exempt
  days (`vat.split.incidental`) apart, for an incidental return, and input VAT booked on those days
  (`vat.split.inputVat`, their 5b) brings the same accountant warning; a reversal counts on the side of the entry it
  reverses; a business set up ahead shows the period its books open with,
  and a range wholly before the books has no scheme and no due date; a period is `changed` when it holds standard days
  and KOR/exempt days, and has a due date only when it holds a standard day in the books; incidental VAT keeps its sign and the cash-scheme and incoming-VAT notes stay hidden in pure KOR/exempt
  periods; `unity` shows without due date),
  and what is owed both ways (noting how many sales invoices are past due inline). Each tile
  opens Bank or the report behind it. From minor 72, under the tiles, what to keep aside for tax (`SetAside.tsx`), worded
  as money that isn't the owner's to spend, with *Tax bills* to enter the provisional ones and showing any rough tax
  estimate plainly. From minor 109, when an open VAT return is due within 30 days, a compact *Ready for your accountant*
  checklist (*Ready to file* where the owner files from these books) with a visible *Download package* button sits under
  *Keep aside* (a yearly return's package is its calendar year, `vatYear`; a monthly return's is its quarter, and the
  button names those days); its title, and its VAT lines to decide and VAT guesses, open the period's VAT return. Its payments line
  names the payments set aside on suspense (“wait for your accountant”, or, as a warning that holds *Ready* up, “wait
  until you decide” where no accountant files) instead of “Every payment explained”, with *See them* opening the
  period's accountant's list on the period's own days, and a line names the documents still asking “Which business?”
  with *Open To do* on them, in place of “No documents waiting” when none of the business's own wait. Where the owner
  files from these books, the checklist leaves out the comparison with an accountant's figures while none were imported
  and none differ, and its VAT guesses are for the owner to check. The strip's blocker follows *Not complete yet* after a
  “·”, and the VAT tile's lines to decide and the next date's day follow theirs: each on a line of its own, without the
  dot, at phone width. From
  `FINANCE_DEADLINES_MINOR` a line above the card's foot shows the business's next tax or filing date (with a
  pay-before-the-weekend note on weekend VAT dates and a link to Settings → Finance); the card's foot names the last
  closed month and who files. Below the cards is
  *Where invoices arrive* (the mailboxes Finance reads), with any messages a mailbox lost before they were read, and last the quiet line that
  these books sit next to the accountant's (that Whombat keeps them for the owner, where the owner files every business
  shown from these books).
- **To do** (`TodoTab.tsx`, `BusinessStrip.tsx`, rows from `todoModel.ts`, answers in `todoAnswers.tsx`, live copy from
  `lookWords.ts`): *One at a time* at its top opens the walk (below). Each row has one main button, its likeliest answer,
  and ⋯ with the rest (`rowButtons` in `todoModel.ts`): a payment booked with its invoice, the answer
  its own words make sure of, the suggested supplier or rate, *Book*; the business Whombat thinks likely, else one
  *Choose…* listing every business; on a payment nothing fits “What was this for?” (the quick answer) before *Pays
  invoice {number}*, but a payment waiting for its invoice keeps *Add the invoice*; *Open* before an answer that only
  puts something aside. Each ⋯ is named after its row (“More answers for {row}”, `moreLabel`) and works as the app's
  menus do: opening it moves focus to its first answer, the arrow keys, Home and End move between answers, and Escape
  or Tab close it with focus back on ⋯; it also closes on a choice or a press outside it. At phone width the main
  button fills the row beside a 44 px ⋯. The answers below are the
  ones a row holds, main button and menu together. At minor 39+
  renders any business setup `strips` above the list (Step 1 confirms legal form, VAT filing and cadence with nothing
  preselected and notes that standard categories are set up automatically; Step 2 shows no account-role dropdowns for
  the owner — when any standard roles are still missing it offers one *Use standard categories* button powered by
  `planDefaultRoles` or notes roles come with the next update while gated, leaving role editing in Settings → Finance →
  *For your accountant* → *Accounts*, and naming any non-zero `0700` balance on an eenmanszaak) and a held-drafts warning above *Book all*
  when `vat_unconfirmed` holds drafts; then everything that waits, one row per
  subject, in three sections each read from `finance.todo` with its group a page at a time (*Show {n} more*) and hidden
  when empty: *Ready to book* (each with *Book*, and *Book all*, which sends `bookAll: { pressId }` from session minor
  36 with one press id per press, passes over any draft refused with `needs_look` showing its reason on that row, and
  stops at any other refusal such as `look_timeout` or `draft_outdated`, saying how many were booked, which stopped and
  why), *Questions for you* (the businesses, the suggested one as the main button or else in one *Choose…*, then *Private, not for a business* on a box at session minor 34, sent at the version the row showed when To do carries it (from minor 108), and *Not an invoice* (`dossiersAct` `not_invoice`); a possible
  copy, whose line says only what the two share (the same
  number and amount and day, or what differs when the amount or the day doesn't match; once their numbers or suppliers,
  compared by name, differ, or a numberless pair's amount or day, only that it may be a copy, `copyModel.ts`) and which
  offers *No, keep both* only where the box takes it (never for one supplier, kind and number in one business, or with
  one still waiting, while the other one is live: *Open*, to correct the number);
  fields to confirm; a payment not booked yet, whose line asks what it was for while no invoice fits it — offering *Pays
  an invoice* first from session minor 37 when `canPaysItem` is true, sending `expectedDraft: null` on *Make a booking*
  from minor 36, or *Between my own accounts* via `finance.bankAnswer` from minor 39, ordered first on `own_account_transfer`,
  after *Not to book* on `transfer_already_booked`, and hidden on `other_business_account` or `missing_transit_role`,
  or *Not to book*, showing any `settled_reference`, `batch_line` or own-transfer note, plus *Quick answer…* (opening
  `BankAnswerModal.tsx`) and direct *To sort out with my accountant* / *Decide later* from minor 40) and *Needs a look* (*Open*, plus
  *Pays an invoice* first on a replaceable fallback draft from minor 37, *Book* for non-refusal `look` drafts, *Quick
  answer…* / *Between my own accounts* on unedited `fallback` drafts, *To sort out with my accountant* / *Decide later* on `paid_by_other`
  questions, *Not an invoice* before *Open* on a document's `check_fields` or `unreadable` question, a link to the strip or Settings on `vat_unconfirmed` rows,
  `overpayment_suspense` words on overpayment drafts, *Not to book* for `before_start` lines, unpaid sales invoices past
  their due date (`overdue_invoice`, linking to the document or Open invoices), and tax, KVK and handover reminders
  (`deadline`, showing no amount, with *Mark done* and *Open* to the VAT return, *For your accountant* or Settings); a
  bank line with a
  fitting unbooked document says “book this document first, then pay it here”). A bank-line draft's subtitle reads
  `origin` while unedited (`!edited && version === 1`) and “changed by hand” once edited (an app below minor 36 keeps
  the earlier subtitle), with any `readyNotes` (`unseen_account` from minor 37; `current_account_balance`,
  `current_account_interest`, `incoming_not_counted_vat` from minor 40; `ecb_rate` from minor 45) appended on `ready`
  rows; from minor 36
  To do reads each draft's account from `draftAccount` without loading charts. *Pays an invoice* opens
  `PaysItemModal.tsx` with search, part-payment stays-open breakdown, greyed fully-reserved items naming the draft,
  pre-tap warnings and notes, and one-tap drafting. From minor 62 a money-out bank line has *Add receipt* beside *Pays an
  invoice* and a receipt still to finish has *Type receipt*, both opening `ReceiptModal.tsx`; an open item's own-money
  question is a *Questions for you* row (`receiptModel.ts`) with *Paid with my own money* (for fuel also *Paid with my own
  money, keep VAT*), *Paid from the business’s cash*, *Not a receipt* for a receipt and *Later* (*Not paid yet* for an
  invoice), sent as `finance.itemAnswer`; an open invoice whose payment the bank shows offers *Pays an invoice* with it. *Book all* books a payment that waits only for a receipt's draft right after that draft
  (`bookAllFollowers`), and shows for a single ready row when such a payment waits on it. A row's kind chip, title,
  line and amount come from its item; its title and *Open* lead to the
  document's page (`?from=todo`), Bank, All bookings, the VAT return, *For your accountant*, Settings or the comparison. An answer about a dossier reads its version
  first; a refusal shows in the row, and every answer reads Finance again, so the row leaves. The Inbox links here with
  `?admin=<id|staging>&reason=…` or `?admin=<id>&only=bank|overdue|deadlines`: only matching rows show, with *Show everything*.
  From minor 74, when a business or *Private* in a “Which business?” row comes back with `sameSupplier`, the row's place
  asks “Do the same for the other 11 invoices from {supplier}?” with *Yes, all 11* and *No* (`SameSupplierOffer.tsx`,
  the count the box's; *Private* only when the offer carries the invoices' versions): *Yes* sends the box's offer back
  once, with those versions, to `finance.dossiersSameSupplier` and says how many it
  did, or asks again with the box's `next` offer for what still waits, under “Done for 3 invoices.”, or, when none was
  done (the listed ones were answered elsewhere), under “Nothing left to do: they were answered already.”, or, when it
  left them all because they changed since and the box offers them again, under “Nothing was done: they changed after
  you looked. Asked again as they are now.” (the phone's next card says the same in its line, with no count); a refusal
  (the invoice changed since) shows in its place; *No* only closes it. A newer answer in another row replaces it.
  From minor 100 a bank row's `sureAnswer` is its main button, named by its tax and short period (“VAT · Q2 2026”,
  “Payroll tax · Oct 2026”, “VAT refund · Q1 2026”), with *Quick answer…* under ⋯ (a dividend tax answer for the
  accountant, from minor 115 payroll tax no payroll run covers, “Payroll tax for Jun 2026 · for my accountant to
  book” or “… · decide later”, and from minor 118 a salary where no payroll runs in Whombat, “Net salary for Jun 2026 ·
  for my accountant to book” or “… · decide later”, takes the plain *To sort out with my accountant*'s place and wraps its words inside the
  action column with ⋯ beside it; the phone's card names it the same; an own transfer's is *Between my own
  accounts*), and an answer from the row or from *Quick answer…* that comes
  back with `sameWay` asks in the row's place “Answer the other 4 from {party} the same way?” with *Yes, all 4* and *No*
  (`SameWayOffer.tsx`): *Yes* sends the offer back once to `finance.bankAnswerSame`, asks again with the box's `next`
  offer, and when some couldn't be answered says how many and why (the first refusal's words) until *Close*.
  From minor 107 (`PaymentGroups.tsx`, the words in `paymentRulesModel.ts`) each of To do's `paymentGroups` is a card,
  in the folded section *Payments that belong together*,
  titled “Voorbeeld Telecom B.V. · 11 payments · €840.00 · Jan–Nov” (a card payment's group by its shop and place),
  with its business, its hint and its newest three payments (a card payment as “card · 10:42”); *Show all* lists them
  all with a tick each, and the owner unticks the ones that differ (the card's line says “Untick the ones that are
  different.” only while those ticks show). The party's last answer or rule is its one-press button when it needs
  nothing more (`groupOneTap`, `oneTapBody`, shared with the phone in `@whombat/client/finance/payments` with the
  menu's order and a group's party and months), and *Something else…* (*What were these for?* without one) opens
  the answer dialog for the newest payment still ticked, its menu starting with that answer; either sends
  `finance.bankAnswerGroup` with the ticked payments. The payments it couldn't answer stay named with why above the
  groups until *Close*. “Also for new payments from {party}” (`RememberRule.tsx`), off at first, sits on each group of money
  out and under the answer dialog's list (hidden while a money-in answer is open); ticked, the answer is kept as a rule and a
  toast says so (*Decide later* can't be one: it is answered, and the toast says new payments still ask). Below the section two quiet lines: “Your rules booked 3 payments since 11 Nov · See them” (the last 30 days) opens everything the
  rules booked, newest first a page at a time (the dialog says so), with *Undo* on each while its month is open
  (`RuleBookedModal`, also Settings' *See what they booked*), and “1 payment waits for its invoice”. A waiting payment's row
  adds what Whombat knows (`paymentRowWords`): the card's shop, place and moment, the last answer or why its rule
  waits, and “Probably a {supplier} invoice”; from its two weeks “No invoice from {supplier} for this payment yet” with
  *Add the invoice* as its main button and, under ⋯, *There is no invoice* (the answer dialog with the cost answer
  first) and *To sort out with my accountant*. The group's hint, the booked list and the rules list name a category as every owner
  screen does (`useAccountLabel`). The
  Bank tab names a card payment by its shop with its moment below and shows the same hints. In the answer dialog *A
  customer paid (the invoice isn't in Whombat)* opens a VAT pick, 21 %, 9 %, 0 % or *I don't know* (`MoneyInPick.tsx`),
  and *A refund from a supplier* the cost category pick.
  Without such a filter, To do reads in this order: what can't wait, open (a bank link that needs the owner,
  `BankLink.tsx`; from minor 93 a business's next VAT return due within 14 days of today or overdue, `vatUrgent`); one
  line of what comes up (“3 things to set up · Q4 return due 31 Jan, 9 things before it”), each part a button that
  opens its rows; *Ready to book*; the grouped work, each section folded to its heading and a count in words (“3
  suppliers · 27 invoices”) and opened with it, showing its first five cards and “Show all {n}” (`TodoFold`); which
  sections and parts of the line are open is kept per box in this browser's storage
  (`whombat:finance-todo-open:<box>`, quietly lost where storage is blocked), and the return's part stays open while
  its period's filter is on; then the year end; then *Questions for you* and *Needs a look*. Behind the line's setup
  part, from minor 93, *Missing from the books* (`TodoTop.tsx`, To do's `setup`) lists one row per fact with, in this order, its import
  as the one action (bank statements, the accountant's export opening on the business's start date with a copyable
  accountant email toggle, the earlier returns as filed also with the email toggle), from minor 97 *Later* (`later: true`; a toast names the day Whombat asks again) and, as the quiet button, a
  way to leave it out for good that says what it means (*Not needed*, *No, it started then* for the opening balance,
  *None were filed* for earlier returns), both sent as `finance.setupDismiss`; a `statements_stop` row whose period still
  runs (`periodEnded: false`) asks for newer statements without naming the period's end; behind its return part (or
  on top when due soon) each business's next VAT return (`vatLines`: its period and due day, the business named when To do shows more than one,
  and how many documents, bank lines and other items come before it) with *Only what Q4 needs*, which sets
  `?admin=<business>&needs=<period>` and sends `period`, and *Show everything* to go back (choosing another business,
  or all, in the picker goes back too); the grouped work is the other parts' sections
  (`TodoCards`, `TODO_CARDS` in `TodoTab.tsx`: suppliers' cards, then those of a group of businesses, from minor 107 the
  payment groups, then the receipts, then the documents from before the books, each folding itself with `TodoFold`,
  deciding whether it shows beside a filter and rendering nothing when it has nothing to say); from minor 44 the *Year end*
  section (`YearEndTodo.tsx`) listing To do's `yearEnd` rows: the year, the business and how many questions are
  answered, with *Open* leading to Reports → For your accountant for that fiscal year. A row whose payments wait under
  it says so (“its payment is here too”); a booked invoice's or receipt's row names its one payment itself, and with a
  `pair` it says “Paid by card on 4 Nov.” (the card's day, `readCardPayment`) or “Paid on 4 Nov.” and offers *Book
  payment* first, *Pays an invoice* beside it for an invoice. A line the bank gave no name is named by the card's shop
  (`bankLineName`) here, on the Bank tab and in the answers' dialogs.
  From minor 90, without an Inbox item's filter, the *Suppliers* card (`SupplierCards.tsx`) shows each of To do's
  `supplierCards` (beside *Only what Q4 needs*, those the box sends for that period): the
  supplier, how many invoices, “What is this for?”, the plain choices as toggle buttons, *Something else…* (an account
  picker of the chart's cost and asset accounts without a role, by name, open from the card's `firstDay` to its
  `lastDay`, core's `supplierAccountOpen`) and *To sort out with my accountant* (*Decide later* where no accountant
  keeps the business's books, as its payments say, with the guessed VAT the owner's to check), with the suggestion selected and where it
  comes from; under them what the choice does in categories (“24 invoices go under Software.”, never an account code)
  and *Use this*, which sends the choice with the one the card showed as `expected`; the toast says how many are ready
  to book and how many need a look, or “Choice saved.” when none were drafted again (another choice on the same
  account). From minor 99 the card's line says how many payments wait under it (“3 payments wait for these”). From
  minor 108 a card with a suggestion is one line (“Phone and internet?”, where it comes from, *Use* and *Something
  else*, which opens the choices), a chosen card is one quiet line naming the choice with *Change* until something is
  booked with it, the choices add *Private, not for a business* (its line says Whombat also leaves the supplier's next
  invoices alone when they don't name one of the businesses, and a card that suggests it stays open, never folded; it
  starts selected only when the owner chose it in another business, `supplierAdvice`, never on a guess from Whombat's
  list, which starts nothing selected and shows no reason line), and the opened suppliers' section starts with “4 suggestions ready” and *Check and use all*: a list
  of the suggested cards (not *Something else…* or *Private*), ticked, whose *Use 4 suggestions* sends them to
  `finance.supplierChoices` and names any that refused. Before 108 the card shows the choice with *Change* the same way
  but in full. The tab and the overview's bar count each card still waiting as one choice (`todoCountsShown`).
  From minor 91, with no filter or only “Which business?” (not beside *Only what Q4 needs*), a card per
  `businessGroups` group follows
  (`BusinessGroups.tsx`, `whichBusinessModel.ts`): “23 invoices are addressed to Sam de Vries, not to a business” with
  its suppliers, or “Example Webshop B.V. · 12 invoices”; three invoices that open to all with ticks (*Leave some out*),
  a line on what *Private* does there, and a button per business (the one whose account paid most first, highlighted,
  with how many it paid) and *Private*. From minor 108 the box's reasons (`why`) replace the paid count: a line per
  reason under the business or *Private* it speaks for (“12 paid from Example Trading’s account”), and the likely
  answer outlined and first. A tap sends the ticked ones at their versions to `finance.dossiersAnswerGroup`;
  a toast says how many it did and how many had changed, and a refusal shows in the card. From minor 99 the tab and the
  overview's bar count each group as one choice (`todoCountsShown`), as the box leaves its questions out of its
  counts and its list.
  From minor 108, beside everything or the choices without a narrowing filter, a folded section *How were they paid?* follows the groups,
  a card per `receiptGroups` group (`ReceiptGroups.tsx`): “4 receipts · How were they paid?” for its business, the first three receipts with shop, day
  and amount (*Show all*, ticks to leave some out), a note on fuel receipts' VAT, and *Business card*, *My own money*
  and *Cash*, which send the ticked receipts with their item and open amount to `finance.itemAnswers`; a toast says how
  many were answered and how many changed. The tab and the overview's bar count each card as one choice
  (`todoCountsShown`). A receipt's own row offers *Business card* first and, when the owner said how it was paid, that
  answer first with a line saying so.
  From minor 113, in the same place, a folded section *How were these invoices paid?* holds a card per `invoiceGroups`
  group (`InvoiceGroups.tsx`): “{supplier} · 7 invoices · €… · Jan–Jul”, a line that their payments aren't in the
  business's bank statements, the oldest three by number and day (*Show all {n}*, ticks to leave some out), and the
  answers of an invoice's own row by its names (`invoiceGroupAnswers` in `@whombat/client/finance/review`: *Paid with my
  own money*, *Paid from the business's cash* only where the business has a cash box, *Not paid yet*), which send the
  ticked invoices to `finance.itemAnswers`; a toast says how many were answered or put off and names each invoice that
  changed meanwhile by its number. The walk (`TodoReview.tsx`) shows the same card, and the counts add one choice per
  card.
  From minor 94, without a filter, *Before your books start* (`BeforeStartTodo.tsx`) shows each of To do's
  `beforeStart` groups with *Set aside*; the tab and the overview's bar count each group as one thing to look at, as
  the box leaves its documents out of its counts.
  From minor 95 (`FINANCE_AI_SHARED_MAIL_MINOR`), To do shows a calm dismissable hint once per business (and once for
  unrouted staging while any business the document can be for has AI reading off: one stopped before its known day
  doesn't count, while an undated document keeps the stopped ones, as consent does) under the first `unreadable`
  (`needs_review`) or
  `check_fields` row whose business has AI reading off, linking to Settings → Finance and keeping dismissals in
  `localStorage`.
- **To do one card at a time** (`/finance/todo/review`, `TodoReview.tsx`; the order and the walk are the pure rules of
  `@whombat/client/finance/review`): under To do's tab, with the business picker. It reads up to 200 rows of each
  section and To do's first-page cards, and walks them in this order (`reviewOrder`): what is ready as one *Book all*
  card when two or more are (each *Book all* a round of its own, so rows that become ready after it make a new card),
  then the cards that clear the most rows (a supplier's card its documents and their payments, a group its
  questions), then for each business's next return, due soonest first, its setup facts and the rows dated in its
  period, then the rest, questions before what needs a look, oldest first, undated last. Rows only a later statement
  or document settles (an unpaid sales invoice, one waiting to arrive) stay out. A card is drawn as To do draws it (a
  supplier's card, a group's card, the documents before the books, a setup fact), a row as one card with its title,
  amount and line, its main answer and at most two likely others as big buttons and the rest under *More answers*
  (`reviewButtons`; the answers that only put something aside always go there); answers are the list's own (`todoAnswers.tsx`),
  and outside a period review an offer for the same supplier or party shows before the next card. Opening *Book all*
  shows every row. The web and phone keep ticks by draft and payment version. A new or changed row needs a tick,
  and an unticked row waits for later with its following payments. On top, “{i} of about {n} · about {m}
  minutes left” with a bar (`reviewProgress`: unread rows count in n, a payment group's card once and its payments not
  again, fixed seconds per kind of card make m) and
  *Back to the list*; below, *Back* (the last skipped card) and *Skip*. The lists are read again after each answer
  (`reviewStep`): a card answered elsewhere leaves, a new one joins at the end. Outside a period review “All done for now” lists what
  is left for later (`reviewLater`: skipped cards with *Go through the skipped ones*, unpaid invoices, documents to
  arrive, documents still being read). The walk and the Chat card below read To do through one hook (`reviewLists.ts`,
  `questionTarget` finds a question by its key) and draw a question through one piece (`ReviewQuestion.tsx`).
- **A question in Chat** (`finance_question` cards, `features/cards/FinanceQuestionSlot.tsx` and
  `features/finance/ChatQuestionCard.tsx`): under the assistant's words that ask it, for the owner while Finance is on
  (`useFinanceStatus`; anyone else, or Finance off, sees the words alone). The card, To do's pieces and Finance's words
  load with the first one a chat shows. It reads To do as the walk does, within the thread’s selection, and finds the question by
  the card's `entry`: while To do holds it, “Finance · To do” and *Open To do* over To do's own card and answers (a
  supplier's card, a group's card, a payment group, receipts or a supplier's invoices asking how they were paid, the
  documents before the books, a setup fact, or a row as the walk's card), so a press saves the owner's answer as it
  would in To do, and a row's offer for the others shows in the card. A row not on the rows read so far is read on for
  page by page until To do ends. Under it, the documents (`card.dossierIds`, each read with `finance.dossiersGet`):
  who from (to, for a sale), invoice number, day and amount, the first five and *Show all {n}*; a card that lists its
  own documents (a group, receipts, a supplier's invoices, the documents before the books) shows only its own list. A
  document opens over Chat (`Original.tsx`) with *Open in Finance* and *Close*; the To do card's own document links do
  the same in Chat (`DossierOpenContext`), and a modified click still opens the page. Once To do no longer holds the
  question (after it was read, not while reading), the card is a locked frame: a tick, *Answered*, and the documents,
  still opening. While reading, a quiet line; a read that failed, one line with *Try again*; a card shown as it was
  earlier, its documents only.
- **Documents**: the list with a filter and search, and uploads by drag and drop, for the business the header picks.
  The list comes a page at a time with
  *Show more*; *To do* and the search are the box's, asked once typing rests, and the chips count every page. *Put
  aside* shows once it holds something: private invoices (chip *Private*, by supplier) and mail Finance put aside (by
  sender); such a page says why, shows no business question and no booking, and offers *It’s for a business* or *It’s
  an invoice*, which reopens it. A
  document's page
  (`/finance/documents/<dossier>`) leads back to Documents, or to To do when it was opened from there
  (`?from=todo`); then it says where it is in To do's documents (“3 of 12”, ‹ ›) and approving opens the next one, or
  To do when none is left. Its title row reads title, status, *Not an invoice*, ⋯ and *Approve and book* last (hidden
  when `proposal.refuses` is true), which Enter also presses while no field, button, link, row, dialog or live `look`
  reason is shown; any live `look` reason shows in a warning notice directly below the title row; the line under it names
  the kind and the business. Under that line, before everything else, one plain sentence says where it stands
  (`DossierStanding.tsx`, its words and facts from `@whombat/client/finance/standing`, the phone's card's too): not
  booked yet and the one thing it waits for (being read, a file that couldn't be read, which business, a copy, a receipt
  to type, its fields to check, amounts, VAT, another business paid it, a credit note's invoice, the day it arrived, a
  booking that needs a look, no booking yet), ready to book in its business, or booked in its business and what is left
  of its payment from `item`: how it was paid, naming the amount, the supplier and the statements' last day when no
  payment was found (or what the owner said), or the payment that looks like it with *Yes, that's it*; its payment
  waiting in To do; not paid yet; or paid, on which day or how, with nothing left. Under the question how it was paid
  are To do's answers for it (`itemAnswerActions`: own money, cash, *Later*, …; for a payment it points to, the one
  press, *Add receipt* or *Pays an invoice*), which go as To do's do. What is put aside, before the books, a copy or not
  an invoice says nothing there: the page's notice says it. Before minor 114 a booked document says only where it is
  booked. Beside the original it shows the business choice first while it is asked (on a box at session minor 34
  with *Private, not for a business* last, the `private` action; from minor 74 the same offer as To do's takes its place
  once the answer carries `sameSupplier`). From minor 91 the choice says the payment (`paidFrom`: “Paid from
  {business}’s account on {day}.”) with that business first among the choices, and for a conflict which business each
  of the buyer's name, VAT id and KVK number points to (`buyerPointers`). From minor 108 each choice has the box's
  reasons under it (`businessReasons`, “Its 24 earlier invoices went to Example Trading”), the likely one outlined and
  first, and the paid line goes when a reason says it; *Private* is offered beside Whombat's own
  draft too, and when choosing another business for an invoice in one (“It leaves {business} and stays out of the
  books.”); wherever it marks the supplier (`privateMarksSupplier`: a supplier the box read, on what the owner buys) it
  also says that Whombat leaves the supplier's next invoices alone, as To do's ⋯ and the phone's card do, and so does
  the page's notice once it is private (elsewhere the notice only says it is private). Then *How
  Whombat books this*:
  who made the suggestion and when, whether its month is open, each line by its category's plain name (Plain words,
  below) and the open item last as “To pay {party}” or “To receive from {party}” (`bookedLines` in `pageModel.ts`), or
  why there is none. The page asks one thing at a time: while the business is still to choose, the card only says that
  Whombat suggests how to book it once the business is chosen, with no *Looks right*; another document to check has
  *Looks right*. Under it a payment the box found for the document (`payment`): “Already paid
  on …”, from or into which IBAN, matched when approved or booked after it. Then the checks as chips (totals, VAT per
  rate, dates, nothing missing; another only when it fails); before there is a booking they stand under “Read from the
  invoice” (or the receipt) with neutral dots, as facts read from the document rather than a booking's pass, the fields with where each was read, and the business. A
  copy shows no business and no business question: it says what the copy question says while that is open, else that it
  is kept as a copy, with a link to the other one, and its ⋯ offers *Not a duplicate* and *Reopen* only where the box
  takes them (`copyModel.ts`), and when the other one can't be loaded, leaving it to the box. It says why a file couldn't
  be read (`problem`) and, from minor 95 for an unrouted shared-source document whose served businesses don't all have AI
  reading on with the same model and place (`aiConsent`), names which business is off or differs with a link to
  Settings; it also says why the last draft was rejected, with *Propose a booking* while a ready dossier has no draft (after a
  rejection or a reversal, or an invoice in another currency than the books'). From minor 72 a purchase invoice or
  credit note that came in after its VAT period says when it arrived and the day it is booked on (its invoice date
  when it came in the next fiscal year), with *Change* while it isn't booked; when only the day it was stored says so,
  it asks the day first (`DossierArrival.tsx`, mounted afresh per document; empty, with a line saying so, when nothing
  says the day), and To do's line for its draft says “Say when it arrived” and opens the page. While it asks, that
  question stands above *How Whombat books this*, a line says “Booking waits until you say when it arrived.”, there is
  no *Approve and book*, and the check that nothing is missing reads “Say when it arrived” (`checkChips`). From minor 96, while
  Finance still looks up when a mail came in, the page says so and asks nothing, and To do's line says it. Either way
  the draft's *Approve and book* isn't offered while approval would refuse it (`refuses`). *Same as another…*, under ⋯, lists the business's
  documents (every business's while it waits in staging), searched on the box and read a page at a time. While its copy
  question is open the page says what it shares with the other document, as To do does, with a link to that one;
  *Not a duplicate* under ⋯ shows only where the box takes it (not for one kind with one number). For such an
  invoice the card names the ECB's rate it is booked at and its day (`ecbRate`), and after the owner rejected its
  draft offers their own rate beside it; in a currency the box has no ECB rate for, *Propose a booking* asks the
  exchange rate first and sends it with *Ready* (`fxRate`). A booking in another currency names its rate and where it
  comes from (the ECB's of a day, or the owner's); on a document's draft from minor 45 *Change rate* takes another,
  typed or the ECB's again, and says why the box refused one (`DraftRate.tsx`). A line whose VAT is `review` has *Choose VAT*,
  which changes the draft against its version (and the VAT line of the same base and rate with it); a choice that would
  change nothing says so and saves nothing. Reverse charge is the purchase's,
  chosen on its line or on the VAT line beside it: the code goes onto the purchase line alone, which gets the input
  VAT and VAT due beside it at its own rate when that is Dutch, else the 21% or 9% the owner picks, of what the line
  books (core's `withReverseChargeVat`), unless an input VAT and a VAT due line of the line's code and base are there already; the
  supplier's VAT line of that base stays or goes to `review`. Where the draft books no input VAT (`draftBooksNoInputVat`:
  a credit note as its credited invoice is booked, `creditedBooking` on the proposal from minor 61; any other draft by
  the scheme on its own day, as edited in the form), a non-deductible VAT cost line takes the input VAT's place, in
  *Choose VAT* and the form alike. *Change* opens the plain form for a simple booking (Plain words, below);
  *Edit the booking lines* there, and *Change* on any other booking, opens the draft's form (`EditDraft.tsx`): its day,
  words and lines, each line's account, debit or credit and VAT, lines added and taken out. Each receivables or payables
  line with an open item shows it read-only (“Pays invoice … of …” or “Its invoice isn’t in the books yet”), and moving
  the line to any other account hides the label and drops `itemRef` (`rowLine`). A line Whombat parked on
  suspense shows “Choose an account” until the owner picks one. A line's reverse-charge VAT rows follow it: a changed
  amount drops the VAT base that was its own amount and works the rows out again from the new one, a changed account
  works them out again for that account (gone on one that is no purchase, added once a new line gets its account),
  another reverse-charge code makes the rows again, any other code takes them out, and a row not yet readable takes no
  part. Amounts are shown and typed with the currency's own decimals (core's `currencyExponent`: none in yen, three in
  dinars), in the form, the field form and a new entry alike, written from their exact digits (never divided as a
  float, which loses a large amount's last cent), and read back in the notation they are shown in, the
  page's language (`amountNotation`: a decimal comma in Dutch), so an amount left as it was saves as it was. The field
  form also sets the invoice's currency; changing it keeps each amount's value in the new currency's decimals
  (`retypedAmount`, `fieldsInCurrency`), and one the new currency can't hold refuses the save.
  The form and *Choose VAT* keep the draft as they opened it and save against that version, so a draft changed
  meanwhile is refused as stale; so do the page's field form (*Edit*) with the dossier and *Reject the booking* with
  the draft. The booking says whether its month
  is open or closed by the business's fiscal year. From minor 62 a receipt's page has *Type receipt* while it isn't
  booked and has no draft of the owner's or the assistant's.
- **Plain words**: the owner's screens speak to someone who isn't a bookkeeper (the glossary in
  `docs/design-handoff/finance/NOTES.md`): *suggestion* for a draft, *category* for a ledger account, *How VAT is
  counted*, *To sort out with your accountant* for suspense, *Leave out of the books*, *VAT shifted to you*. Reports'
  accountant views, the chart in Settings, the Journal and exports keep the bookkeeper's terms. An account shows by
  name only (`accountNames.ts`): a standard template account, or one playing a role, by its plain name in the page's
  language (`fin.cat.*`), a bank account, a current account with someone else and an account the owner or accountant
  named by its own name. To do's rows, the document page, the booking's form, supplier cards, the bank answers,
  payment groups, the rules list, Reports' *Profit and loss* (a *Category* column, no number column), the VAT return's
  notes, Settings' bank accounts and the bank account dialog name accounts this way (`useAccountLabel`); that dialog
  asks which category the account books to only with numbers on, or when the business has no bank category to take by
  itself (then with none chosen until the owner picks one), and its *Save* waits until there is one to send. A difference with the accountant in To do names its category, or its line on the VAT return by that line's
  name (“Sales at 21 % · Turnover”), with the account or box number only while *Show account numbers* is on
  (`differenceWhat`). Settings → Finance's *Show account numbers* (off by default, kept in this
  browser only, in `localStorage` behind try/catch) shows the code and the chart's own name everywhere instead; the
  accountant's views always do. A simple purchase or sale (`readPlainDraft` in `plainDraft.ts`: one category line, its
  VAT and its open item, in the books' own currency, not a payment, on a day with VAT returns and no question about
  the VAT scheme) opens *Change* in a plain form (`PlainDraftForm.tsx`): the category by name, how VAT is counted
  (21 %, 9 %, 0 %, no VAT, VAT shifted to you on a purchase), the date and the amount with VAT. Changing only the
  category moves the line and keeps every amount; another VAT choice or amount books the lines again as Whombat drafts
  an invoice (`plainDraftLines`: the VAT split off the amount with VAT, or under reverse charge the VAT due and to
  claim back beside the cost, by the supplier's country), saved through `proposalsUpdate` against the version shown.
- **Bank**: statements and lines, with what Finance proposes for each line. A statement is *Balanced* only when its own
  lines add up and nothing is missing before it; a gap says how much is missing, from which day. Each card shows the
  latest statement the box chose for its account (`latest`); when which statement of the last day ends last can't be
  told, the card says so instead of a balance, and when the statement before it can't be told, it says a missing
  statement isn't checked. The lines are those not booked yet, under *Payments not booked yet*, a page at a time with
  *Show more*; the counts (on each card, “{n} not booked yet”, and above the lines) are the box's, over every page, and each line's draft comes with its page. From session
  minor 37, eligible lines (`canPaysItem`) offer *Pays an invoice* (opening `PaysItemModal.tsx`). A line's buttons come
  from To do's model for the same payment (`bankLineActions`, then `rowButtons`): one main button (*Book* on a ready
  draft, else “What was this for?”, else the first answer) and ⋯ with the rest, To do's answers first and then the Bank
  tab's own ways out in its own words; from minor 62 money going out also offers *Add receipt* (`ReceiptModal.tsx`): the open receipts of the
  line's amount, one tap paying one, then a new receipt, a JPEG, PNG or PDF (HEIC refused with words before anything
  goes up) typed with its total and date starting from the line, sent with the line so its payment is drafted too. A line whose draft waits or is refused (`refuses`) has *Change the booking* first and *Reject the booking* and *Not
  something to book* under ⋯; a ready line has *Book* alone, and ⋯ beside it with those when it carries
  non-refusal `look` notes (keeping *Book* usable) or once *Book* was refused. A draft's subtitle reads `origin` while
  unedited and “Changed by hand” once edited (below minor 36 it keeps the earlier subtitle), with any live `look`
  reasons, `readyNotes` (from minor 37) and bank-line `notes` (`before_start`, `closed_period`, `settled_reference`,
  `batch_line`) underneath. Lines before the business's first day or in a closed month offer only *Not something to
  book*; *Propose a booking* sends `expectedDraft` from minor 36. In the form, a bank draft's line on the bank
  account (the one on a bank account that names the statement line, else the first on one of the business's bank
  accounts) is shown but can't be changed or taken out. *Propose a booking* on a line in another currency than the
  business's asks the exchange rate first and sends it (`fxRate`). A line's draft is named so it reads apart from the
  invoice it pays (“Paid {party} · {number}”, “From {party}”; `draftTitle`); a line without one whose invoice waits in
  To do says “Probably invoice {number}: book this document first, then pay it here” (below minor 37: “Probably invoice
  {number}, which waits for you”), linked to it (it reads To do's `look` rows, from minor 93 the bank lines' own list
  `only: 'bank'`, where such a line keeps its row). Settings' bank account form shows and keeps the
  account's currency (a new one starts in the business's own).
- **Reports → All bookings** (`report=bookings`, `JournalTab` inside Reports, without a picker of its own):
  entries, a reversal with the owner's reason, and drafts that wait, each with *Change* (the same form), keeping
  “Proposed by Whombat” from `madeBy`, showing any live `look` reasons beside *Book* and disabling *Book* when
  `refuses` is true.
  Entries and drafts each come a page at a time with their own *Show more* and the box's count of all of them; the
  months to choose reach back to the business's first day. *Where it came from* opens an entry's trail: who approved
  it and when, its document, its bank lines, its import and its files to save. *New entry* takes a VAT code per line,
  so a VAT settlement marks its VAT-account lines `none`; it refuses a negative amount as the draft's form does, and a
  line made before the chart came books the account its choice shows. Amounts are in the business's own currency. A
  draft's title tells an invoice (“Invoice from {party} · {number}”) from its payment (“Paid {party} · {number}”).
- **Reports**: one business's (the header's, passed as `admin`), in four top-level views (a select at phone width),
  with the period picker, a visible *Download package* button (`usePackageDownload`; a year on the VAT return, Compare,
  the Opgaaf ICP or the list a yearly return opened is packaged as that calendar year, `vatYear`, from minor 109) and
  `⋯` (CSV) at its right, which wrap at phone width:
  *Profit and loss* (the default, omitting zero-net lines), *VAT return* (with the *Ready for your accountant* checklist
  from minor 109, the same as Overview's with the same due day, the deadlines' own for the period: also for a return
  Whombat doesn't draft, under the cash scheme or a mixed or split scheme, while the period has one; it leaves the
  package to the bar's button and says the VAT guesses in place of the return's own notice; the debit/credit
  settlement preview folded behind *Accounting details*, and threshold cards shown only from 70 % of a limit, once
  crossed, or while active/flagged, their rows putting figures and controls under the text at phone width), *Open
  invoices* (*Money coming in* and *Bills to pay*),
  and *For your accountant* (sub-views: *Accountant’s list* via `AccountantReport.tsx`, over a VAT period's own days
  (`listRange`, also across a fiscal year's first day; a year is the fiscal year, except a yearly VAT return's, which a
  checklist's *See them* marks with `vatYear` and the list reads January to December until another period or business is
  chosen; a year across two names both), a payment waiting on suspense opening
  its booking in *All bookings*, with its year-end checklists above it once To do asks for them and below it while
  their year still runs, and, from minor 108, a notice counting the bookings whose VAT is a guess (for the accountant to
  check, or the owner where they file; so says the VAT return's, and its filing panel's items to check) and “VAT is a guess” on each, *Account totals*, *All bookings*, *With your accountant*, and *Opgaaf ICP* shown only when the business has
  EU B2B sales or ICP settings; every legacy `?report=` address keeps working). Under *Accountant’s list*,
  `YearEnd.tsx` renders one card per fiscal year, which from minor 97 says while the year
  runs that the owner can fill it in now and the day To do asks for it (`yearEndAsksOn`), with the form's questions as yes/no and
  choice buttons pressed again to clear, number, amount, day and text fields, a BV's current account (so far, until
  31 December has ended) with its notes, or the owner's own 31 December figure when the chart has no account for it or
  the books start after that day, *Save* (off while nothing changed) and *Handed to my accountant* or *Not handed over
  yet*; the dividend's day field offers only the fiscal year's days, and a day typed outside them is marked on it
  (`badDividendDay`). Numbers stay as typed and are read in the page's notation (`yearEndForm.ts`): a count that isn't a
  whole number in range, or an amount below zero, is an error on its field, and only fields on screen are checked or
  sent (no follow-up its answer no longer asks). A save sends only the fields the owner changed, against the version,
  legal form, currency and first day the form started from; its answer goes into the cached lists, but never over a
  later version nor over a copy of its own version, which was read after it (`putFinanceYearEnd`), and the form then
  stands on the newest checklist the lists hold (`afterYearEndSave`), with what the owner typed while the save was on
  its way on top, still to be saved. From a press on the handover button until the list is read again after it
  (`rereadFinanceYearEnd`) the inputs, *Save* and the handover button are locked, as that read can take the card off
  the period. When another device saved first or Settings changed the form, currency or year, the form keeps the
  owner's typing over the checklist as it is now (read tolerantly; a late refusal never over a later read) and shows
  the stale notice. A currency or year changed that way is named with its old and new value, and the figures typed
  before it wait on their fields until the owner types each again or keeps them (`moved`, `recheck`). A legal form
  changed while the owner types is named on the card, which keeps that form's questions until the save; the answers
  they changed that the new form doesn't ask are named (`leftOutEdits`) and stay on screen with their values and the
  answer they follow until a save under it leaves them out. Answers still stored from an earlier legal form are named
  with *Clear them*, a save of their own that keeps the typing. The list keeps its cards while another period is read,
  and a card with unsaved typing whose checklist leaves the list stays and says why (the year moved or comes before
  the books, then it can't be saved, or it went to the accountant). While nobody types it follows a newer checklist or
  a changed legal form, currency or year, never the list from before a save); at
  phone width a
  select. The periods
  to choose are every VAT period and fiscal year from the business's first day to today, or to its stop day once
  stopped (`reportsLastDay`; one that stopped before its books began has no period and only the books' first fiscal
  year), and the Opgaaf ICP opens on the newest filing over that began by that day; the VAT return offers the
  business's periods begun by the box's day as the box lists them (`reportPeriods`, each by the cadence in force for
  it, whatever the filing; today's cadence on an older box or without any) and reads or exports nothing until they
  arrive. Profit and loss starts on the fiscal year, the others on the last VAT period that is over, a period carried
  into the VAT return from another report or business is kept only when it is one of those, and moving into or out of
  All bookings clears the period. Profit and
  loss (`ProfitLoss.tsx`) shows revenue, then costs, each with its total, then the profit or loss, from the balances
  (core's `profitAndLoss`), each account opening its ledger. The VAT return (`VatReturn.tsx`) answers first: what to
  pay or get back and by when (the box's row for the report's own period, `deadlinesList?period=`: its notice date,
  else the standard date of the cadence and filing in force for it, and who files it; core's `standardVatDueDate` on
  an older box; none in a period whose days are all KOR or exempt; in a `changed` period the regular return's amount
  from its standard days, `split`, with the VAT due on its KOR or exempt days beside it and the accountant warning when
  those days booked input VAT), the VAT on sales over what was sold and the VAT to claim back, from minor 108 a line
  saying how many bookings' VAT is a guess for the accountant to check (`vatGuesses`); then “{n} lines to
  decide”, each with Open (All bookings at its month) and, on a box at session minor 33, “No VAT on it” on a cost or
  asset line whose VAT is missing or to review (`entriesSetVat`); from minor 72, under the answer, *Mark as filed*
  (`VatFiling.tsx`): what still waits, the settlement Whombat will draft and a dialog for the day, who filed, the 5g
  as filed and the bank accounts that had no movement; once filed, the settlement's state, the payment and a correction, and the purchase invoices that arrived
  after the period; then the boxes with an amount and 5g, the empty ones behind one link. Balances (a VAT period or the fiscal year, never across a year's start), an account's ledger under
  its row 200 lines at a time with *Show more* for the next page, each entry number opening the journal's *Where it came
  from* (`EntryTrail`), open items with
  their due date or how late they are (every page, `useFinanceAllOpenItems`, so each side's count and total cover all
  of them; past 50 pages of 200 it says so; one part paid says so beside its due date), the VAT return with all its
  lines to review counted and *Show more* for
  those past the first 500, and a note on the rubrics Whombat counts only in part or not,
  and the comparison with the accountant's figures (turnover and VAT on rows of their own, whole euros unless the
  figures differ by cents), with Explain, the explanation given, and a CSV of each. From `FINANCE_PERIOD_PACKAGE_MINOR`,
  Reports' `⋯` export menu also offers *Period package* beside *Export as CSV*, named by its first and last day (a
  fiscal year starting in July reads `1 Jul 2026 – 30 Jun 2027`) and following the period picker (day-range
  tabs offer both quarters and fiscal years for every filing cadence, including annual filers; a month becomes its
  quarter, and tabs without dates default to the last completed quarter), one download at a time with a bar to cancel
  it (`useFinancePeriodPackage`, `periodPackage.ts`). It streams to a file the person picks (File System Access API),
  else to a private OPFS file, else into memory up to 256 MiB (`MEMORY_PACKAGE_MAX_BYTES`, past which it says to try
  Chrome, Edge or a quarter), saves only once the stream's summary matches its bytes, and aborts the sink without
  starting the download if Reports unmounts while it is opening. The OPFS copy is removed a minute after it is saved,
  when the download fails, and, left by a closed tab, when Reports next opens after an hour. Its header counts the differences
  left to explain and those explained, names the file or two files the period's figures came from when every side
  compared has one (`comparisonSources`), names the accountant's figures that weren't supplied and each figure they
  leave out on a side they did supply (`1a · Turnover`), and shows the VAT return's lines to review beside a VAT
  match; it says everything matches, in green, only when both sides were supplied, every row was compared, nothing
  differs and nothing waits for review (`comparisonState`). While the accountant's figures are
  half imported, the comparison says they are still coming in, or that their import stopped halfway.
  The screens shown a page at a time (Documents, each To do section, an older box's questions, All bookings' entries
  and drafts, the same-as picker, the Bank's lines to book, an account's ledger, the VAT return's lines to review)
  keep their pages as one chain from the
  first (`useFinancePages`): when the books change it is read again from its first page, each page from the cursor
  the page before it gives now, and shown at once, so a line booked or backdated near the top is never shown twice or
  skipped; another business, account, period or search starts its own chain. *Show more* waits while any page of the
  chain is being read (`busy`) and never cancels that read (`more` asks for the next page with `cancelRefetch: false`),
  so it can't add a page from a cursor the new chain no longer holds.
- **Import** (`/finance/import`, `?kind=` to start on a kind, “‹ Finance” back; the business the header picks, its
  page started again when that changes): where an audit file goes (the opening balance or the
  accountant's figures) and which VAT period the
  accountant's return covers, a file's preview (a bank statement's account, balances and lines in and out, in that
  account's currency; other files' totals in the business's), then its run and progress, earlier imports with what
  each brought, and payroll runs. A failed import shows why (the file's problems when they were the cause) and *Import
  again*.

At phone width (720 px and less) the header is the title with *Add*, the tabs are a segmented row of four (Overview,
To do, Bank, and More with Documents, Reports and Import) and the picker has its own row under them. To do's rows are
cards with 44 px buttons two to a row. A document's page starts at its back link with *Approve and book* first in the
row (without its ↵) and its other actions under ⋯, tables scroll inside their cards, Reports' segments are a select,
and no page is wider than the screen.

A box below session minor 33 (`FINANCE_TODO_MINOR`) has no `finance.todo` or `finance.overview`: To do shows its open
questions by business and reason (`QuestionsTab.tsx`, a page at a time, each business's count the box's), and the
Overview each business's rows of what waits, each opening its page, without the bar or the figures.

Every read and change goes through `@whombat/client/finance`. A screen that offers accounts reads the whole chart
(`useFinanceChart`, every page of `accountsList`, at most 50 pages of 200); past that, the forms where an account is
chosen (a draft's, a new entry's, the chart editor and the bank-account form) say only the first ones can be chosen
(`ChartCut`). A refusal is said by its `details.code`; a
`stale` one shows the object as it is now. On the phone, a `/finance…` link opens the web app in the browser, except
To do's links where the phone shows Finance (The phone).

In fixture mode Finance answers from a world of its own when asked (`VITE_FIXTURE_FINANCE=seeded|new`, or
`whombat:fixture-finance` in the browser's storage): two made-up businesses with documents, a journal, bank lines,
imports and a mailbox, its dates following today. Its To do and figures come from `financeFixtureTodo.ts`, a small
stand-in for the box's grouping.

## The phone

The phone shows Finance for the box's owner while Finance is on, on a box at session minor 100 or later
(`financePhoneOn` in `apps/mobile/src/data/financePhone.ts`, read through `usePhoneFinance`): a place in the Places
sheet after Automations and before Files, and among Search's places. Everywhere else the sheet is as before and
Finance's links open the web app.

The place (`screens/finance/FinanceScreen.tsx`) has *Snap receipt* and *From your photos* first, then To do's number
from `finance.todo` with *Answer questions* (To do on the web when the phone can answer none of it), the money per
business, and links to Files' Finance folder and to Finance on the web. Each business's money is a card made by
`financeMoneyCards` from `finance.overview` through the Overview's own sums (`businessMoneyPicture` in
`@whombat/core/finance`). *Yours to spend* goes across the top once the statements' balance is known, in whole euros
rounded down as the web's (`financeWholeDown`), with an old balance's day (“Bank balance from 10 Nov”) and the accounts
without statements it leaves out under it, and less than nothing in the warning colour. Under it, two to a row (a last
one alone takes the row): in the bank and its day, an amount the statements leave unexplained in the warning colour in
the web's words (“€45.00 unexplained: a statement may be missing”), the books' part named (“€500 from the books”), “No euro balance” with the other currencies' balances when every account
is in another currency, and “No statements yet” when none has one; the result this year; the VAT of this period with to
pay or to claim back and its due day; and what to keep aside, saying how much is a rough tax estimate. A stopped
business keeps its bank and result and says when it stopped. Amounts and days are written by
`data/financeFormat.ts`, in the web's form. To do's number is the
web's: `todoCountsShown` from `@whombat/client/finance/review`, with each card switched on by the session minor the
web's To do uses (`phoneTodoCountsOn`), so a supplier's card, a group or a business's receipts count once each like the
rows (the box counts a party's payment group as one itself); under it, how many of them the phone answers in place.
From `FINANCE_PAYMENT_RULES_MINOR` (`financePaymentRulesOn`) a quiet line under it says what the owner's rules booked in
the last 30 days (`ruleBooked`, `ruleBookedWords`: “Your rules booked 3 payments since 11 Nov”, or “Whombat booked 4
payments by itself since 11 Nov” when any is a payment it paired with its invoice or a tax payment it booked) with *See
them on the web*, To do on the web, where each has *Undo*; the payments that wait two weeks for their invoice get no line.

*Snap receipt* (`screens/finance/snap.tsx`) takes a photo with the camera or up to ten from the library, makes each
a clean JPEG (`prepareFinancePhotos`, as Files does), and asks which business only when more than one trades today
(`snapChoice`), with *Not sure* sending it without one. Each goes up as `receipt` (`dossier` before
`FINANCE_RECEIPTS_MINOR`) with `useFinanceUpload`, read from the file a chunk at a time, and a short notice says where
it went (`snapDone`), or that it was already in Finance. The share screen offers the same as *Add to Finance* (`ShareToFinance.tsx`) for a share with
photos or PDFs (`financeShareFiles`), and closes when they are in.

*Answer questions* opens `screens/finance/FinanceQuestionsScreen.tsx`, To do one card at a time. `financeQuestionCards`
(`data/financeQuestions.ts`) turns To do's rows, supplier cards, business groups, receipts' cards, a supplier's
invoices' cards and a party's payment groups (as the web's To do shows them, `paymentGroupsShown`: beside everything or one business) into cards, each
with its place in To do's walk (`review`, a `ReviewEntry` under the web's key), kind, title, amount, a few facts, its
question and its answers as `PhoneAnswer`s. `orderFinanceQuestions` (`data/financeQuestionOrder.ts`) orders them with
the web's `reviewOrder` (ready rows oldest first, the cards that clear the most, the rows the next VAT return needs,
then questions before what needs a look, oldest first) and puts the cards the phone can't answer in place after the
rest; rows only a later statement or document settles stay out, as in the web's walk. The phone answers ready rows
(`finance.proposalsApprove`, `finance.bookPair`, *Book all* one at a time with one press key, passing over
`needs_look` and `draft_outdated`), “Which business?” (`finance.dossiersRoute` and `finance.dossiersAct`'s
`not_invoice` at the dossier's version read first; `private` at the version the card shows, from To do's row, offered
only when the row carries it, with a note under the answers that Whombat leaves the supplier's next invoices alone when
they don't name one of the businesses, none for a sale), a group (`finance.dossiersAnswerGroup`), a supplier's category
(`finance.supplierChoice`, its hint saying where a suggestion comes from, `suggestedFrom`; the card starts at the
suggestion `supplierAdvice` gives, which leaves out a *Private* only from Whombat's list; *Private* only on a card
that suggests it or nothing, with that note, and so on a group of one supplier's documents), how a receipt or invoice
was paid, asked in the sentence its page on the web says first (`askSentence`, `@whombat/client/finance/standing`)
(`finance.itemAnswer`, with `itemAnswerChoices`' answers and order from `@whombat/client/finance/review`, the web's
too: *Business card* first from minor 108, what the owner already said first of all), a business's receipts at once on
a box from minor 108 (`receiptGroups`: *Business card*, *My own money* or *Cash*, alike as on the web's card, through
`finance.itemAnswers` for every receipt the card lists, with its item and open amount, `receiptGroupItems`; the first three by name and “and {n}
more” opening the rest, so every receipt the answer sends can be seen first; *My own money* off while one can't
take it; leaving some out opens To do on the web), a supplier's invoices at once on a box from minor 113
(`invoiceGroups`: the supplier, how many invoices and the months they span, the business's bank statements line, the
oldest three by number and “and {n} more”, and *Paid with my own money*, the business's cash where it has a cash box
and *Not paid yet* through `finance.itemAnswers`; a short notice, or an alert naming each invoice that changed meanwhile,
`invoiceGroupRefusals`), a party's waiting payments at once on a box from minor 107
(`paymentGroups`: the party, a card payment's by its shop and place, how many, the total, the days they span, the
business when there are several, what Whombat knows of the party and the newest three, “and {n} more” opening the
rest of those the answer sends; the party's last answer or its
rule's in one press when it needs nothing more, sent for every payment the group lists through
`finance.bankAnswerGroup` with `groupOneTap` from `@whombat/client/finance/payments`, the web's too; “Also for new
payments from {party}” a switch beside it, off on each card and shown only beside an answer that can be a rule, adding
`remember`; a short notice with how many were answered, or an alert naming each payment it couldn't answer with its day,
amount and why, `paymentGroupRefusals`; a party without such an answer, and leaving some out, open the group on the
web's To do; a row a group stands for is asked only in its group) and a payment's answers that need no form
(`finance.bankAnswer`; the sure answer first, then the party's last answer from `paymentHint` in one press when it needs
nothing more, then those `finance.bankAnswers` lists for the line, the last answer kept only while that list offers it
and first of it when it needs a form; its facts the card's shop and moment, the last answer or why its rule left it, the
invoice it probably pays, `paymentHintFacts`). A payment's first answer is drawn as the main button only when
Whombat knows it: the sure answer, the invoice it pays, or the party's rule or last answer, but not when the rule held
this payment back (anything but the payment coming before it), when the last answer was *Decide later*, or once the
payment's invoice asks (`suggestionKnown`; the card keeps that answer first, `suggestedPlain`); otherwise every answer
looks the same. A party's payments' card draws its one-press answer by the same rule, read from the group's hint. Any other card says what it needs and opens on the web. An answer's
`sameWay` or `sameSupplier` offer becomes the next card, and *Yes* sends it back (`finance.bankAnswerSame`,
`finance.dossiersSameSupplier`, with the invoices' versions; a *Private* offer without them is no card). Every answer reads Finance again (`useFinanceChange`); the screen keeps only which cards
were answered or skipped, for *Previous* and the count.

The questions screen reads and answers through pieces it shares with Chat (`screens/finance/useFinanceAnswer.ts`):
`useFinanceQuestionCards` reads To do and the businesses and makes the cards, `useQuickAnswers` adds a payment's quick
answers once read, and `useFinanceAnswer` sends a button's answer and hands on the offer it brings back; the card itself
is `QuestionView` (`screens/finance/QuestionView.tsx`).

A Finance question the assistant shows in the owner's Chat (a `finance_question` card, “The assistant”) is drawn under
its message by `screens/finance/FinanceQuestionChatCard.tsx`, from `ChatItem.financeQuestion` (`data/messages.ts`),
while the phone shows Finance; elsewhere its words show alone. It reads To do as the questions screen does, unfiltered,
and `chatQuestionState` (`data/financeChatQuestion.ts`) finds the card whose key is the message's `entry`: drawn with
`QuestionView` and answered through `useFinanceAnswer`, so a press is the questions screen's own command, with *Open on
the web* under a card the phone answers in place. An offer to answer the rest the same way takes the question's place in
the card until it is answered. Under the facts it lists the documents the question is about (`dossierIds`), each read
with `finance.dossiersGet` and written by `questionDocumentRow` (who it is from, the customer for a sale, its day and
number, its amount), the first five and “Show all {n}”, each opening its original through the share sheet as Files'
Finance folder does (`useOpenFinanceDocument`); a card's own list of receipts or invoices that names only those
documents is left out (`listShownBelow`). A question To do still holds that the phone has no card for (a setup fact,
documents from before the books start), or a row that may be past To do's first page, says it is answered on the web,
with *Open on the web*. Once To do no longer holds it, the card is a check and “Answered” with the documents still listed
and openable; after a press in the card its buttons wait while To do is read again. Loading is one quiet line, a failed
read one line with *Try again*.

A Finance Inbox item's *Open* goes through `openHref`: while the owner's navigator bridge (`FinanceLinkBridge`) says
the phone shows Finance, `phoneFinanceUrl` (`navigation/financeLinks.ts`) turns a To do link (`/finance/todo` or
`/finance/questions`, with a well-formed `admin`, `reason` or `only=bank`) into `whombat://finance/questions?…`, the
questions with the same filters. `only=overdue`, `only=deadlines`, any other Finance page and another Whombat's Finance
in All Whombats open the web app (`financeWebUrl`).

The demo world has Finance only when asked (`EXPO_PUBLIC_WHOMBAT_FINANCE=1`, or `finance: true` for
`createFixtureServer`): `fixtures/finance.ts` holds two made-up businesses, their figures (one keeping a rough tax
estimate aside), and a To do with each kind
of card the phone answers (a business's four receipts, a party's four payments with a last answer and a shop's card
payments without one, a payment whose last answer goes first, what the rules booked lately), counted as a box counts it
(rows, and each payment group as one), its answers changing what it holds. It also answers `me.get` with Mara as the burrow's
owner, which the rest of the demo world leaves unanswered and Finance needs to know. With it, Mara's Chat has a thread
where Neo asks which business the documents addressed to her are for, as To do's group card (`fixtures/chatChannel.ts`),
and each document's read has an original.

## Tests

`imports.int.test.ts` runs every kind of import through the routes. It covers:

- the same file twice, another file with the same figures, and a definitive balance after a provisional one;
- open items, read a page of one at a time with the same item on both sides, and an audit file's month-end balances
  tied to the books to the cent after a month is closed;
- two exports of one year as the accountant's figures: one that failed starts over when run again, one stopped
  meanwhile is refused when it goes on, and the comparison waits while one is half done, but not for months a later
  export replaced, and reads in one snapshot when a chunk commits between its two reads;
- an audit file of another business or currency refused on the preview and when it runs, one that names nothing to
  compare, one without a currency for books in yen, and open items on an account without the receivables role;
- the same statements twice, balanced statements with their preview figures, a gap, and an unknown IBAN;
- a payroll run stored once with one draft, and a VAT return replaced;
- an import stopped mid-run that goes on after a restart, when Finance is turned on again, and when Run is pressed
  again;
- members and admins refused, and events without figures, names or IBANs.

`imports-binding.int.test.ts` checks what binds an import to its preview: a CSV uploaded for another business, a
business changed before Run and between two chunks, two opening balances of one day (one failed, one stopped mid-run),
the VAT return's periods, currency and the period and VAT id a file names, and a payroll run sent again changed.
`bank/repeats.int.test.ts` checks two statements of one day that run on (both coffees stored, in two files and in one
cut per line, and each file again adds nothing), a third one of the day imported before the second (with times and
days only), an extract inside a longer statement and an export that overlaps on its first day (repeats), three exports
of a day from the same start each adding only what is new (with times and days only), balances that can't tell
(`unclear_repeat`, refused), a smaller set of shared lines that makes the money too (refused), a chunk cut before the
statement it runs on from came in, and one cut before a statement in between came in (both refused under the lock), a
file with the afternoon first (its opening and closing, and the Bank card's order), a day that can't be ordered, and
the lines still to book behind 200 booked ones (paged, counted, with their drafts); `imports.int.test.ts` also checks an audit file
whose opening date can't be read, refused for both targets in the preview and when it runs.
`imports-identity.int.test.ts` checks a statement that stops after its first chunk and goes on, another statement under
the same reference and totals refused under the lock, a bank account's ledger account or currency or another opening
changed before Run (`stale`, then a new preview), half an opening through an open-items file or a new preview of the
failed file, an audit file stopped between its balances and its open items, a bank account's ledger account kept a bank
asset, CSVs that name another company or day, a payroll correction known by the run's own fingerprint, and one whose
original came in after its preview (refused, then said by a new preview) next to a repeat that is skipped. It also
checks a second opening file after a reversal dated later (only the difference on the opening day, each month's trial
balance) and on the day itself, an opening that starts over and counts every entry it posted, a changed run said before
200 routine warnings, changed runs past the list (`too_large`), one a preview kept but didn't show (`stale`), a
stopped payroll import previewed again that counts the runs it made as its own, two long run references alike in their
start (told apart in the preview, the look-alike refused under the lock), an earlier preview that said two of them in
the same words (a new preview first), and a stopped opening that another file made whole, run again (it corrects
nothing new).
`counterparties.int.test.ts` checks that a sighting with another VAT id or registration id is another business.
`lists.int.test.ts` checks the work lists past one page: the document still to do behind 250 booked ones, the search
by name, number and amount (in yen and in euros), the counts on the first page only, 250 questions each named on its
own page, and the drafts' and the journal's totals.
`year-end.int.test.ts` checks the year-end checklist: which years open, that To do asks for one only from the day after
its year ends in the box's time zone while Reports shows it from its last quarter, and which questions each form gets, answers
merged and cleared, a stale save by version, legal form, currency and fiscal year (also one moving the year past its
opening day, stale before not open), a dividend's day outside the year or off the calendar and one under a *No* saved
without it, a year not open and one before the books (each with its own words), a member, the assistant and an app below minor 44 refused, a BV's current account and its two notes from
posted entries (a same-day draw and repayment, an opening balance imported after a booking on its day, reversals on a
later day, within the year read before a later draw, and across a year end, the balance so far until 31 December has
ended), the owner's own 31 December figure without a current-account account (refused and left out of the CSV until
that day has ended) and when the books start after 31 December (no balance from them, on screen and in the CSV, the
most owed kept), answers outside the form kept in the stored row across a form switch, To do's rows (only from
minor 44) leaving once handed over and staying after the year rolls over until then while Reports keeps the year for
its period, a saved year from before the business came in kept on both while an empty save or cleared answers keep
none, the day it came in on the box's day, Settings
refusing to move the years and currency saved answers belong to (naming the years and another form's answers), another
form's answers named in the read and cleared by a save, the CSV rows as the report shows them with the
owner's answers and none for an app below minor 44, the handover day in the burrow's time zone, and events with
counts only.

`apps/server/src/finance/finance.int.test.ts` drives the routes against Postgres. It covers:

- the switch;
- owner only, for every handler;
- stale versions and settings history;
- the database's refusals, through raw SQL;
- posting and reversing once per key;
- archive duplicates and downloads;
- events without names or amounts.

`booking/booking.int.test.ts` covers drafts from dossiers (once only, the suspense account, defaults learned, an invoice
in another currency at the owner's rate), bank matching (a part payment, bank costs, `paid_by_other`, `bankAct`, a
waiting payment saved under another kind), each entry's trail, a closed month refusing an approval, a bank line's draft
that no longer books its statement line or pays more than is open (whatever its kind), a refund on a VAT account (also
with lines that carry no link), the assistant's edit keeping a placeholder (also after the suspense role moved), a
reverse-charge pair left at an earlier amount, a payment against an item past the exact range, a foreign bank line's
draft whose amount isn't the bank's at its rate, a reversal that can't be reversed, open items by side and past the exact range, and a statement whose lines add up past it. `ledger/bank-vat.int.test.ts` checks a foreign
reverse-charge pair at another rate than its purchase's or kept in euros against a base its lines name, an account
with a reverse-charge purchase in a closed quarter that no bank account, move or bank role can make the bank (the
return as it was), a clean one that can, the bank role kept on revenue the return would start counting, an account a
bank account books on as the bank at saving and posting, and a statement line on an account a chart edit made
something else. `ledger/sales-vat.int.test.ts` holds back a sale at 21% or 9% without its VAT or with another rate's,
posts a correct sale, a credit note, lines rounded one by one, the codes without VAT and a drafted invoice whose lines
were each rounded, and checks that the return lists a sale written before the check and a purchase whose VAT doesn't
fit, and stops listing the sale once it is reversed in the same quarter. An entry reversed in a later quarter stays
listed in its own and its reversal is listed in the later one, while the year's return lists neither; an invoice whose
lines were each rounded, reversed in the next quarter, is listed in neither. `booking/line-links.int.test.ts` checks a line's
counterparty, open item and document at saving and at posting. `booking/pairs.int.test.ts` books invoices after their
payments and checks what re-matching drafts and leaves (more than is open, dated before, a batch, a short reference,
two payments, a rejected draft, a reversed payment, two documents on one item, a payment reference, an IBAN and
amount contest, a recurring invoice, references normalised before the lock and only those lines read under it, a line
a receipt holds, as a pick or a contender), the double check on costs (both sides held, each answer, a stale answer, an
agent refused, *Same purchase* never freeing a later cost booking, a combined draft never held against its own
document, two suppliers with one invoice number, *Same purchase* with less open than the payment or kept until the
document is booked (not after a correction to another supplier or a larger total, nor after its booking was edited to
another amount, superseding a parked answer, never on a line another receipt holds), a cost saved as a memorial, an
invoice with only an amount due, *Different purchase* bound to the facts, a payment provider's payment, a paid document
(a standalone credit note once refunded, an invoice paid in one business while another business's of the same party
and number is open), a booked receipt without an item and a credit note booked on its invoice still checked, also once
the invoice is paid, a line restored between the search and the lock, `ß` in a reference, the refusal an older app
reads, and the accountant's held, amount-only and cost-answer rows: a split, part on a loan, a VAT correction after
posting) and the
cost answers (offered from their minor and on money out only, cost accounts only, the party's usual account by name
when nobody holds its IBAN, hidden and refused through the route and the command while the release gate is closed,
refused to the tax office, an own account and another business, booked on the account picked without VAT, held by the
double check also after *Same purchase*, C1's note kept on a payment after the check's window and given way only to the
check's own hold (an invoice with only an amount due) and to *Different purchase* (before and after the document is
booked, and while its payment is drafted), a posted answer linked to an invoice booked after it, and an account reclassified before approval);
`rematch.test.ts` and core's `pairs.test.ts` check the pure rules, a refund invoice among them, and `answers-cost.test.ts`
a chart with more than 300 cost accounts, the preferred one past the 300th, and one past the most a choice carries,
the preferred account kept among them. `reports/reports.int.test.ts` posts a made-up quarter and checks its VAT return
against figures worked out by hand, the balances and ledger, the comparison's differences, the accountant's return,
the CSV files, and the refusals for books kept in another currency. `reports/zip-stream.test.ts`,
`reports/exif-strip.test.ts` and `reports/package.test.ts` check the ZIP against a strict reader and the independent
ones installed (Python's `zipfile`, `unzip`, Java's `jar`), ZIP64, photo cleaning with orientation kept (metadata in
a JPEG's thumbnail, a HEIF's padding, properties, names, references and embedded images too, a real encoder's AVIF
with a private name and an iPhone's HEIC layout), a 50 MiB
original streamed with one chunk held at a time, the period tiling, file names within 255 bytes and the reasons in
English and Dutch. `reports/package.int.test.ts` downloads a quarter's and a year's package and checks the owner-only
refusal, a switch-off cut mid-stream, books in another currency (with a Dutch manifest), a file missing on disk, the `extraSections` hook, and that a package of many originals streams with
bounded memory. `reports/package-periods.int.test.ts` checks a fiscal year starting in July, differences as Compare
shows them now (and waiting while an import is under way), an explanation the release before writes, an explained
balance after a cadence change (also when its figures come back after Compare reopened it) and in an annual filer's
quarter, a year of more entries, bank-linked entries and open invoices than a query takes parameters,
names traced only through the package's own business, originals left out with their reason, and an older app refused
the package while its CSV exports still work.

`fx/ecb-rates.int.test.ts` keeps the ECB's rates against recorded answers of its data service, never the network:
nothing asked while Finance is off or only a receipt is in another currency, a currency's history once in pages and a
ready invoice drafted at its date's rate, a day left open until its quote is in, a working day skipped between two
quotes, a Saturday invoice at Friday's rate before 17:00 and no request on a weekend, a Sunday invoice at Friday's
rate, a currency the ECB doesn't quote, failed and unreadable answers, the hourly and the soon round at once and Finance
switched off during one, the hand-off per currency and none for a receipt, a rate the owner gives on the draft and the
ECB's again, the refusals (a split line, a rate too large, an own rate too small), a reverse-charge pair and a VAT line
that comes back, approval at the draft's own rate, and credit notes at their invoice's rate (a full credit, one that
would pass what is open after a payment, a raised and a lowered rate, amounts typed in euros, the owner's rate when
drafting, and a credit note drafted before its invoice is booked at another rate).
`fx/ecb-older-apps.int.test.ts` covers the stale answers to an app below minor 45. `fx/fx.test.ts` covers reading the
answer, the pages, when a day is covered and what a round asks; core's `finance/fx.test.ts` the rounding, the ECB's
working days, the pick across weekends and holidays (never across a working day without its quote) and the conversion,
a reverse-charge pair that comes back, and its refusals; the web's
`ecbRates.test.tsx` the document page's ECB line, the own rate after a reject, *Change rate* and its refusals, its
minor and the To do note.

`documents/documents.int.test.ts` drives documents into dossiers: broken files and scans, a PDF and its UBL file as
one dossier (not in another currency, and without a number only alone in their mail), the same number at two
businesses and twice at one, a credit note's link (only within its business and side, and taken again when it moves),
staging with its grouped Inbox item until the owner answers, stale changes, a currency changed without its amounts or
with only some given anew, a
business whose VAT id changed (changes saved out of their days' order, and a corrected invoice day routed again), the
round after a restart, abandoned uploads and one whose reservation ran out while it was staged, and owner only.
`documents/copies.int.test.ts` covers the copies Finance settles: an invoice and its payment receipt from one mail in
either order (one live invoice, its receipt the copy, one draft), waiting for a business and then placed, another
amount still asking, an older reader's copies under one cut number put right by the round once, a person's copies and
an accepted pair left alone, a booked receipt kept, and an asking copy planned again when its original's number
changes; `copies.test.ts` the rules themselves.

`settings-history.int.test.ts` covers what settings keep once booked: an account's kind, a role that open items, a
VAT return or an earlier year's result read, a role whose balance a closed month carries, the start date (also while
an opening import is unfinished), no month closed while an opening import is half done, a bank account booked only on
a bank asset, a stale bank account change, and a bank account's IBAN, currency and ledger account once a statement is
in. `roles-hidden.int.test.ts` checks the contract-schema inventory of every route and assistant read carrying
`AccountRole`, VAT return and balance parity across minors after future roles are stored, hidden-role preservation
and `role_hidden` refusals on chart saves and assistant cards, and `FINANCE_ROLES_SCHEMA` in `runtime_releases`
(with `roles.test.ts` beside it). `reports/snapshots.int.test.ts` lands a write between two of a report's reads (`test/after-first.ts`) and checks
that the trial balance, a ledger page (its account too), the chart with its version and a CSV file each read one
moment, that a ledger
file holds every line past one page, and that a file past its line limit is refused. `switch-off.int.test.ts` checks
that a read switched off while it read answers `finance_off` and that a download still sending stops with `forbidden`.

`sessions.int.test.ts` drives Finance over a real session: members and admins have no op and no stream, and the owner
uploads twice and downloads. The pure parts have unit tests beside them, and `routes/routes.test.ts` checks that
every endpoint has exactly one route.

`assistant/tools.int.test.ts` drives the assistant's tools in the owner's turn: the overview and a document's text,
fields with their source (refused without the words, with words the page doesn't have, or a page the document
lacks), a currency corrected with its amounts, a memorial draft, and a posting asked on a card, checked for its words, and approved by the
owner. It also checks the tools are missing and refused in a member's, a capped, a channel's, a branch room's, an
automation's and a self-woken turn and while Finance is off, that a retry counts only when its first turn did, that the
events carry no figures or names, that a card shows every line and its version and keeps its words out of the Inbox,
search, a member's copy and a no's signed note, that a Finance session goes on only in a Finance turn, that a turn
others read along with gets `pastSessions: false` once Finance was on (also after it is turned off), that a session a
Finance tool was called in gets `memoryWrites: false`, that a card is said yes to only on the approval (the Inbox
offers Open with the fixed line, *Approve later* is refused, the work list asks no yes and shows none of its words),
that a read switched off while it read answers `finance_off`,
that a draft with problems gets no card, that a card to mark a document in another currency ready names its rate (a
rate of zero is refused before it) and its yes drafts as the assistant, and that
Finance's signers run only their own commands. `assistant/cards.int.test.ts` checks that a booking card names a line's
amount in another currency and its rate, that an accounts card lists every account with what changes, that a bank
account card shows its currency and what a change changes, that each changed field of an account with long names has
a line of its own, whole, and that a yes to a card whose facts changed since (an account renamed, a value a change
starts from) is refused while one asked again goes through. `assistant/card-lines.test.ts` checks the lines a card's
words go on over and the digest a yes is bound to. The web's `accountsModal.test.tsx` checks the chart dialog saves against the
chart it showed. `mcp/served.test.ts` checks where the tools are served, and
`mcp/failure-log.test.ts` what a failure logs. The policy's tests (`hermes/policy.test.ts`, `digger/digger.test.ts`)
and Digger's (`turn-runner.test.ts`) check that such a turn's `session_search` is refused, and that Digger neither
offers nor names it; `turn-runner.test.ts` also checks that a turn that ran a Finance tool writes no memory and is not
reviewed, and one that didn't is. Digger’s `tools/policy.test.ts` covers skill files too. `runtime/finance-view.int.test.ts` checks what makes a Finance answer (a reply after a
Finance call, a reminder in that thread), that a turn with one in view or after a yes to a Finance card gets
`memoryWrites: false`, that every turn, the owner's Chat included, gets `pastSessions: false` once Finance was here, and that
a Finance answer is never indexed, reads as one line from another thread or a channel, and is told by its fixed line,
that an answer at the edge of a flat room's window stays in view when a newer message pushes it out, and that such a
turn reports no change and keeps its chat's title. `mcp/finance-turn.int.test.ts` checks that from a turn's first Finance
call every other tool of Whombat's is refused before it does anything and leaves rows without words, that such a turn
posts only in its own Chat, that one becomes so when it reads an answer or a file on one that came into its thread after
it started, and that answer and every later one say so in `_meta`, that the server keeps a runner's rows of such a turn
without words, that a turn with an answer in its window is one from its start and its session stays one
after the window moved on (carried on only by a turn served Finance), that its prompt reads a room's answer as one
line, that a desk follow-up reads a phone's Finance answer in its thread as the line in its prompt and its reads, without
its file, marked or not, and that its failure keeps no detail and posts no words; `mcp/finance-turn.test.ts` checks the
list, the code a row keeps, the logs and the stored error. Digger's policy tests check the short
list from the start, from the first Finance call and from the `_meta` mark (Digger's `tools/mcp.test.ts` and
`turn-runner.test.ts`, which also checks that every result is flagged, the loop's own refusals and a turn's first local
read included, and `wire-bounds.test.ts`), and the
runner's `activity.test.ts` its bare rows, from a flagged result too. `backups/look/look.int.test.ts` brings a chat back from a backup
whose messages have no Finance column, and `backups/backup-file.int.test.ts` that a file with the mark is schema 9.
`backups/finance-homes.int.test.ts` checks that a home packed after Finance came on carries the mark and that a restore
has committed the switch's row before the runner puts the home back. `desk/desk.int.test.ts` checks that the Desk
Display shows a Finance card without its words or a yes, and `desk/finance.int.test.ts` that a desk question is served
no Finance while the same words typed in Chat are, and that a Finance answer in a desk conversation is shown and said
as the line with no step of its turn; also that a desk follow-up deleted while its turn runs, and a retry of a desk
turn after its question is deleted, still get none, that a phone turn in that thread keeps Finance, that desk and phone
requests neither queue together nor join each other's running turn, and that an older turn without a stored origin
gets none once its question is gone. `shares/shares.int.test.ts` checks a link's line, pictures and title (also for
a link from a later reply under a Finance answer, and a Finance answer's file another reply lists),
`domain/finance-posts.int.test.ts` the same words said again and a reaction's event and automations, and
`files/finance-files.int.test.ts` who reads a Finance answer's file, Files and a backup's Files list, also once the
answer or its thread is deleted, and that any other saved file stays as it was.
`automations/finance-out.int.test.ts` checks that an automation's agent step answering in the owner's Chat hands a
channel post the line and no file, that a file with the mark of its own is copied neither from a step nor from what
started a run, and that a run's Finance question becomes the line on its card. The web's
`needsYou.test.tsx` checks that its Inbox offers only *Open approval*.

`mail/intake.int.test.ts` drives the mail intake on the fake Gmail. It covers:

- labels in, mail outside the label never read, a label put on later;
- a stop between storing and moving on, a forgotten history, a renumbered message;
- retries and gone messages in the counts until marked dealt with, attachments too large, refused, empty or gone,
  backfill, Finance off;
- a message with more than 50 documents, a source moved to another folder, a changed attachment under a reused
  Message-ID, and a read that lands after the owner changed the source's start day or moved it away and back;
- Looks ahead's exclusion;
- members, admins and Outlook refused.

`connectors/gmail-folders.test.ts` and `connectors/imap/folder-reader.test.ts` check the label and folder reading.
Core's `finance/mail.test.ts` checks what reads like an invoice: a deed with an invoice word on a later page, minutes,
annual accounts and contracts in Dutch and English, a real invoice that names a deed in a line item, the first page with
text, and a bill's word further on only with an invoice's totals. `documents/aside-after-update.int.test.ts` runs the
pass once after the update: an untouched deed from the inbox is put aside, signed by Finance; one the owner reopened, a
real invoice and a deed from the owner's own label stay; the owner's *Reopen* holds.

`receipts/receipts.int.test.ts` adds a receipt (in the business it was added in; HEIC refused before anything is
stored), types one (its account, the template's account added beside a chart that holds the code, VAT the total can't
hold refused), pays one from a bank line and books the payment once the receipt is booked, and answers the own-money
question each way (own money, the cash box given its role, not a receipt, later, fuel's VAT taken out only on approval
and left in when the draft is edited to the cash box, a stale amount refused, nothing below minor 62).
`receipts-paid.int.test.ts` covers when the question asks (a bank line of the amount that can pay, an invoice paid
after its due day, a receipt in pounds paid privately in the euros booked, gaps and closed accounts, a second account opened later and one that had money before its first
statement, *Later* pressed late with every account closed and To do on the business's own day, a stale
tab, the `cash` gate and history, `Kas` with a closed month or VAT on it as Settings decides, an eenmanszaak's own
money, fuel of a closed month), and `receipts-follow.int.test.ts` one receipt with one payment (double use, a line kept
for its receipt, a re-uploaded file, the payment following edits, rejects and a receipt drafted later and the link
ending; a held line set aside, booked and reversed, paired elsewhere by *Make a booking* or the matcher, freed by its receipt marked not an invoice or a duplicate, picked from a list or pointed to, with the holder named), *Book all* with `bookAfter`, a receipt PDF never drafted from its reading, the currency asked and kept in its
decimals, a hotel bill (its food required, one rate), a shop placed abroad by its own receipt, by a later edit and by a PDF typed before it was read, `typeFirst`, a closed month, the accountant's list in the euros booked, the typing counts and the previous
minor's schemas and refusals. Core's `finance/receipts.test.ts` covers the VAT rules and each account's days, `client`'s
`finance/photo.test.ts` the metadata a photo loses and the pictures drawn again or refused, the phone's
`financeFiles.test.ts` a chosen file told by its bytes, and the web's `receiptModel.test.ts` the form (a hotel bill
through `changeReceiptForm`, the printed rates, the currency and its decimals), the own-money row, an invoice's
*Pays an invoice* and *Book all*'s run (`bookAll.ts`).

On the web, `features/finance/*.test.ts` cover the formatters, the screens' reducers and who sees Finance,
`financeFixtures.test.ts` parses every fixture answer against its contract, and `finance.test.tsx` drives the place,
the switch, the Inbox's link and the Import tab's choices through the whole app. `lastForms.test.tsx` checks that
open invoices count every page, that the page's field form and its rejection save against what they opened, and that a
chart longer than Whombat reads says so where an account is chosen. `amounts.test.tsx` saves three-decimal amounts
unchanged from the field form and a new entry in English and Dutch, and corrects an invoice's currency.
`yearEnd.test.tsx` checks To do's year-end rows once the year is over, the line that lets the owner start early while it
runs (and none for an older box), the checklist's BV questions, a save of only the owner's changes with
the version and legal form read and the handover, a save after another device saved first (refused, typing kept, the
stale notice), a save held back with typing during it and the list's refresh held back after it (the saved answers
and the typing stay, and the next save goes from the saved version), a save under a legal form changed elsewhere with
and without a refresh (refused, typing kept, a salary an eenmanszaak isn't asked named and left out by the second
save), a dividend amount changed under a saved *Yes* kept on screen across a legal-form change until the save that
leaves it out, a currency or fiscal year changed elsewhere (named, the typed salary held until typed again or kept), a
checklist leaving the list while typed in (a moved year, a handover elsewhere: kept and why), a late save's answer
after a newer read of a later or the same version (the cache and the form keep the newer, also while typing), inputs
and buttons locked while a handover and the read after it are held, another form's answers named and cleared,
Settings naming the year whose answers keep it, a dividend day outside the year marked and one under a *No* not sent,
no save while nothing changed, the form following a legal form changed
elsewhere while nobody types,
amounts it can't read or below zero, a Dutch “122,5” kept and refused as a count in kilometres, a hidden amount that
doesn't block a save, the dividend's day bounded by the fiscal year, the owner's own 31 December figure asked only once
that day has passed (and when the books start after it) and sent in minor units, and that an older box shows neither and is never asked; `yearEndForm.test.ts` the form's number reading, what a save
sends, which edits another legal form leaves out, how a newer checklist (also by currency or year) keeps the owner's
edits and an older one is never taken, and how a save's answer keeps what was typed while it was on its way and never
goes back past a later checklist.
`periodPackage.test.tsx` covers Reports' period package: the period it follows and the days it names (a July fiscal
year too), the minor it needs, saving to disk,
OPFS or memory (with its limit), the OPFS copy removed, nothing saved without the stream's summary, cancel, one
download at a time, and Dutch copy. `icp-kor.int.test.ts`, `icp-dated.int.test.ts`, `kor-end.int.test.ts`,
`kor-lines.int.test.ts`, `icp.test.ts`, `vat-thresholds.test.ts`, `kor-crossing.test.ts`, `icp-kor-decode.test.ts` and
`icpKor.test.tsx` cover migration `0102` settings, Opgaaf ICP goods/services/box 3b/€50k crossing quarter/yearly
permit, settings changed partway through a year, KOR €20k turnover per sales line and owner-confirmed KOR end, EU-KOR
€100k quarterly turnover report, €10k EU distance sales, credits placed with their sale, `icpPackageSection` parity,
Overview notes, count-only Inbox alerts, assistant tools, older apps, and minor-72 tolerant decoding. Ending KOR gives an
untouched receipt draft from that day its VAT back (`receipts.int.test.ts`), and a line the bank link brings in that is
booked straight to revenue after KOR ended is held like any bank booking (`bank-link-owner.int.test.ts`).
