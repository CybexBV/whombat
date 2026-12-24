/**
 * Finance → Questions (`/finance/questions?admin=<id|staging>&reason=<reason>`; Whombat finance.md): what Finance asks
 * the owner, grouped by business (the documents nobody could place first, as “Not chosen yet”) and by reason within
 * each, every document a row with Open. A payment another business made for an invoice without a document is a row of
 * its bank line. A hundred invoices from a backfill are one group with a count. The Inbox item's Open lands here on its
 * group: the box answers only the business and reason it asks for. Questions come a page at a time with Show more,
 * each page with the documents and payments it names, and each business's count is the box's, over every page.
 */

import { useFinancePages } from '@whombat/client/finance/react';
import { useTheAgent } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceBankLine,
  FinanceDossierSummary,
  FinanceQuestion,
  QuestionReason,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { bankLineName } from '@whombat/core/finance';
import {
  Building2,
  Calculator,
  CircleHelp,
  Copy,
  FileX,
  Link2,
  ListChecks,
  type LucideIcon,
  Receipt,
} from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { pressWhenSeen } from '../../lib/pressWhenSeen';
import { useFinanceFormat } from './format';
import { groupQuestions } from './model';
import { DossierLink, EmptyCard, fin, TabLink } from './parts';
import { type FinanceSearch, STAGING } from './search';

const REASON_ICON: Record<QuestionReason, LucideIcon> = {
  choose_administration: Building2,
  amounts_mismatch: Calculator,
  possible_duplicate: Copy,
  unreadable: FileX,
  unknown_vat: Receipt,
  check_fields: ListChecks,
  paid_by_other: CircleHelp,
  credit_link: Link2,
};

