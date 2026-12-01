/**
 * Finance → Questions (`/finance/questions?admin=<id|staging>&reason=<reason>`; Whombat finance.md): what Finance asks
 * the owner, grouped by business (the documents nobody could place first, as “Not chosen yet”) and by reason within
 * each, every document a row with Open. A hundred invoices from a backfill are one group with a count. The Inbox item's
 * Open lands here on its group.
 */

import { useFinanceDossiers, useFinanceQuestions } from '@whombat/client/finance/react';
import { useTheAgent } from '@whombat/client/react';
import type { FinanceAdministration, FinanceDossierSummary, QuestionReason } from '@whombat/core';
import {
  Building2,
  Calculator,
  CircleHelp,
  Copy,
  FileX,
  ListChecks,
  type LucideIcon,
  Receipt,
} from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useFinanceFormat } from './format';
import { groupQuestions } from './model';
import { DossierLink, EmptyCard, fin } from './parts';
import { type FinanceSearch, STAGING } from './search';

const REASON_ICON: Record<QuestionReason, LucideIcon> = {
  choose_administration: Building2,
  amounts_mismatch: Calculator,
  possible_duplicate: Copy,
  unreadable: FileX,
  unknown_vat: Receipt,
  check_fields: ListChecks,
  paid_by_other: CircleHelp,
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
  const questions = useFinanceQuestions({ params: { burrow }, query: { status: 'open', limit: 200 } });
  const dossiers = useFinanceDossiers({ params: { burrow }, query: { limit: 200 } });
  const byId = new Map((dossiers.data?.dossiers ?? []).map((d) => [d.id, d]));
  const only =
    search.admin === STAGING
      ? { administrationId: null, reason: search.reason }
      : search.admin
        ? { administrationId: search.admin, reason: search.reason }
        : { reason: search.reason };
  const groups = groupQuestions(
    questions.data?.questions ?? [],
    admins.map((a) => a.id),
    only,
  );
  const name = (id: string | null) =>
    id === null ? t('fin.notChosen') : (admins.find((a) => a.id === id)?.legalName ?? t('fin.notChosen'));

  if (questions.error && !questions.data)
    return (
      <div className={fin.body}>
        <EmptyCard title={t('fin.loadFailed')} />
      </div>
    );
  if (questions.data && groups.length === 0)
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
            <span>{g.count}</span>
          </div>
          {g.reasons.map((r) => (
            <section key={r.reason} className={fin.card} data-finance-reason={r.reason}>
              <div className={fin.reason}>
                <span className={fin.ic}>
                  <Icon icon={REASON_ICON[r.reason]} size={18} />
                </span>
                <div>
                  <h3>{t(`fin.q.${r.reason}`)}</h3>
                  <p>{t(`fin.q.${r.reason}.line`, { assistant: words.name })}</p>
                </div>
              </div>
              {r.questions.map((q) => {
                const d = q.dossierId ? byId.get(q.dossierId) : undefined;
                return q.dossierId ? (
                  <QuestionRow key={q.id} dossierId={q.dossierId} dossier={d} fmt={fmt} />
                ) : null;
              })}
            </section>
          ))}
        </section>
      ))}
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
