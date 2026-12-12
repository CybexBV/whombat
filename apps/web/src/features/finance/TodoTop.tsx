/**
 * The top of Finance → To do (Whombat finance.md, “To do and the overview”). What is missing from the books: a bank
 * account without statements, statements that stop before the next return's period ends, the opening balance, earlier
 * returns. Each has one action, *Later* to put it off for four weeks (a box from minor 97) and a way to leave it out for
 * good. Then each business's next VAT return, with how much of To do comes before it and a filter to only that. The box
 * decides both on To do's first page; these show them.
 */
import { useFinanceChange } from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type { FinanceAdministration, FinanceSetupFact, FinanceTodoVatLine, ImportKind } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { accountantEmailSpec, isFiscalYearStart } from '@whombat/core/finance';
import { FINANCE_SETUP_LATER_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import pg from './FinancePages.module.css';
import type { FinanceFormat } from './format';
import { AccountantEmailBox, openingImportKind } from './GuidedStart';
import { fin, Refusal, TabLink } from './parts';
import type { FinanceSearch } from './search';

const f = api.finance;

/** What one setup row says and offers. */
export interface SetupWords {
  title: string;
  line: string;
  /** The import that settles it. */
  kind: ImportKind;
  action: string;
  /** The words of leaving it out for good: what the owner's “no” means for this fact. */
  dismiss: string;
}

/**
 * A setup fact in the page's words, for the business it is about (`admin` tells a year's first day, and who keeps the
 * official books, apart).
 */
export function setupWords(
  fact: FinanceSetupFact,
  business: string,
  fmt: FinanceFormat,
  admin?: Pick<FinanceAdministration, 'fiscalYearStartMonth' | 'officialFiler'>,
): SetupWords {
  const { t } = fmt;
  switch (fact.kind) {
    case 'no_statements':
      return {
        title: t('fin.setup.no_statements', { business }),
        line: t('fin.setup.no_statements.line', { account: fact.bankAccountName }),
        kind: 'camt053',
        action: t('fin.setup.importStatements'),
        dismiss: t('fin.setup.dismiss'),
      };
    case 'statements_stop':
      return {
        title: t('fin.setup.statements_stop', { business, day: fmt.dayShort(fact.lastDay) }),
        // While the period still runs the statements are only behind: the words don't promise its last day yet.
        line:
          fact.periodEnded === false
            ? t('fin.setup.statements_stop.lineNewer', { account: fact.bankAccountName })
            : t('fin.setup.statements_stop.line', {
                period: fmt.period(fact.period),
                account: fact.bankAccountName,
                end: fmt.dayShort(fact.periodEnd),
              }),
        kind: 'camt053',
        action: t('fin.setup.importStatements'),
        dismiss: t('fin.setup.dismiss'),
      };
    case 'opening_balance': {
      // A year's export (auditfile) opens on the year's first day; books that start later take the figures as a CSV.
      const kind = openingImportKind({
        isYearStart: isFiscalYearStart(fact.startDate, admin?.fiscalYearStartMonth ?? 1),
      });
      const own = admin?.officialFiler === 'whombat';
      const day = fmt.day(fact.startDate);
      return {
        title: t('fin.setup.opening_balance', { business, day }),
        line:
          kind === 'xaf'
            ? t(own ? 'fin.setup.opening_balance.lineOwn' : 'fin.setup.opening_balance.line', { day })
            : t(own ? 'fin.setup.opening_balance.lineCsvOwn' : 'fin.setup.opening_balance.lineCsv', {
                day,
              }),
        kind,
        action: t('fin.setup.importFile'),
        dismiss: t('fin.setup.dismissNo'),
      };
    }
    case 'earlier_returns': {
      const periods =
        fact.count === 1
          ? fmt.period(fact.first)
          : t('fin.setup.periods', { first: fmt.period(fact.first), last: fmt.period(fact.last) });
      return {
        title: t(
          admin?.officialFiler === 'whombat' ? 'fin.setup.earlier_returnsOwn' : 'fin.setup.earlier_returns',
          {
            periods,
            business,
          },
        ),
        line: t('fin.setup.earlier_returns.line'),
        kind: 'reference_vat_csv',
        action: t('fin.setup.importReturns'),
        dismiss: t('fin.setup.dismissNoneFiled'),
      };
    }
  }
}

/** Missing from the books: one row per fact, in the box's order. */
export function SetupTodo({
  burrow,
  facts,
  admins,
  fmt,
}: {
  burrow: string;
  facts: readonly FinanceSetupFact[];
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  if (facts.length === 0) return null;
  const title = fmt.t('fin.setup.title');
  return (
    <section aria-label={title} data-todo-group="setup" className={fin.group}>
      <div className={fin.sec}>
        <h2>{title}</h2>
        <span>{fmt.t('fin.setup.line')}</span>
      </div>
      <div className={cx(fin.card, fin.todoCard)}>
        {facts.map((fact) => {
          const admin = admins.find((a) => a.id === fact.administrationId);
          return (
            <SetupRow
              key={`${fact.administrationId}|${fact.key}`}
              burrow={burrow}
              fact={fact}
              admin={admin}
              business={admin?.name ?? ''}
              fmt={fmt}
            />
          );
        })}
      </div>
    </section>
  );
}

function SetupRow({
  burrow,
  fact,
  admin,
  business,
  fmt,
}: {
  burrow: string;
  fact: FinanceSetupFact;
  admin: FinanceAdministration | undefined;
  business: string;
  fmt: FinanceFormat;
}) {
  const dismiss = useFinanceChange(burrow, f.setupDismiss);
  const toast = useToast();
  const [emailOpen, setEmailOpen] = useState(false);
  // *Later* only for a box that brings the fact back: an older one knows only leaving it out for good.
  const laterOn = protocolAtLeast(useSessionProtocol(), FINANCE_SETUP_LATER_MINOR);
  const words = setupWords(fact, business, fmt, admin);
  const busy = dismiss.isPending || dismiss.isSuccess;
  // An owner who keeps the official books has no accountant to write to.
  const canShowEmail =
    (fact.kind === 'opening_balance' || fact.kind === 'earlier_returns') &&
    admin?.officialFiler !== 'whombat';
  const emailSpec =
    canShowEmail && (fact.kind === 'opening_balance' || admin)
      ? accountantEmailSpec({
          businessName: admin?.legalName ?? business,
          startDate: fact.kind === 'opening_balance' ? fact.startDate : (admin?.startDate ?? ''),
          fiscalYearStartMonth: admin?.fiscalYearStartMonth ?? 1,
          // Null is “I'll ask my accountant”, so the email asks; an older box that doesn't send it leaves it out.
          vatFiling: admin?.vatFiling,
          earlierPeriods: fact.kind === 'earlier_returns' ? [fact.first, fact.last] : undefined,
        })
      : null;
  const answer = (later: boolean) =>
    dismiss.mutate(
      {
        params: { administrationId: fact.administrationId },
        body: later ? { key: fact.key, later: true } : { key: fact.key },
      },
      {
        // The row leaves To do: say when it comes back, or that it won't.
        onSuccess: (done) =>
          toast.show(
            done.until
              ? fmt.t('fin.setup.laterDone', { day: fmt.day(done.until) })
              : fmt.t('fin.setup.dismissed'),
          ),
      },
    );
  return (
    <div
      className={cx(fin.todoRow, dismiss.error || emailOpen ? fin.todoRowWrap : undefined)}
      data-todo-row={`setup:${fact.administrationId}:${fact.key}`}
      data-setup={fact.kind}
    >
      <span className={fin.kindChip}>{fmt.t('fin.setup.chip')}</span>
      <div className={fin.todoMain}>
        <b className={fin.todoTitle}>{words.title}</b>
        <small className={fin.todoLine}>{words.line}</small>
        {emailSpec ? (
          <div>
            <button
              type="button"
              className={fin.linkish}
              aria-expanded={emailOpen}
              data-setup-email={fact.key}
              onClick={() => setEmailOpen((o) => !o)}
            >
              {fmt.t(emailOpen ? 'fin.start.s4.emailHide' : 'fin.start.s4.emailToggle')}
            </button>
          </div>
        ) : null}
      </div>
      <div className={fin.todoActs}>
        <TabLink
          tab="import"
          search={{ admin: fact.administrationId, kind: words.kind }}
          className={cx(fin.btn, fin.small, fin.primary)}
          data-setup-import={words.kind}
        >
          {words.action}
        </TabLink>
        {laterOn ? (
          <button
            type="button"
            className={cx(fin.btn, fin.small)}
            disabled={busy}
            data-setup-later={fact.key}
            onClick={() => answer(true)}
          >
            {fmt.t('fin.setup.later')}
          </button>
        ) : null}
        <button
          type="button"
          className={cx(fin.btn, fin.small, pg.ghost)}
          disabled={busy}
          data-setup-dismiss={fact.key}
          onClick={() => answer(false)}
        >
          {words.dismiss}
        </button>
      </div>
      {emailOpen && emailSpec ? (
        <AccountantEmailBox spec={emailSpec} fmt={fmt} includeVatReturns compact />
      ) : null}
      <Refusal error={dismiss.error} />
    </div>
  );
}

/** “87 documents and 12 bank lines to do before it”, or that nothing is left. */
export function vatLineCounts(line: FinanceTodoVatLine, fmt: FinanceFormat): string {
  const parts = [
    line.documents > 0 ? fmt.tp('fin.vatLine.documents', line.documents) : null,
    line.bankLines > 0 ? fmt.tp('fin.vatLine.bankLines', line.bankLines) : null,
    line.others > 0 ? fmt.tp('fin.vatLine.others', line.others) : null,
  ].filter((p): p is string => p !== null);
  if (parts.length === 0) return fmt.t('fin.vatLine.clear');
  return fmt.t('fin.vatLine.before', { what: listWords(parts, fmt.locale) });
}

/** “a, b and c” in the page's language. */
function listWords(parts: readonly string[], locale: string): string {
  try {
    return new Intl.ListFormat(locale, { type: 'conjunction' }).format(parts);
  } catch {
    return parts.join(', ');
  }
}

/**
 * Each business's next VAT return: its period and due day, what of To do comes before it, and the filter to only that
 * (`?needs=<period>` with the business). With the filter on, its button shows everything again.
 */
export function VatReturnTodo({
  lines,
  admins,
  search,
  onSearch,
  fmt,
}: {
  lines: readonly FinanceTodoVatLine[];
  admins: readonly FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  if (lines.length === 0) return null;
  // The business's name only says something when To do shows more than one.
  const named = !search.admin && admins.length > 1;
  return (
    <div className={cx(fin.card, fin.todoCard)} data-todo-group="vat_return">
      {lines.map((line) => {
        const business = admins.find((a) => a.id === line.administrationId)?.name ?? '';
        const period = fmt.period(line.period);
        const values = { business, period, day: line.due ? fmt.dayShort(line.due) : '' };
        const on = search.needs === line.period && search.admin === line.administrationId;
        return (
          <div
            key={line.administrationId}
            className={fin.todoRow}
            data-todo-row={`vat_return:${line.administrationId}:${line.period}`}
            data-vat-line-count={line.documents + line.bankLines + line.others}
          >
            <span className={fin.kindChip}>{t('fin.vatLine.chip')}</span>
            <div className={fin.todoMain}>
              <b className={fin.todoTitle}>
                {t(named ? 'fin.vatLine.titleOf' : 'fin.vatLine.title', values)}
              </b>
              <small className={fin.todoLine}>{vatLineCounts(line, fmt)}</small>
            </div>
            <div className={fin.todoActs}>
              {line.documents + line.bankLines + line.others > 0 || on ? (
                <button
                  type="button"
                  className={cx(fin.btn, fin.small)}
                  aria-pressed={on}
                  data-vat-line-only={line.period}
                  onClick={() =>
                    onSearch(
                      on
                        ? { ...search, needs: undefined }
                        : { ...search, admin: line.administrationId, needs: line.period },
                    )
                  }
                >
                  {on
                    ? t('fin.todo.everything')
                    : t('fin.vatLine.only', { period: periodShort(line.period, fmt) })}
                </button>
              ) : (
                <TabLink
                  tab="reports"
                  search={{ admin: line.administrationId, report: 'vat', period: line.period }}
                  className={fin.linkish}
                >
                  {t('fin.ready.openVatReturn')}
                </TabLink>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** A quarter without its year (“Q4”), as the button says it next to the title; a month or a year as itself. */
function periodShort(period: string, fmt: FinanceFormat): string {
  const quarter = /^\d{4}-Q([1-4])$/.exec(period);
  return quarter ? fmt.t('fin.quarterOnly', { n: Number(quarter[1]) }) : fmt.period(period);
}
