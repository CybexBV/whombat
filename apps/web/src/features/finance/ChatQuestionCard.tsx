/**
 * A question from Finance's To do in the owner's Chat (Whombat finance.md, “The web app”), under the assistant's words
 * that ask it. While To do holds the question (`card.entry`, To do's own key), the card draws it as To do does, with
 * To do's own answers (`ReviewQuestion`), so a press saves the owner's answer as it would in To do; a row's answer may
 * offer to answer the others the same way, as the walk does. Under it, the documents it is about, each opening its
 * original in place (Chat stays open), with a quiet way to its page; a card that lists its own documents (a “Which
 * business?” group, receipts or a supplier's invoices asking how they were paid) opens those in place too. Once To do no
 * longer holds the question, a calm locked card says it is answered and keeps its documents. To do is read as the walk
 * reads it, so both share one read; a row past the rows read so far is looked for page by page until To do ends. A
 * question asked in a thread kept to a business or VAT period is read, answered and returned to in that selection.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useFinanceAdministrations, useFinanceDossier } from '@whombat/client/finance/react';
import { invalidateFinance } from '@whombat/client/query';
import type { FinanceAdministration, FinanceDossier, FinanceQuestionCard } from '@whombat/core';
import { questionEntryKind } from '@whombat/core/finance';
import { Check } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useCardStill } from '../cards/cardLook';
import css from './ChatQuestionCard.module.css';
import { type FinanceFormat, useFinanceFormat } from './format';
import { Original, shownDocument } from './Original';
import { DossierLink, DossierOpenContext, FinanceModal, fin, TabLink } from './parts';
import { ReviewQuestion } from './ReviewQuestion';
import { type QuestionTarget, useReviewLists } from './reviewLists';
import { QuestionSearch } from './reviewSearch';
import { SameSupplierOffer } from './SameSupplierOffer';
import { isSameWayAsk, SameWayOffer } from './SameWayOffer';
import type { FinanceSearch } from './search';
import calm from './TodoCalm.module.css';
import type { SameAsk } from './todoAnswers';

/** Documents listed before “Show all”. */
const SHORT = 5;

const NO_ADMINS: FinanceAdministration[] = [];
/** Chat asks about every business: To do as it is read without a business picked. */
const EVERY_BUSINESS: FinanceSearch = {};

/**
 * To do as the question was asked in it: with the business and VAT period its thread keeps to, so the card finds the
 * question as that selection shows it (a period's rows one by one) and goes back to it; else every business.
 */
export function questionSearch(scope: FinanceQuestionCard['scope']): FinanceSearch {
  if (!scope) return EVERY_BUSINESS;
  return {
    ...(scope.administrationId ? { admin: scope.administrationId } : {}),
    ...(scope.period ? { needs: scope.period } : {}),
  };
}

/** Whether the live question already lists its documents itself, each opening in place. */
function listsOwnDocuments(target: QuestionTarget): boolean {
  return Boolean(target.businessGroup || target.receiptGroup || target.invoiceGroup || target.beforeStart);
}

