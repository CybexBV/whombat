/**
 * One document (`/finance/documents/<id>`; Whombat finance.md): the original on the left, and on the right what gets
 * booked (the lines in plain words, the payment it is matched with, the checks as chips), what was read with where each
 * field came from, and its business (with why, in one sentence) or the question which one, which then comes first, with
 * Private as an answer on a box that takes it.
 * Approve and book is the one primary button and the last in the title row, there only when the checks pass and the
 * booking balances; Not an invoice is a quiet button beside it, the rest under ⋯. Opened from To do, the page steps
 * through To do's documents and approving opens the next one. A change refused because the document changed elsewhere
 * shows the document as it is now, and says so.
 */
import { Link, useSearch } from '@tanstack/react-router';
import { financeRefusal } from '@whombat/client/finance';
import {
  useApproveProposal,
  useFinanceChange,
  useFinanceDossier,
  useFinanceDossierArrival,
  useFinancePages,
  useFinanceProposal,
} from '@whombat/client/finance/react';
import { useSessionProtocol, useTheAgent } from '@whombat/client/react';
import type {
  DossierKind,
  FinanceAdministration,
  FinanceBusinessReasons,
  FinanceDossier,
  FinancePaidFrom,
  FinanceProposal,
  InvoiceFields,
} from '@whombat/core';
import { api, FINANCE_SEARCH_MAX } from '@whombat/core/contracts';
import { CURRENCY_EXPONENTS, currencyExponent } from '@whombat/core/finance';
import {
  FINANCE_AI_READING_MINOR,
  FINANCE_AI_SHARED_MAIL_MINOR,
  FINANCE_DOCUMENT_GUESSES_MINOR,
  FINANCE_ICP_MINOR,
  FINANCE_PRIVATE_MINOR,
  FINANCE_RATES_BEFORE_START_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_SUPPLIER_HINT_MINOR,
  FINANCE_VAT_FILED_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { Building2, Check, CornerDownLeft, Ellipsis, Search } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import {
  canOfferReadWithAi,
  dossierHasUnconfirmedAi,
  dossierSharedAiNotice,
  formatBusinessList,
  hasAiFieldSuggestions,
  receiptAiWaits,
  withAiShown,
} from './aiReadingModel';
import { useBusinessGroupsOn } from './BusinessGroups';
import groups from './BusinessGroups.module.css';
import { copyFactsOf, copyQuestion, offersKeepBoth } from './copyModel';
import { arrivalCard, DossierArrival } from './DossierArrival';
import { DossierCrumb, useEnterApproves, useOpenFromTodo, useTodoSteps } from './DossierSteps';
import { EndKorDialog } from './EndKor';
import pg from './FinancePages.module.css';
import { type FinanceFormat, useFinanceFormat } from './format';
import { lookReasonText, lookWordFormat, readyNoteText } from './lookWords';
import {
  bookingTotals,
  checkLines,
  decimalText,
  dossierChip,
  fieldRows,
  fieldsInCurrency,
  retypedAmount,
  sourceMark,
  typedAmount,
} from './model';
import { Original, shownDocument } from './Original';
import {
  ChoiceList,
  ChoiceOption,
  DossierLink,
  EmptyCard,
  FinanceModal,
  fin,
  Notice,
  Refusal,
  SourceMarker,
  StatusChip,
  today,
} from './parts';
import { ReceiptModal } from './ReceiptModal';
import {
  type SameSupplierAsk,
  SameSupplierOffer,
  sameSupplierAsk,
  useSameSupplierOn,
} from './SameSupplierOffer';
import type { FinanceSearch } from './search';
import { useSettled } from './settled';
import { supplierHintLine } from './supplierHintModel';
import { WhatGetsBooked } from './WhatGetsBooked';
import {
  businessesOn,
  buyerPointers,
  likelyChoice,
  privateMarksSupplier,
  reasonLines,
} from './whichBusinessModel';

const f = api.finance;

export function DossierScreen({
  burrow,
  dossierId,
  admins,
}: {
  burrow: string;
  dossierId: string;
  admins: FinanceAdministration[];
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const { words } = useTheAgent(burrow);
  const search = useSearch({ strict: false }) as FinanceSearch;
  const fromTodo = search.from === 'todo';
  const step = useTodoSteps(burrow, dossierId, search);
  const openFromTodo = useOpenFromTodo(search);
  const query = useFinanceDossier({ params: { burrow, dossierId } });
  const dossier = query.data?.dossier;
  const proposalQuery = useFinanceProposal(
    dossier?.proposalId ? { params: { burrow, proposalId: dossier.proposalId } } : null,
  );
  const proposal = proposalQuery.data?.proposal ?? null;
  // The document it may be a copy of: what the copy question says, and whether *Not a duplicate* is taken.
  const originalQuery = useFinanceDossier(
    dossier?.duplicateOf ? { params: { burrow, dossierId: dossier.duplicateOf } } : null,
  );
  const original = originalQuery.data?.dossier ?? null;
  const [field, setField] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [sameAs, setSameAs] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [more, setMore] = useState(false);
  const [confirmKorEndDay, setConfirmKorEndDay] = useState<string | null>(null);
  const act = useFinanceChange(burrow, f.dossiersAct);
  const route = useFinanceChange(burrow, f.dossiersRoute);
  const readAi = useFinanceChange(burrow, f.dossiersReadWithAi);
  // The box's suggestion of who it is from, saved as the owner's own name for its supplier.
  const useName = useFinanceChange(burrow, f.dossiersUpdateFields);
  const approve = useApproveProposal(burrow);
  // The owner's choice that settles a draft held for VAT put in the cost on a KOR or exempt day.
  const keepVat = useFinanceChange(burrow, f.proposalsUpdate);
  const protocol = useSessionProtocol();
  const privateOn = protocolAtLeast(protocol, FINANCE_PRIVATE_MINOR);
  const receiptsOn = protocolAtLeast(protocol, FINANCE_RECEIPTS_MINOR);
  const aiReadingMinor = protocolAtLeast(protocol, FINANCE_AI_READING_MINOR);
  const sharedAiMinor = protocolAtLeast(protocol, FINANCE_AI_SHARED_MAIL_MINOR);
  const ratesBeforeStartOn = protocolAtLeast(protocol, FINANCE_RATES_BEFORE_START_MINOR);
  const supplierHintOn = protocolAtLeast(protocol, FINANCE_SUPPLIER_HINT_MINOR);
  const reasonsOn = protocolAtLeast(protocol, FINANCE_DOCUMENT_GUESSES_MINOR);
  const [typing, setTyping] = useState(false);
  // After the owner answered “Which business?” here: the offer to do the same for the supplier's other invoices.
  const sameOn = useSameSupplierOn();
  const [same, setSame] = useState<SameSupplierAsk | null>(null);
  // A newer box lets Whombat's own untouched draft go with *Private*, takes *Private* for an invoice already in a
  // business (it leaves it), and tells the payment of an invoice that waits for “Which business?”.
  const groupsOn = useBusinessGroupsOn();
  // The day a purchase invoice arrived decides its VAT return: a newer box's (`finance.dossierArrival`).
  const arrivalOn = protocolAtLeast(protocol, FINANCE_VAT_FILED_MINOR);
  const arrivalShown =
    !!dossier &&
    arrivalOn &&
    !dossier.setAside &&
    !dossier.beforeStart &&
    !!dossier.administrationId &&
    (dossier.kind === 'purchase_invoice' || dossier.kind === 'purchase_credit_note');
  // While the page asks when it arrived, that answer comes first and booking waits for it (the box refuses it too).
  const arrivalRead = useFinanceDossierArrival(
    arrivalShown ? { params: { burrow }, query: { dossierId } } : null,
  );
  const arrivalAsked =
    arrivalShown &&
    !!arrivalRead.data &&
    arrivalCard(arrivalRead.data, dossier?.status === 'booked') === 'ask';
  const error = act.error ?? route.error ?? readAi.error ?? useName.error ?? approve.error ?? keepVat.error;
  const stale = financeRefusal(error)?.code === 'stale';

  const checksOk = dossier ? checkLines(dossier, String).every((c) => c.ok) : false;
  const totals = proposal ? bookingTotals(proposal.lines) : null;
  const lookReasons = proposal?.status === 'draft' ? (proposal.lookReasons ?? []) : [];
  // A sale held at the KOR limit whose every sales line has its VAT treatment (VAT, reverse charge, 0%, exempt) can end
  // KOR from the crossing day here; one with a line without VAT gets it first.
  const korCrossingReason = lookReasons.find(
    (r): r is Extract<typeof r, { code: 'kor_threshold_crossed' }> =>
      r.code === 'kor_threshold_crossed' && r.taxed && r.crossing !== 'later',
  );
  const readyNotes = proposal?.status === 'draft' ? (proposal.readyNotes ?? []) : [];
  const canApprove =
    !!proposal &&
    proposal.status === 'draft' &&
    proposal.problems.length === 0 &&
    proposal.refuses !== true &&
    !arrivalAsked &&
    checksOk &&
    !!totals?.balanced;
  // Until the page reads the booked draft again, the one just approved still shows: a second press would only be refused
  // as changed elsewhere.
  const approved =
    approve.isSuccess &&
    approve.variables?.id === proposal?.id &&
    approve.variables?.version === proposal?.version;
  const approving = approve.isPending || approved;
  // From To do, approving moves on to the next document there (worked out before the list changes), or back to To do.
  const approveNow = () => {
    if (!canApprove || !proposal || approving) return;
    const after = step?.after ?? null;
    approve.mutate(
      { id: proposal.id, version: proposal.version },
      { onSuccess: () => (fromTodo ? openFromTodo(after) : undefined) },
    );
  };
  // Enter never approves while a live `look` reason is shown beside Approve and book.
  useEnterApproves(canApprove && !approving && lookReasons.length === 0, approveNow);

  if (query.error && !dossier)
    return (
      <div className={fin.body}>
        <DossierCrumb fromTodo={fromTodo} step={null} search={search} onOpen={openFromTodo} />
        <EmptyCard
          title={t(financeRefusal(query.error)?.status === 404 ? 'fin.err.not_found' : 'fin.loadFailed')}
        />
      </div>
    );
  if (!dossier) return <div className={fin.body} aria-busy="true" />;
  // *Type receipt*: a receipt not booked, with no draft or only Whombat's own.
  const canType =
    receiptsOn &&
    dossier.kind === 'receipt' &&
    !['booked', 'not_invoice', 'duplicate'].includes(dossier.status) &&
    (!proposal || proposal.madeBy === 'rule');

  const reason = dossier.questions.find((q) => q.status === 'open')?.reason ?? null;
  const chip = dossierChip(dossier, reason);
  const copy =
    original && original.id === dossier.duplicateOf
      ? copyQuestion(copyFactsOf(dossier), copyFactsOf(original), fmt)
      : null;
  // The other document couldn't be loaded, or the copy points to none: *Not a duplicate* and *Reopen* show, and the box
  // decides.
  const otherMissing = !dossier.duplicateOf || originalQuery.isError;
  const keepBoth = offersKeepBoth(copy, otherMissing);
  const asksCopy = dossier.questions.some((q) => q.status === 'open' && q.reason === 'possible_duplicate');
  const doc = shownDocument(dossier.documents);
  // What AI read shows in the fields that are still empty, marked AI's: Confirm fields confirms exactly these.
  const shown = withAiShown(dossier, doc?.id ?? null);
  const rows = fieldRows(shown);
  const selected = field ? (shown.evidence[field] ?? null) : null;
  const admin = admins.find((a) => a.id === dossier.administrationId) ?? null;
  const aiConsent = sharedAiMinor ? (query.data?.aiConsent ?? null) : null;
  const supplierHint = supplierHintOn ? (query.data?.supplierHint ?? null) : null;
  const aiRead = dossier.aiRead ?? null;
  const hasUnconfirmedAi = dossierHasUnconfirmedAi(dossier);
  const showReadWithAi = aiReadingMinor && canOfferReadWithAi(dossier, admin, aiConsent);
  const sharedAiNotice = sharedAiMinor ? dossierSharedAiNotice(dossier, admin, aiConsent) : null;
  const aiModelLabel = aiRead?.modelLabel ?? aiRead?.model ?? 'AI';
  const tr = (key: string, values?: Record<string, string>) => t(key as never, values);
  // Which business is the first thing to settle when the box asks: its card leads the column then. What is put aside
  // (private, by Whombat, or as before the books) asks nothing until it is brought back, and a copy is in its
  // invoice's business: it is placed only after *Reopen*.
  const isCopy = dossier.status === 'duplicate';
  const asking =
    !dossier.setAside && !dossier.beforeStart && !isCopy && (!admin || dossier.routing?.decision === 'ask');
  const title = [shown.fields.supplier.name ?? t('fin.docs.unnamed'), shown.fields.invoiceNumber]
    .filter(Boolean)
    .join(' · ');
  // A yes on this page takes what AI read as the page shows it; elsewhere (To do) a yes never does.
  const confirmsAi = aiReadingMinor && hasAiFieldSuggestions(dossier);
  const doAct = (body: Parameters<typeof act.mutate>[0]['body']) =>
    act.mutate({
      params: { dossierId },
      body: body.action === 'ready' && confirmsAi ? { ...body, confirmAi: true } : body,
    });
  // When it arrived: the first thing to answer while it is asked, else after what gets booked.
  const arrival = arrivalShown ? (
    <DossierArrival
      key={dossier.id}
      burrow={burrow}
      dossierId={dossier.id}
      issueDate={dossier.fields.issueDate}
      fiscalYearStartMonth={admin?.fiscalYearStartMonth ?? 1}
      booked={dossier.status === 'booked'}
      fmt={fmt}
    />
  ) : null;
  const business = (
    <BusinessCard
      dossier={dossier}
      admins={admins}
      assistant={words.name}
      fmt={fmt}
      pending={route.isPending || act.isPending}
      onChoose={(administrationId) =>
        route.mutate(
          { params: { dossierId }, body: { expectedVersion: dossier.version, administrationId } },
          {
            onSuccess: (reply) => setSame(sameSupplierAsk(reply, dossierId, sameOn)),
          },
        )
      }
      paidFrom={groupsOn ? (query.data?.paidFrom ?? null) : null}
      reasons={reasonsOn ? (query.data?.businessReasons ?? null) : null}
      privateLeaves={groupsOn}
      onPrivate={
        privateOn &&
        dossier.status !== 'booked' &&
        (dossier.status !== 'proposed' ||
          (groupsOn && proposal?.status === 'draft' && proposal.madeBy === 'rule'))
          ? () =>
              act.mutate(
                { params: { dossierId }, body: { action: 'private', expectedVersion: dossier.version } },
                {
                  onSuccess: (reply) => setSame(sameSupplierAsk(reply, dossierId, sameOn)),
                },
              )
          : null
      }
    />
  );

  return (
    <div data-finance-dossier={dossier.id} data-status={dossier.status}>
      <div className={fin.body}>
        <div>
          <DossierCrumb fromTodo={fromTodo} step={step} search={search} onOpen={openFromTodo} />
          <div className={fin.top}>
            <h2 className={cx(fin.title, fin.titleSmall)}>{title}</h2>
            <StatusChip tone={chip.tone}>{t(chip.key)}</StatusChip>
            <div className={fin.acts}>
              {dossier.setAside ? (
                <button
                  type="button"
                  className={cx(fin.btn, fin.primary, fin.growNarrow, pg.firstNarrow)}
                  disabled={act.isPending}
                  data-keep-invoice=""
                  onClick={() => doAct({ action: 'reopen', expectedVersion: dossier.version })}
                >
                  <Icon icon={Check} size={16} />
                  {t(dossier.private ? 'fin.dos.forBusiness' : 'fin.dos.isInvoice')}
                </button>
              ) : null}
              {dossier.status !== 'not_invoice' && dossier.status !== 'booked' ? (
                <button
                  type="button"
                  className={cx(fin.btn, pg.ghost, fin.wideOnly)}
                  disabled={act.isPending}
                  data-not-invoice=""
                  onClick={() => doAct({ action: 'not_invoice', expectedVersion: dossier.version })}
                >
                  {t('fin.dos.notInvoice')}
                </button>
              ) : null}
              {canType ? (
                <button
                  type="button"
                  className={cx(fin.btn, canApprove ? pg.ghost : fin.primary)}
                  data-type-receipt=""
                  onClick={() => setTyping(true)}
                >
                  {t('fin.rc.type')}
                </button>
              ) : null}
              <MoreChoices
                open={more}
                onOpenChange={setMore}
                dossier={dossier}
                keepBoth={keepBoth}
                proposal={proposal}
                onAct={doAct}
                onReject={() => setRejecting(true)}
                onSameAs={() => setSameAs(true)}
              />
              {canApprove && proposal ? (
                <button
                  type="button"
                  className={cx(fin.btn, fin.primary, fin.growNarrow, pg.firstNarrow)}
                  disabled={approving}
                  data-approve=""
                  aria-keyshortcuts={lookReasons.length === 0 ? 'Enter' : undefined}
                  onClick={approveNow}
                >
                  <Icon icon={Check} size={16} />
                  {approving ? t('fin.dos.approving') : t('fin.dos.approve')}
                  {/* The Enter key's sign: the mono font has no ↵ of its own; hidden while a look reason disables Enter. */}
                  {lookReasons.length === 0 ? (
                    <span className={pg.kbd} aria-hidden="true">
                      <Icon icon={CornerDownLeft} size={11} />
                    </span>
                  ) : null}
                </button>
              ) : null}
            </div>
          </div>
          <p className={fin.sub} data-dossier-subline="">
            {subLine(dossier, admin, fmt)}
          </p>
        </div>
        {stale ? (
          <Notice warn>
            <span data-stale="">{t('fin.err.stale')}</span>
          </Notice>
        ) : (
          <Refusal error={error} problems />
        )}
        {dossier.setAside ? (
          <Notice>
            <span data-set-aside={dossier.private ? 'private' : ''}>
              {/* Only Private on what the owner buys, from a supplier Whombat read, leaves that supplier's mail alone. */}
              {t(
                !dossier.private
                  ? 'fin.dos.asideNotice'
                  : privateMarksSupplier(dossier.kind, !!dossier.counterpartyId)
                    ? 'fin.dos.privateNotice'
                    : 'fin.dos.privateNoticeOnly',
              )}
            </span>
          </Notice>
        ) : null}
        {dossier.beforeStart ? (
          <Notice>
            <span data-before-start-notice="">{t('fin.dos.beforeStartNotice')}</span>
          </Notice>
        ) : null}
        {/* A copy says so also when its other document can't be loaded; the link shows once it is. */}
        {isCopy && (original || otherMissing) ? (
          <Notice>
            {asksCopy && copy ? (
              <span data-copy-line="">{t(copy.key, copy.values)}</span>
            ) : (
              <span data-copy-kept="">{t('fin.dos.copyKept')}</span>
            )}
            {original ? (
              <>
                {' '}
                <DossierLink id={original.id} search={search} className={fin.linkish}>
                  {t('fin.dos.openOther')}
                </DossierLink>
              </>
            ) : null}
          </Notice>
        ) : null}
        {dossier.problem ? (
          <Notice warn>
            <span data-dossier-problem={dossier.problem}>
              {t(`fin.dos.problem.${dossier.problem}`)} {t('fin.dos.problemNext', { assistant: words.name })}
            </span>
          </Notice>
        ) : null}
        {supplierHint ? (
          <Notice>
            <span data-supplier-hint={supplierHint.from}>
              {supplierHintLine(supplierHint, { ...fmt, t: (k, v) => t(k as never, v) })}{' '}
              <button
                type="button"
                className={fin.linkish}
                data-use-supplier=""
                disabled={useName.isPending}
                onClick={() =>
                  useName.mutate({
                    params: { dossierId },
                    body: {
                      expectedVersion: dossier.version,
                      fields: {
                        ...dossier.fields,
                        supplier: { ...dossier.fields.supplier, name: supplierHint.name },
                      },
                    },
                  })
                }
              >
                {t('fin.who.use', { name: supplierHint.name })}
              </button>
            </span>
          </Notice>
        ) : null}
        {aiRead?.status === 'reading' ? (
          <Notice>
            <span data-ai-read-status="reading">{t('fin.ai.reading', { model: aiModelLabel })}</span>
          </Notice>
        ) : null}
        {hasUnconfirmedAi ? (
          <Notice warn>
            <span data-ai-read-status="unconfirmed">
              {t(receiptAiWaits(dossier) ? 'fin.ai.unconfirmedReceipt' : 'fin.ai.unconfirmed', {
                model: aiModelLabel,
              })}
              {aiRead?.totalsCheck && aiRead.totalsCheck !== 'ok' ? ` ${t('fin.ai.totalsOff')}` : ''}
              {aiRead?.coverage
                ? ` ${t('fin.ai.coverage', { pages: String(aiRead.coverage.pages), of: String(aiRead.coverage.of) })}`
                : aiRead?.coverageUnknown
                  ? ` ${t('fin.ai.coverageUnknown')}`
                  : ''}
            </span>
          </Notice>
        ) : null}
        {aiRead &&
        aiRead.status !== 'reading' &&
        aiRead.problem &&
        !(dossier.receipt && aiRead.problem === 'stopped') ? (
          <Notice warn>
            <span data-ai-read-status="failed" data-ai-read-problem={aiRead.problem}>
              {tr(`fin.ai.failed.${aiRead.problem}`, { model: aiModelLabel })}
            </span>
          </Notice>
        ) : null}
        {sharedAiNotice ? (
          <Notice>
            <span data-ai-shared-notice={sharedAiNotice.status}>
              {sharedAiNotice.status === 'off'
                ? t('fin.ai.docSharedOff', {
                    businesses: formatBusinessList(sharedAiNotice.offAdministrationIds, admins, fmt.locale),
                  })
                : t('fin.ai.docSharedDiffers', {
                    businesses: formatBusinessList(sharedAiNotice.administrationIds, admins, fmt.locale),
                  })}{' '}
              <Link to="/settings" search={{ tab: 'finance' } as never} className={fin.linkish}>
                {t('fin.ai.openSettings')}
              </Link>
            </span>
          </Notice>
        ) : null}
        {lookReasons.length > 0 ? (
          <Notice warn>
            <span data-look-reasons="">
              {lookReasons
                .map((r) => lookReasonText(r, (k, v) => t(k as never, v), lookWordFormat(fmt)))
                .join(' ')}
              {dossier.administrationId && lookReasons.some((r) => r.code === 'vat_unconfirmed') ? (
                <>
                  {' '}
                  <Link
                    to="/settings"
                    search={{ tab: 'finance', admin: dossier.administrationId } as never}
                    className={fin.linkish}
                  >
                    {t('fin.strip.goSettings')}
                  </Link>
                </>
              ) : null}
              {korCrossingReason && admin && korCrossingReason.effectiveFrom <= today() ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className={fin.linkish}
                    data-dossier-end-kor=""
                    onClick={() => setConfirmKorEndDay(korCrossingReason.effectiveFrom)}
                  >
                    {t('fin.thr.kor.endBtn', { date: fmt.dayShort(korCrossingReason.effectiveFrom) })}
                  </button>
                </>
              ) : null}
              {proposal && lookReasons.some((r) => r.code === 'vat_gross_in_returns') ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className={fin.linkish}
                    data-keep-vat=""
                    disabled={keepVat.isPending}
                    onClick={() =>
                      keepVat.mutate({
                        params: { proposalId: proposal.id },
                        body: { expectedVersion: proposal.version, keepVat: true },
                      })
                    }
                  >
                    {t('fin.look.keepVatInCost')}
                  </button>
                </>
              ) : null}
            </span>
          </Notice>
        ) : null}
        {confirmKorEndDay && admin ? (
          <EndKorDialog
            burrow={burrow}
            admin={admin}
            day={confirmKorEndDay}
            fmt={fmt}
            onClose={() => setConfirmKorEndDay(null)}
          />
        ) : null}
        {arrivalAsked && proposal?.status === 'draft' ? (
          <Notice>
            <span data-books-after-arrival="">{t('fin.arr.booksAfter')}</span>
          </Notice>
        ) : null}
        {readyNotes.length > 0 ? (
          <Notice>
            <span data-ready-notes="">
              {readyNotes.map((n) => readyNoteText(n, (k, v) => t(k as never, v))).join(' ')}
            </span>
          </Notice>
        ) : null}
      </div>
      <div className={fin.dossier}>
        {doc ? (
          <Original burrow={burrow} document={doc} evidence={selected} />
        ) : (
          <div className={fin.orig}>
            <div className={fin.sheet} data-theme="light">
              <div className={fin.sheetBlank}>{t('fin.dos.noText')}</div>
            </div>
          </div>
        )}
        <div className={fin.stack}>
          {asking ? (
            business
          ) : same?.dossierId === dossier.id ? (
            <SameSupplierOffer
              burrow={burrow}
              ask={same}
              look="card"
              fmt={fmt}
              onClose={() => setSame(null)}
            />
          ) : null}
          {arrivalAsked ? arrival : null}
          {/* What is put aside or from before the books gets no booking; the notice above says why. */}
          {dossier.setAside || dossier.beforeStart ? null : (
            <WhatGetsBooked
              burrow={burrow}
              dossier={dossier}
              proposal={proposal}
              payment={query.data?.payment ?? null}
              admin={admin}
              currency={admin?.baseCurrency}
              ecbRate={query.data?.ecbRate ?? null}
              invoiceRate={query.data?.invoiceRate ?? null}
              suggestedRate={ratesBeforeStartOn ? (query.data?.suggestedRate ?? null) : null}
              rateRefused={query.data?.rateRefused ?? null}
              startMonth={admin?.fiscalYearStartMonth}
              assistant={words.name}
              pending={act.isPending}
              onLooksRight={(fxRate) =>
                doAct({ action: 'ready', expectedVersion: dossier.version, ...(fxRate ? { fxRate } : {}) })
              }
              onTypeReceipt={canType ? () => setTyping(true) : null}
              arrivalAsked={arrivalAsked}
            />
          )}
          {arrivalAsked ? null : arrival}
          <section className={fin.card} data-finance-fields="">
            <div className={fin.ch}>
              <h3>{t('fin.dos.read')}</h3>
              <div className={fin.chRight}>
                {showReadWithAi ? (
                  <button
                    type="button"
                    className={cx(fin.btn, fin.small)}
                    disabled={readAi.isPending}
                    data-read-with-ai=""
                    onClick={() =>
                      readAi.mutate({
                        params: { dossierId: dossier.id },
                        body: { expectedVersion: dossier.version },
                      })
                    }
                  >
                    {t(aiRead?.status === 'failed' ? 'fin.ai.readAgain' : 'fin.ai.readNow')}
                  </button>
                ) : null}
                <button type="button" className={cx(fin.btn, fin.small)} onClick={() => setEditing(true)}>
                  {t('fin.edit')}
                </button>
              </div>
            </div>
            <table className={fin.fields}>
              <tbody>
                {rows.map((r) => (
                  <tr
                    key={r.path}
                    className={field === r.path ? fin.on : undefined}
                    tabIndex={0}
                    aria-selected={field === r.path}
                    data-field={r.path}
                    onClick={() => setField(r.path === field ? null : r.path)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setField(r.path === field ? null : r.path);
                      }
                    }}
                  >
                    <td>{t(r.label, r.rate ? { rate: r.rate } : undefined)}</td>
                    <td className={r.value.kind === 'money' || r.value.kind === 'mono' ? fin.num : undefined}>
                      {r.value.kind === 'money'
                        ? fmt.money(r.value.cents, shown.fields.currency)
                        : r.value.kind === 'date'
                          ? fmt.day(r.value.date)
                          : r.value.text}
                    </td>
                    <td>{r.source ? <SourceMarker mark={r.source} assistant={words.name} /> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          {asking || dossier.setAside || dossier.beforeStart || isCopy ? null : business}
        </div>
      </div>
      {editing ? (
        <EditFields
          burrow={burrow}
          dossier={shown}
          assistant={words.name}
          confirmAiSupported={aiReadingMinor}
          onClose={() => setEditing(false)}
          onTypeReceipt={
            canType
              ? () => {
                  setEditing(false);
                  setTyping(true);
                }
              : null
          }
        />
      ) : null}
      {sameAs ? (
        <SameAs
          burrow={burrow}
          dossier={dossier}
          fmt={fmt}
          onClose={() => setSameAs(false)}
          onPick={(of) => {
            doAct({ action: 'duplicate', expectedVersion: dossier.version, of });
            setSameAs(false);
          }}
        />
      ) : null}
      {rejecting && proposal ? (
        <RejectProposal burrow={burrow} proposal={proposal} onClose={() => setRejecting(false)} />
      ) : null}
      {typing ? (
        <ReceiptModal
          burrow={burrow}
          dossierId={dossier.id}
          admin={admin ?? undefined}
          admins={admins}
          fmt={fmt}
          onClose={() => setTyping(false)}
        />
      ) : null}
    </div>
  );
}

/**
 * “Purchase invoice · Voorbeeld Holding B.V. · e-invoice and PDF · came in by mail, 9 Apr”. A mail is dated by the
 * mailbox's own date; while the box doesn't know it (still looked up, or not found) the line says the day Whombat saved
 * it instead, which may be long after the mail came. An older box sends no mail date: the stored day, as before.
 */
function subLine(d: FinanceDossier, admin: FinanceAdministration | null, fmt: FinanceFormat): string {
  const { t } = fmt;
  const first = d.documents[0]?.document;
  const both =
    d.documents.some((x) => x.role === 'ubl' || x.document.mediaType.includes('xml')) &&
    d.documents.some((x) => x.document.mediaType === 'application/pdf');
  const came = first
    ? first.source === 'mail'
      ? first.mailedAt === null
        ? t('fin.dos.byMailSaved', { date: fmt.dayShort(first.receivedAt) })
        : t('fin.dos.byMail', { date: fmt.dayShort(first.mailedAt ?? first.receivedAt) })
      : first.source === 'import'
        ? t('fin.dos.byImport', { date: fmt.dayShort(first.receivedAt) })
        : t('fin.dos.byYou', { date: fmt.dayShort(first.receivedAt) })
    : null;
  return [t(`fin.kind.${d.kind}`), admin?.legalName ?? null, both ? t('fin.dos.both') : null, came]
    .filter(Boolean)
    .join(' · ');
}

function MoreChoices({
  open,
  onOpenChange,
  dossier,
  keepBoth,
  proposal,
  onAct,
  onReject,
  onSameAs,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dossier: FinanceDossier;
  /** Whether the box takes *Not a duplicate* and *Reopen* of a copy: never for one supplier, kind and number. */
  keepBoth: boolean;
  proposal: FinanceProposal | null;
  onAct: (body: {
    action: 'ready' | 'not_duplicate' | 'reopen' | 'not_invoice';
    expectedVersion: number;
  }) => void;
  onReject: () => void;
  onSameAs: () => void;
}) {
  const { t } = useFinanceFormat();
  // `narrow`: on a phone the plain buttons beside Approve move in here, as the mock has them.
  const choices: { key: string; label: string; run: () => void; narrow?: boolean }[] = [];
  const v = dossier.version;
  if (dossier.status !== 'not_invoice' && dossier.status !== 'booked')
    choices.push({
      key: 'not_invoice',
      label: t('fin.dos.notInvoice'),
      run: () => onAct({ action: 'not_invoice', expectedVersion: v }),
      narrow: true,
    });
  if (dossier.status !== 'booked')
    choices.push({ key: 'same_as', label: t('fin.dos.sameAs'), run: onSameAs });
  // A receipt the owner added, or one whose AI reading waits for *Type receipt*, is checked by typing it: the box
  // refuses *The fields are right* for it.
  if (dossier.status === 'needs_review' && !dossier.typeFirst && !receiptAiWaits(dossier))
    choices.push({
      key: 'ready',
      label: t('fin.dos.ready'),
      run: () => onAct({ action: 'ready', expectedVersion: v }),
    });
  if ((dossier.status === 'duplicate' || dossier.duplicateOf) && keepBoth)
    choices.push({
      key: 'not_duplicate',
      label: t('fin.dos.notDuplicate'),
      run: () => onAct({ action: 'not_duplicate', expectedVersion: v }),
    });
  // What Whombat put aside is kept with “It’s an invoice” beside the title, not reopened from here; a copy only where
  // the box takes it.
  if (
    !dossier.setAside &&
    (dossier.status === 'not_invoice' ||
      (dossier.status === 'duplicate' && keepBoth) ||
      dossier.status === 'error')
  )
    choices.push({
      key: 'reopen',
      label: t('fin.dos.reopen'),
      run: () => onAct({ action: 'reopen', expectedVersion: v }),
    });
  if (proposal?.status === 'draft')
    choices.push({ key: 'reject', label: t('fin.dos.reject'), run: onReject });
  if (choices.length === 0) return null;
  return (
    <span className={cx(fin.menuWrap, fin.endNarrow, choices.every((c) => c.narrow) && fin.narrowOnly)}>
      <button
        type="button"
        className={fin.btn}
        aria-label={t('fin.dos.moreChoices')}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => onOpenChange(!open)}
      >
        <Icon icon={Ellipsis} size={18} />
      </button>
      {open ? (
        <span className={fin.menu} role="menu">
          {choices.map((c) => (
            <button
              key={c.key}
              type="button"
              role="menuitem"
              className={c.narrow ? fin.narrowOnly : undefined}
              data-choice={c.key}
              onClick={() => {
                onOpenChange(false);
                c.run();
              }}
            >
              {c.label}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

/** The answer that it is for none of the businesses, among the businesses' choices. */
const PRIVATE = 'private';

/**
 * The business and why, or the question which one with the businesses as choices, and Private after them when the box
 * takes it (`onPrivate`). While it asks, the payment the box knows (`paidFrom`) is said and its business offered first,
 * as evidence only; a conflict shows which business each of the buyer's details points to beside it. With
 * `privateLeaves`, choosing another for an invoice in a business offers Private too: it leaves that business.
 */
function BusinessCard({
  dossier,
  admins,
  assistant,
  fmt,
  pending,
  paidFrom,
  reasons: given,
  privateLeaves,
  onChoose,
  onPrivate,
}: {
  dossier: FinanceDossier;
  admins: FinanceAdministration[];
  assistant: string;
  fmt: FinanceFormat;
  pending: boolean;
  paidFrom: FinancePaidFrom | null;
  /** Whombat's reasons for each choice while it asks (session minor 108). */
  reasons: FinanceBusinessReasons | null;
  privateLeaves: boolean;
  onChoose: (administrationId: string) => void;
  onPrivate: (() => void) | null;
}) {
  const { t, tp } = fmt;
  const [choosing, setChoosing] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  const admin = admins.find((a) => a.id === dossier.administrationId) ?? null;
  // The reasons speak to the question as it was asked, not to choosing another business afterwards.
  const reasons = choosing ? null : given;
  const routing = dossier.routing;
  // A dossier in a business can still ask, when what was filled in later points to another one.
  if (admin && !choosing && routing?.decision !== 'ask') {
    const rule = routing?.rule ?? null;
    const value = routing?.evidence[0]?.value ?? '';
    const evidence = routing?.evidence[0]?.field ? dossier.evidence[routing.evidence[0].field] : undefined;
    return (
      <section className={fin.card} data-finance-business={admin.id}>
        <div className={fin.ch}>
          <h3>{t('fin.dos.business')}</h3>
          <div className={fin.chRight}>
            {dossier.status !== 'booked' ? (
              <button type="button" className={cx(fin.btn, fin.small)} onClick={() => setChoosing(true)}>
                {t('fin.dos.chooseAnother')}
              </button>
            ) : null}
          </div>
        </div>
        <div className={cx(fin.row, fin.first)}>
          <span className={fin.ic}>
            <Icon icon={Building2} size={17} />
          </span>
          <div className={fin.tx}>
            <b>{admin.legalName}</b>
            {admin.registrationId ? <small>{t('fin.kvk', { number: admin.registrationId })}</small> : null}
          </div>
        </div>
        {rule ? (
          <div className={fin.why}>
            {t(`fin.dos.why.${rule}`, { value, business: admin.name, assistant })}
            {evidence ? <SourceMarker mark={sourceMark(evidence) ?? 'ubl'} assistant={assistant} /> : null}
          </div>
        ) : null}
      </section>
    );
  }
  // The business whose account paid it says the most while it asks: said, and offered first where the routing lets it
  // be one of the choices. Evidence only: nothing is chosen for the owner.
  const payer = !choosing && paidFrom ? admins.find((a) => a.id === paidFrom.administrationId) : undefined;
  // A business that stopped before the invoice's day isn't one it can be for.
  const active = businessesOn(admins, dossier.fields.issueDate);
  const listed =
    routing?.candidates.length && !choosing
      ? active.filter((a) => routing.candidates.includes(a.id))
      : active.filter((a) => a.id !== dossier.administrationId);
  // The likely choice comes first and keeps its outline; without reasons, the business whose account paid it.
  const likely = reasons ? likelyChoice(reasons) : (payer?.id ?? null);
  const candidates = [...listed].sort((a, b) => Number(b.id === likely) - Number(a.id === likely));
  const why = (forChoice: string) => {
    const lines = reasonLines(reasons, admins, (key, n, values) => tp(key as never, n, values), forChoice);
    return lines.length > 0 ? (
      <small data-why-for={forChoice}>{lines.map((l) => l.words).join(' · ')}</small>
    ) : null;
  };
  const ask = routing?.reason ?? 'no_evidence';
  const pointers = !choosing && ask === 'conflict' ? buyerPointers(dossier.fields.buyer, admins) : [];
  // A reason that it was paid from a business's account says so already.
  const paidLine =
    payer && paidFrom && !reasons?.reasons.some((r) => r.why === 'paid_from')
      ? t(paidFrom.bankLine.amount < 0 ? 'fin.todo.paidFrom' : 'fin.todo.paidInto', {
          business: payer.name,
          day: fmt.dayShort(paidFrom.bankLine.bookingDate),
        })
      : null;
  const privateOffered = !!onPrivate && (!choosing || (privateLeaves && !!admin));
  // Private marks a supplier Whombat could tell, on what the owner buys (a sale's marks nobody): its later mail is
  // left alone, so the choice says so before the press, also beside leaving the business it is in.
  const marksSupplier = privateMarksSupplier(dossier.kind, !!dossier.counterpartyId);
  return (
    <section className={cx(fin.card, fin.qcard)} data-finance-ask="">
      <div className={fin.ch}>
        <h3>{t('fin.dos.ask')}</h3>
      </div>
      {!choosing ? (
        <p className={cx(fin.txt, fin.pad)}>
          {t(`fin.dos.ask.${ask}`, { name: dossier.fields.buyer.name ?? '' })}
        </p>
      ) : null}
      {pointers.length > 0 || paidLine ? (
        <div className={fin.why} data-finance-evidence="">
          {pointers.length > 0 ? (
            <>
              <b>{t('fin.dos.billedTo')}</b>
              <ul className={groups.pointers}>
                {pointers.map((p) => (
                  <li key={p.field} data-buyer-field={p.field} data-points-to={p.administrationId ?? ''}>
                    {t(`fin.dos.buyer.${p.field}`, {
                      value: p.value,
                      business:
                        admins.find((a) => a.id === p.administrationId)?.name ?? t('fin.dos.buyer.none'),
                    })}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {paidLine ? (
            <p className={groups.paid} data-paid-from={payer?.id}>
              {paidLine}
            </p>
          ) : null}
        </div>
      ) : null}
      <ChoiceList label={t('fin.dos.business')}>
        {candidates.map((a) => (
          <ChoiceOption
            key={a.id}
            name={`business-${dossier.id}`}
            checked={choice === a.id}
            likely={reasons !== null && a.id === likely}
            onChoose={() => setChoice(a.id)}
          >
            {a.legalName}
            {a.registrationId ? <small>{t('fin.kvk', { number: a.registrationId })}</small> : null}
            {why(a.id)}
          </ChoiceOption>
        ))}
        {privateOffered ? (
          <ChoiceOption
            name={`business-${dossier.id}`}
            checked={choice === PRIVATE}
            likely={reasons !== null && likely === 'private'}
            onChoose={() => setChoice(PRIVATE)}
          >
            {t('fin.dos.private')}
            {why('private')}
            {choosing && admin ? (
              <small data-private-leaves="">{t('fin.dos.privateLeaves', { business: admin.name })}</small>
            ) : null}
            {marksSupplier ? <small data-private-later="">{t('fin.dos.privateLine')}</small> : null}
          </ChoiceOption>
        ) : null}
      </ChoiceList>
      <div className={fin.actionbar}>
        <button
          type="button"
          className={cx(fin.btn, fin.primary)}
          disabled={!choice || pending}
          data-choose=""
          onClick={() => {
            if (!choice) return;
            if (choice === PRIVATE) onPrivate?.();
            else onChoose(choice);
            setChoosing(false);
          }}
        >
          {t('fin.choose')}
        </button>
        {choosing ? (
          <button type="button" className={fin.btn} onClick={() => setChoosing(false)}>
            {t('fin.cancel')}
          </button>
        ) : null}
      </div>
    </section>
  );
}

function RejectProposal({
  burrow,
  proposal: given,
  onClose,
}: {
  burrow: string;
  proposal: FinanceProposal;
  onClose: () => void;
}) {
  const { t } = useFinanceFormat();
  // The draft as the form opened it: a newer one read meanwhile makes the rejection stale, never rejects it unseen.
  const [proposal] = useState(given);
  const reject = useFinanceChange(burrow, f.proposalsReject);
  const [reason, setReason] = useState('');
  return (
    <FinanceModal onClose={onClose} title={t('fin.dos.rejectTitle')}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          reject.mutate(
            {
              params: { proposalId: proposal.id },
              body: {
                expectedVersion: proposal.version,
                ...(reason.trim() ? { reason: reason.trim() } : {}),
              },
            },
            { onSuccess: onClose },
          );
        }}
      >
        <div className={fin.fld}>
          <label htmlFor="fin-reject-why">{t('fin.dos.rejectReason')}</label>
          <textarea
            id="fin-reject-why"
            className={fin.inp}
            value={reason}
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <Refusal error={reject.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button type="submit" className={cx(fin.btn, fin.primary)} disabled={reject.isPending}>
            {t('fin.dos.reject')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}

/** Documents the same-as picker reads at a time. */
const SAME_AS_PAGE = 50;

/**
 * Pick the document this one is the same as, among the business's others (any business's while it waits in staging),
 * searched on the box by supplier, number or amount and read a page at a time, so an older one is found too.
 */
function SameAs({
  burrow,
  dossier,
  fmt,
  onClose,
  onPick,
}: {
  burrow: string;
  dossier: FinanceDossier;
  fmt: FinanceFormat;
  onClose: () => void;
  onPick: (of: string) => void;
}) {
  const { t } = fmt;
  const [choice, setChoice] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const asked = useSettled(typed.slice(0, FINANCE_SEARCH_MAX).trim());
  const list = useFinancePages(
    f.dossiersList,
    {
      params: { burrow },
      query: {
        ...(dossier.administrationId ? { administrationId: dossier.administrationId } : {}),
        ...(asked ? { q: asked } : {}),
        limit: SAME_AS_PAGE,
      },
    },
    (page) => page.nextCursor,
    { keepPrevious: true },
  );
  const others = list.pages
    .flatMap((p) => p.dossiers)
    .filter((d) => d.id !== dossier.id && d.status !== 'duplicate');
  return (
    <FinanceModal onClose={onClose} title={t('fin.dos.sameAsTitle')}>
      <div className={fin.modalBody}>
        <label className={fin.searchbox}>
          <Icon icon={Search} size={16} />
          <input
            type="search"
            placeholder={t('fin.docs.search')}
            aria-label={t('fin.docs.search')}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        {list.error && !list.loaded ? (
          <p className={fin.txt}>{t('fin.loadFailed')}</p>
        ) : list.loaded && others.length === 0 && !list.hasMore ? (
          <p className={fin.txt}>{asked ? t('fin.docs.noMatch', { q: asked }) : t('fin.dos.sameAsNone')}</p>
        ) : null}
        <ChoiceList label={t('fin.dos.sameAsTitle')} flush>
          {others.map((d) => (
            <ChoiceOption
              key={d.id}
              name={`same-${dossier.id}`}
              checked={choice === d.id}
              onChoose={() => setChoice(d.id)}
            >
              {d.counterpartyName ?? t('fin.docs.unnamed')}
              <small>
                {[
                  d.invoiceNumber,
                  d.issueDate ? fmt.day(d.issueDate) : null,
                  d.totalGross !== null ? fmt.money(d.totalGross, d.currency) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </ChoiceOption>
          ))}
        </ChoiceList>
        {list.hasMore ? (
          <div className={cx(fin.row, fin.center)}>
            <button
              type="button"
              className={fin.linkish}
              data-same-as-more=""
              disabled={list.busy}
              onClick={list.more}
            >
              {t('fin.showMore')}
            </button>
          </div>
        ) : null}
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button
            type="button"
            className={cx(fin.btn, fin.primary)}
            disabled={!choice}
            onClick={() => choice && onPick(choice)}
          >
            {t('fin.choose')}
          </button>
        </div>
      </div>
    </FinanceModal>
  );
}

/** The fields as the person corrects them; the box runs the checks again. */
function EditFields({
  burrow,
  dossier: given,
  assistant,
  confirmAiSupported,
  onClose,
  onTypeReceipt,
}: {
  burrow: string;
  dossier: FinanceDossier;
  assistant: string;
  confirmAiSupported: boolean;
  onClose: () => void;
  /** Opens *Type receipt*, where a typed receipt's amounts change. */
  onTypeReceipt: (() => void) | null;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  // The dossier as the form opened it (with what AI read in its empty fields): a newer one read meanwhile makes the
  // save stale, never takes on fields unseen. Saving with AI's values in view confirms them, as the form shows them.
  const [dossier] = useState(given);
  const hasAi = hasAiFieldSuggestions(dossier);
  const save = useFinanceChange(burrow, f.dossiersUpdateFields);
  // The day a sale was supplied dates it in the Opgaaf ICP; a box that knows it is asked for it.
  const supplyOn = protocolAtLeast(useSessionProtocol(), FINANCE_ICP_MINOR);
  const fields = dossier.fields;
  // Amounts in the invoice's own currency, with its own decimals (none in yen), in the page's notation.
  const amount = (c: number | null) =>
    c === null ? '' : decimalText(c, fmt.locale, currencyExponent(fields.currency));
  const [kind, setKind] = useState<DossierKind>(dossier.kind);
  const sale = kind === 'sales_invoice' || kind === 'sales_credit_note';
  // A typed receipt's amounts and currency are the receipt form's: here they stay as typed while it is a receipt.
  const typedAmounts = Boolean(dossier.receipt) && kind === 'receipt';
  const [form, setForm] = useState({
    currency: fields.currency ?? '',
    supplier: fields.supplier.name ?? '',
    supplierVat: fields.supplier.vatId ?? '',
    buyer: fields.buyer.name ?? '',
    number: fields.invoiceNumber ?? '',
    date: fields.issueDate ?? '',
    supply: fields.supplyDate ?? '',
    due: fields.dueDate ?? '',
    net: amount(fields.totalNet),
    vat: amount(fields.totalVat),
    total: amount(fields.totalGross),
    iban: fields.supplier.iban ?? '',
    reference: fields.paymentReference ?? '',
  });
  const [bad, setBad] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((s) => ({ ...s, [key]: e.target.value }));
  // Another currency keeps the amounts typed: a guess read in euros' two decimals becomes the same amount in yen.
  const setCurrency = (currency: string) =>
    setForm((s) => {
      const from = currencyExponent(s.currency || null);
      const to = currencyExponent(currency || null);
      const retype = (text: string) => retypedAmount(text, fmt.locale, from, to);
      return { ...s, currency, net: retype(s.net), vat: retype(s.vat), total: retype(s.total) };
    });
  // The currency as read first (none, or one Whombat's table doesn't know), then the ones it knows.
  const currencies = [...new Set([fields.currency ?? '', 'EUR', ...Object.keys(CURRENCY_EXPONENTS).sort()])];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const exponent = currencyExponent(form.currency || null);
    const money = (text: string) => (text.trim() ? typedAmount(text, fmt.locale, exponent) : null);
    const net = money(form.net);
    const vat = money(form.vat);
    const total = money(form.total);
    // VAT rows AI read aren't in this form: they go unconfirmed rather than be taken unseen (the page shows them).
    const aiRows = Object.entries(dossier.evidence).some(
      ([k, e]) => k.startsWith('vat.') && e.source === 'ai',
    );
    const shownFields = aiRows ? { ...fields, vat: [] } : fields;
    const inCurrency = fieldsInCurrency(shownFields, form.currency || null);
    if (
      (form.net.trim() && net === null) ||
      (form.vat.trim() && vat === null) ||
      (form.total.trim() && total === null) ||
      !inCurrency
    ) {
      setBad(true);
      return;
    }
    setBad(false);
    const next: InvoiceFields = {
      ...inCurrency,
      invoiceNumber: form.number.trim() || null,
      issueDate: form.date || null,
      // Only a date the owner changed is sent: an untouched empty field leaves the fields as they were.
      ...(supplyOn && sale && form.supply !== (fields.supplyDate ?? '')
        ? { supplyDate: form.supply || null }
        : {}),
      dueDate: form.due || null,
      supplier: {
        ...fields.supplier,
        name: form.supplier.trim() || null,
        vatId: form.supplierVat.replace(/\s+/g, '').toUpperCase() || null,
        iban: form.iban.replace(/\s+/g, '').toUpperCase() || null,
      },
      buyer: { ...fields.buyer, name: form.buyer.trim() || null },
      totalNet: net,
      totalVat: vat,
      totalGross: total,
      paymentReference: form.reference.trim() || null,
    };
    save.mutate(
      {
        params: { dossierId: dossier.id },
        body: {
          expectedVersion: dossier.version,
          fields: next,
          kind,
          ...(confirmAiSupported && hasAi ? { confirmAi: true } : {}),
        },
      },
      { onSuccess: onClose },
    );
  };

  const EDIT_PATH: Partial<Record<keyof typeof form, string>> = {
    supplier: 'supplier.name',
    supplierVat: 'supplier.vatId',
    buyer: 'buyer.name',
    number: 'invoiceNumber',
    date: 'issueDate',
    due: 'dueDate',
    currency: 'currency',
    net: 'totalNet',
    vat: 'totalVat',
    total: 'totalGross',
    iban: 'supplier.iban',
    reference: 'paymentReference',
  };
  const isAi = (id: keyof typeof form) => {
    const path = EDIT_PATH[id];
    return !!path && dossier.evidence[path]?.source === 'ai';
  };

  const input = (
    id: keyof typeof form,
    label: string,
    opts: { type?: string; mono?: boolean; disabled?: boolean } = {},
  ) => (
    <div className={fin.fld}>
      <label htmlFor={`fin-edit-${id}`} className={fin.labelRow}>
        <span>{label}</span>
        {isAi(id) ? <SourceMarker mark="ai" assistant={assistant} /> : null}
      </label>
      <input
        id={`fin-edit-${id}`}
        className={cx(fin.inp, opts.mono && fin.inpMono)}
        type={opts.type ?? 'text'}
        value={form[id]}
        disabled={opts.disabled}
        onChange={set(id)}
      />
    </div>
  );

  return (
    <FinanceModal onClose={onClose} title={t('fin.dos.editTitle')} width="lg">
      <form onSubmit={submit}>
        <div className={cx(fin.form, fin.flush)}>
          <div className={cx(fin.fld, fin.full)}>
            <label htmlFor="fin-edit-kind">{t('fin.dos.kindLabel')}</label>
            <select
              id="fin-edit-kind"
              className={fin.inp}
              value={kind}
              onChange={(e) => setKind(e.target.value as DossierKind)}
            >
              {(
                [
                  'purchase_invoice',
                  'sales_invoice',
                  'purchase_credit_note',
                  'sales_credit_note',
                  'receipt',
                  'other',
                ] as const
              ).map((k) => (
                <option key={k} value={k}>
                  {t(`fin.kind.${k}`)}
                </option>
              ))}
            </select>
          </div>
          {input('supplier', t('fin.f.supplier'))}
          {input('supplierVat', t('fin.f.supplierVat'), { mono: true })}
          {input('buyer', t('fin.f.buyer'))}
          {input('number', t('fin.f.number'), { mono: true })}
          {input('date', t('fin.f.date'), { type: 'date' })}
          {supplyOn && sale ? input('supply', t('fin.f.supplyDate'), { type: 'date' }) : null}
          {input('due', t('fin.f.due'), { type: 'date' })}
          <div className={fin.fld}>
            <label htmlFor="fin-edit-currency" className={fin.labelRow}>
              <span>{t('fin.f.currency')}</span>
              {isAi('currency') ? <SourceMarker mark="ai" assistant={assistant} /> : null}
            </label>
            <select
              id="fin-edit-currency"
              className={cx(fin.inp, fin.inpMono)}
              value={form.currency}
              disabled={typedAmounts}
              onChange={(e) => setCurrency(e.target.value)}
            >
              {currencies.map((code) => (
                <option key={code} value={code}>
                  {code || '—'}
                </option>
              ))}
            </select>
          </div>
          {input('net', t('fin.f.net'), { mono: true, disabled: typedAmounts })}
          {input('vat', t('fin.f.vat'), { mono: true, disabled: typedAmounts })}
          {input('total', t('fin.f.total'), { mono: true, disabled: typedAmounts })}
          {typedAmounts ? (
            <div className={cx(fin.full, pg.waits, pg.inForm)} data-typed-amounts="">
              <p>{t('fin.rc.typedAmounts')}</p>
              {onTypeReceipt ? (
                <button type="button" className={cx(fin.btn, fin.small)} onClick={onTypeReceipt}>
                  {t('fin.rc.type')}
                </button>
              ) : null}
            </div>
          ) : null}
          {input('iban', t('fin.f.iban'), { mono: true })}
          {input('reference', t('fin.f.reference'), { mono: true })}
        </div>
        {bad ? <p className={fin.formError}>{t('fin.err.invalid')}</p> : null}
        <Refusal error={save.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button type="submit" className={cx(fin.btn, fin.primary)} disabled={save.isPending}>
            {save.isPending ? t('fin.saving') : t(hasAi ? 'fin.ai.confirmSave' : 'fin.save')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}