export function QuestionsTab({
  burrow,
  admins,
  search,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const { words } = useTheAgent(burrow);
  // A page at a time, each with the documents and payments its questions are about, and the box's counts per business.
  const questions = useFinancePages(
    api.finance.questionsList,
    {
      params: { burrow },
      query: {
        status: 'open',
        limit: PAGE,
        ...(search.admin === STAGING
          ? { staging: true }
          : search.admin
            ? { administrationId: search.admin }
            : {}),
        ...(search.reason ? { reason: search.reason } : {}),
      },
    },
    (page) => page.nextCursor,
  );
  const pages = questions.pages;
  const byId = new Map(pages.flatMap((p) => p.dossiers ?? []).map((d) => [d.id, d]));
  const lines = new Map(pages.flatMap((p) => p.bankLines ?? []).map((l) => [l.id, l]));
  const groups = groupQuestions(
    pages.flatMap((p) => p.questions),
    admins.map((a) => a.id),
    pages[0]?.counts,
    questions.loaded && !questions.hasMore,
  );
  const name = (id: string | null) =>
    id === null ? t('fin.notChosen') : (admins.find((a) => a.id === id)?.legalName ?? t('fin.notChosen'));

  if (questions.error && !questions.loaded)
    return (
      <div className={fin.body}>
        <EmptyCard title={t('fin.loadFailed')} />
      </div>
    );
  if (questions.loaded && groups.length === 0)
    return (
      <div className={fin.body}>
        <EmptyCard title={t('fin.q.emptyTitle')} line={t('fin.q.emptyLine')} />
      </div>
    );

  return (
    <div className={cx(fin.body, fin.bodyTight)} data-finance-questions="">
      {groups.map((g) => (
        <section
          key={g.administrationId ?? STAGING}
          aria-label={name(g.administrationId)}
          className={fin.group}
        >
          <div className={fin.grp}>
            <h2>{name(g.administrationId)}</h2>
            {g.count === null ? null : <span>{g.count}</span>}
          </div>
          {g.reasons.map((r) => (
            <section key={r.reason} className={fin.card} data-finance-reason={r.reason}>
              <div className={fin.reason}>
                <span className={fin.ic}>
                  <Icon icon={REASON_ICON[r.reason]} size={18} />
                </span>
                <div>
                  <h3>{t(`fin.q.${r.reason}`)}</h3>
                  <p>{reasonLine(r.reason, r.questions, byId, lines, admins, words.name, fmt)}</p>
                </div>
              </div>
              {r.questions.map((q) => {
                const d = q.dossierId ? byId.get(q.dossierId) : undefined;
                const line = q.bankLineId ? lines.get(q.bankLineId) : undefined;
                return q.dossierId ? (
                  <QuestionRow key={q.id} dossierId={q.dossierId} dossier={d} fmt={fmt} />
                ) : line ? (
                  <BankLineRow
                    key={q.id}
                    line={line}
                    payer={admins.find((a) => a.id === line.administrationId)?.name ?? null}
                    fmt={fmt}
                  />
                ) : null;
              })}
            </section>
          ))}
        </section>
      ))}
      {questions.hasMore ? (
        <div className={cx(fin.row, fin.center)}>
          <button
            ref={pressWhenSeen}
            type="button"
            className={fin.linkish}
            data-questions-more=""
            disabled={questions.busy}
            onClick={questions.more}
          >
            {t('fin.showMore')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Questions a page holds; Show more reads the next page. */
const PAGE = 200;

/** A reason's line under its title; a payment from another business names that business when all its rows agree. */
function reasonLine(
  reason: QuestionReason,
  questions: readonly FinanceQuestion[],
  dossiers: ReadonlyMap<string, FinanceDossierSummary>,
  lines: ReadonlyMap<string, FinanceBankLine>,
  admins: readonly FinanceAdministration[],
  assistant: string,
  fmt: ReturnType<typeof useFinanceFormat>,
): string {
  const { t } = fmt;
  if (reason === 'paid_by_other') {
    const payers = new Set(
      questions.map((q) => (q.bankLineId ? lines.get(q.bankLineId)?.administrationId : undefined)),
    );
    const [only] = [...payers];
    const payer = payers.size === 1 && only ? admins.find((a) => a.id === only) : undefined;
    if (payer) return t('fin.q.paid_by_other.lineFrom', { business: payer.legalName });
  }
  // Without a number the box compared the amount and the day; with one, only the number is sure to match.
  if (
    reason === 'possible_duplicate' &&
    questions.length > 0 &&
    questions.every((q) => {
      const d = q.dossierId ? dossiers.get(q.dossierId) : undefined;
      return d !== undefined && !d.invoiceNumber;
    })
  ) {
    return t('fin.q.possible_duplicate.lineNoNumber');
  }
  return t(`fin.q.${reason}.line`, { assistant });
}

/** A payment another business's bank made, with Open on that business's bank lines. */
function BankLineRow({
  line,
  payer,
  fmt,
}: {
  line: FinanceBankLine;
  payer: string | null;
  fmt: ReturnType<typeof useFinanceFormat>;
}) {
  const { t } = fmt;
  const facts = [line.description, fmt.day(line.bookingDate), payer].filter(Boolean);
  return (
    <div className={fin.row} data-finance-question-line={line.id}>
      <div className={fin.tx}>
        <b>{bankLineName(line) ?? t('fin.bank.unknownWho')}</b>
        {facts.length ? <small>{facts.join(' · ')}</small> : null}
      </div>
      <div className={fin.fg}>
        <b>{fmt.money(Math.abs(line.amount), line.currency)}</b>
      </div>
      <TabLink tab="bank" search={{ admin: line.administrationId }} className={cx(fin.btn, fin.small)}>
        {t('fin.open')}
      </TabLink>
    </div>
  );
}

function QuestionRow({
  dossierId,
  dossier,
  fmt,
}: {
  dossierId: string;
  dossier: FinanceDossierSummary | undefined;
  fmt: ReturnType<typeof useFinanceFormat>;
}) {
  const { t } = fmt;
  const facts = [dossier?.invoiceNumber, dossier?.issueDate ? fmt.day(dossier.issueDate) : null].filter(
    Boolean,
  );
  return (
    <div className={cx(fin.row)} data-finance-question={dossierId}>
      <div className={fin.tx}>
        <b>{dossier?.counterpartyName ?? t('fin.docs.unnamed')}</b>
        {facts.length ? <small>{facts.join(' · ')}</small> : null}
      </div>
      {dossier?.totalGross !== null && dossier?.totalGross !== undefined ? (
        <div className={fin.fg}>
          <b>{fmt.money(dossier.totalGross, dossier.currency)}</b>
        </div>
      ) : null}
      <DossierLink id={dossierId} className={cx(fin.btn, fin.small)}>
        {t('fin.open')}
      </DossierLink>
    </div>
  );
}