export function ChatQuestionCard({ burrow, card }: { burrow: string; card: FinanceQuestionCard }) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const qc = useQueryClient();
  // A card shown as it was earlier asks nothing: its documents only.
  const still = useCardStill();
  const asks = questionEntryKind(card.entry) !== null && !still;
  const adminsRead = useFinanceAdministrations(asks ? { params: { burrow } } : null);
  const admins = adminsRead.data?.administrations ?? NO_ADMINS;
  const scopeAdmin = card.scope?.administrationId;
  const scopePeriod = card.scope?.period;
  const search = useMemo(
    () =>
      questionSearch(
        scopeAdmin || scopePeriod
          ? {
              ...(scopeAdmin ? { administrationId: scopeAdmin } : {}),
              ...(scopePeriod ? { period: scopePeriod } : {}),
            }
          : undefined,
      ),
    [scopeAdmin, scopePeriod],
  );
  const lists = useReviewLists(burrow, admins, search, fmt, asks);
  const target = asks && adminsRead.data ? lists.questionTarget(card.entry) : null;
  // A row may sit past the rows read so far: read on while To do has more, before calling it answered.
  const unread =
    asks && lists.loaded && !target && questionEntryKind(card.entry) === 'row'
      ? Object.values(lists.sections).find((s) => s.hasMore)
      : undefined;
  const readFailed = Boolean(lists.error || adminsRead.error);
  const failed = asks && !target && readFailed && (!lists.loaded || !adminsRead.data || unread !== undefined);
  const readOn = failed ? undefined : unread;
  useEffect(() => {
    if (readOn && !readOn.busy) readOn.more();
  }, [readOn]);
  const [offer, setOffer] = useState<SameAsk | null>(null);
  const [opened, setOpened] = useState<string | null>(null);

  const loading = asks && !failed && (!lists.loaded || !adminsRead.data || readOn !== undefined);
  const state = !asks ? 'still' : failed ? 'failed' : loading ? 'loading' : target ? 'live' : 'answered';
  const showDocuments = !(state === 'live' && target && listsOwnDocuments(target));

  return (
    <DossierOpenContext.Provider value={setOpened}>
      <section
        className={css.card}
        aria-label={t('fin.chatq.eyebrow')}
        data-card="finance_question"
        data-question-entry={card.entry}
        data-question-state={state}
      >
        <div className={css.head}>
          <span className={calm.eyebrow}>{t('fin.chatq.eyebrow')}</span>
          {state === 'live' || state === 'answered' ? (
            <TabLink tab="todo" search={search} className={cx(fin.linkish, css.toTodo)}>
              {t('fin.chatq.toTodo')}
            </TabLink>
          ) : null}
        </div>
        {state === 'loading' ? (
          <div
            className={css.skeleton}
            role="status"
            aria-busy="true"
            aria-label={t('fin.calm.review.loading')}
          >
            <span />
          </div>
        ) : state === 'failed' ? (
          <p className={css.failed} role="alert">
            <span>{t('fin.loadFailed')}</span>
            <button type="button" className={fin.linkish} onClick={() => invalidateFinance(qc)}>
              {t('common.tryAgain' as never)}
            </button>
          </p>
        ) : offer ? (
          <section className={calm.reviewCard} data-review-offer="">
            {isSameWayAsk(offer) ? (
              <SameWayOffer burrow={burrow} ask={offer} fmt={fmt} onClose={() => setOffer(null)} />
            ) : (
              <SameSupplierOffer
                burrow={burrow}
                ask={offer}
                look="card"
                fmt={fmt}
                onClose={() => setOffer(null)}
              />
            )}
          </section>
        ) : state === 'live' && target ? (
          <div className={css.question}>
            <QuestionSearch.Provider value={search}>
              <ReviewQuestion
                burrow={burrow}
                target={target}
                admins={admins}
                search={search}
                guardsOn={lists.guardsOn}
                onAnswered={(ask) => setOffer(search.needs ? null : ask)}
                eyebrow={false}
                fmt={fmt}
              />
            </QuestionSearch.Provider>
          </div>
        ) : state === 'answered' ? (
          // Answered: locked, with its documents in the same frame, still opening.
          <div className={css.answeredCard}>
            <p className={css.answered} role="status" data-question-answered="">
              <Icon icon={Check} size={16} className={css.check} />
              <span>{t('fin.chatq.answered')}</span>
            </p>
            {card.dossierIds.length > 0 ? (
              <Documents burrow={burrow} ids={card.dossierIds} onOpen={setOpened} flush fmt={fmt} />
            ) : null}
          </div>
        ) : null}
        {showDocuments && card.dossierIds.length > 0 && (state !== 'answered' || offer) ? (
          <Documents burrow={burrow} ids={card.dossierIds} onOpen={setOpened} fmt={fmt} />
        ) : null}
      </section>
      {opened ? (
        <DocumentPeek burrow={burrow} dossierId={opened} onClose={() => setOpened(null)} fmt={fmt} />
      ) : null}
    </DossierOpenContext.Provider>
  );
}

/** The documents a question is about: the first five, then all on “Show all”. */
function Documents({
  burrow,
  ids,
  onOpen,
  flush = false,
  fmt,
}: {
  burrow: string;
  ids: readonly string[];
  onOpen: (id: string) => void;
  /** Inside another frame: no border of its own. */
  flush?: boolean;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const [all, setAll] = useState(false);
  const shown = all ? ids : ids.slice(0, SHORT);
  return (
    <div className={cx(css.docs, flush && css.flush)}>
      <ul className={css.docList} aria-label={tp('fin.calm.documents', ids.length)}>
        {shown.map((id) => (
          <DocumentLine key={id} burrow={burrow} id={id} onOpen={onOpen} fmt={fmt} />
        ))}
      </ul>
      {ids.length > SHORT ? (
        <button
          type="button"
          className={cx(fin.linkish, css.more)}
          aria-expanded={all}
          data-question-all=""
          onClick={() => setAll((a) => !a)}
        >
          {all ? t('fin.calm.fewer') : tp('fin.calm.showAll', ids.length)}
        </button>
      ) : null}
    </div>
  );
}

/** What a list says of a document: who it is from (to, for a sale), its number and day, and its amount. */
function documentFacts(dossier: FinanceDossier, fmt: FinanceFormat) {
  const { fields } = dossier;
  const sale = dossier.kind === 'sales_invoice' || dossier.kind === 'sales_credit_note';
  const name = (sale ? fields.buyer.name : fields.supplier.name) ?? fmt.t('fin.docs.unnamed');
  const about = [
    fields.invoiceNumber ? fmt.t('fin.group.invoice', { number: fields.invoiceNumber }) : null,
    fields.issueDate ? fmt.day(fields.issueDate) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const amount = fields.totalGross !== null ? fmt.money(fields.totalGross, fields.currency) : null;
  return { name, about, amount };
}

/** One document: a press shows its original in place. One that can't be read (gone since) is left out. */
function DocumentLine({
  burrow,
  id,
  onOpen,
  fmt,
}: {
  burrow: string;
  id: string;
  onOpen: (id: string) => void;
  fmt: FinanceFormat;
}) {
  const read = useFinanceDossier({ params: { burrow, dossierId: id } });
  const dossier = read.data?.dossier;
  if (!dossier)
    return read.error ? null : (
      <li className={css.doc} aria-busy="true">
        <span className={css.docLoading} />
      </li>
    );
  const { name, about, amount } = documentFacts(dossier, fmt);
  return (
    <li className={css.doc} data-question-doc={id}>
      <button
        type="button"
        className={css.docButton}
        title={fmt.t('fin.chatq.seeInvoice')}
        onClick={() => onOpen(id)}
      >
        <span className={css.docMain}>
          <span className={css.docName}>{name}</span>
          {about ? <span className={css.docAbout}>{about}</span> : null}
        </span>
        {amount ? <span className={css.docAmount}>{amount}</span> : null}
      </button>
    </li>
  );
}

/** A document's original over Chat, with what it is, a way to its page in Finance, and Close. */
function DocumentPeek({
  burrow,
  dossierId,
  onClose,
  fmt,
}: {
  burrow: string;
  dossierId: string;
  onClose: () => void;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const read = useFinanceDossier({ params: { burrow, dossierId } });
  const dossier = read.data?.dossier ?? null;
  const facts = dossier ? documentFacts(dossier, fmt) : null;
  const doc = dossier ? shownDocument(dossier.documents) : null;
  return (
    <FinanceModal title={facts?.name ?? t('fin.chatq.seeInvoice')} onClose={onClose} width="lg">
      <div className={fin.modalBody} data-question-peek={dossierId}>
        {facts && (facts.about || facts.amount) ? (
          <p className={css.peekLine}>
            <span>{facts.about}</span>
            {facts.amount ? <span className={css.docAmount}>{facts.amount}</span> : null}
          </p>
        ) : null}
        <div className={css.peekDoc}>
          {doc ? (
            <Original burrow={burrow} document={doc} evidence={null} />
          ) : read.error ? (
            <p className={css.failed}>{t('fin.loadFailed')}</p>
          ) : (
            <div className={css.skeleton} aria-busy="true">
              <span />
            </div>
          )}
        </div>
        <div className={fin.modalActions}>
          {/* Its page in Finance is a real link, not shown in place again. */}
          <DossierOpenContext.Provider value={null}>
            <DossierLink id={dossierId} className={fin.btn}>
              {t('fin.chatq.openInFinance')}
            </DossierLink>
          </DossierOpenContext.Provider>
          <button type="button" className={cx(fin.btn, fin.primary)} onClick={onClose}>
            {t('fin.close')}
          </button>
        </div>
      </div>
    </FinanceModal>
  );
}
