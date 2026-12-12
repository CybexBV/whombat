/**
 * Finance → Import (`/finance/import`, a page of its own reached from the header's Add menu and the Bank cards; Whombat
 * finance.md): for the business the header picked, pick the kind (an audit file, an opening balance, a bank statement,
 * a payroll journal or the accountant's VAT figures; `?kind=` picks it first), drop the file, read what it would do (the
 * period, counts, totals and anything to know) before anything changes, then Import and follow its progress and what it
 * brought. Earlier imports, each with what it brought, and the pay runs a payroll journal brought in are listed below.
 * Another business starts the page afresh.
 */

import { financeRefusal } from '@whombat/client/finance';
import { financeFileSource } from '@whombat/client/finance/photo';
import {
  previewBody,
  useFinanceBankAccounts,
  useFinanceChange,
  useFinanceDocument,
  useFinanceImport,
  useFinanceImports,
  useFinancePayrollRuns,
  useFinanceUpload,
} from '@whombat/client/finance/react';
import {
  FINANCE_DOCUMENT_MAX_BYTES,
  type FinanceAdministration,
  type FinanceImport,
  type ImportKind,
  type ImportPreview,
} from '@whombat/core';
import { api, FINANCE_ERROR_CODES } from '@whombat/core/contracts';
import { isCalendarDate } from '@whombat/core/finance';
import { ChevronLeft, Copy, FileText, Landmark, Upload } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import pg from './FinancePages.module.css';
import { type FinanceFormat, ibanGroups, useFinanceFormat } from './format';
import { importSummaryParts, periodsSince } from './model';
import { Dot, fin, PlainSelect, Refusal, TabLink, today, useRefusalWords } from './parts';
import { type FinanceSearch, STAGING } from './search';

const KINDS: readonly { kind: ImportKind; format: string }[] = [
  { kind: 'xaf', format: 'XAF' },
  { kind: 'opening_csv', format: 'CSV' },
  { kind: 'camt053', format: 'CAMT.053 · XML' },
  { kind: 'payroll_csv', format: 'CSV' },
  { kind: 'reference_vat_csv', format: 'CSV' },
];

interface Chosen {
  name: string;
  size: number;
  documentId: string;
}

type Target = 'books' | 'reference';

/**
 * The VAT periods an accountant's return can be for, newest first: this one and those before it, back to the books'
 * first day.
 */
export function filedPeriods(
  admin: Pick<FinanceAdministration, 'vatPeriod' | 'startDate'>,
  day: string,
): string[] {
  return periodsSince(admin.vatPeriod, day, admin.startDate);
}

export function ImportTab({
  burrow,
  admins,
  admin: chosen,
  search,
  onSearch,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  /** The business the header picked; without it, the address's or the first. */
  admin?: string;
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
}) {
  const { t } = useFinanceFormat();
  const admin =
    admins.find((a) => a.id === chosen) ??
    admins.find((a) => a.id === search.admin && search.admin !== STAGING) ??
    admins[0] ??
    null;
  return (
    <div className={fin.body}>
      <TabLink
        tab={search.needs ? 'todo' : 'overview'}
        search={admin ? { admin: admin.id, ...(search.needs ? { needs: search.needs } : {}) } : {}}
        className={fin.back}
      >
        <Icon icon={ChevronLeft} size={16} />
        {t(search.needs ? 'fin.dos.backTodo' : 'fin.place')}
      </TabLink>
      {/* Another business starts with nothing chosen: what was dropped for one is never imported into another. */}
      {admin ? (
        <ImportPage
          key={admin.id}
          burrow={burrow}
          admins={admins}
          admin={admin}
          search={search}
          onSearch={onSearch}
        />
      ) : null}
    </div>
  );
}

function ImportPage({
  burrow,
  admins,
  admin,
  search,
  onSearch,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  admin: FinanceAdministration;
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const kind: ImportKind = search.kind ?? 'camt053';
  const { upload } = useFinanceUpload(burrow);
  const refusal = useRefusalWords();
  const preview = useFinanceChange(burrow, api.finance.importsPreview);
  const run = useFinanceChange(burrow, api.finance.importsRun);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [sending, setSending] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [importId, setImportId] = useState<string | null>(null);
  // An audit file goes into the books or is kept as the accountant's figures; their VAT return names its period.
  const [target, setTarget] = useState<Target>('books');
  const [chosenPeriod, setChosenPeriod] = useState<string | null>(null);
  const current = useFinanceImport(burrow, importId);
  // A statement's figures are in its bank account's currency.
  const banks = useFinanceBankAccounts({
    params: { burrow },
    query: { administrationId: admin.id },
  });
  const input = useRef<HTMLInputElement>(null);
  const periods = filedPeriods(admin, today());
  // Without a choice: the last period that is over, as the accountant last filed it.
  const period =
    chosenPeriod && periods.includes(chosenPeriod) ? chosenPeriod : (periods[1] ?? periods[0] ?? '');
  // Monotonic generation ids keep superseded uploads and stale previews from overwriting newer selections.
  const uploadGen = useRef(0);
  const previewGen = useRef(0);
  const liveRef = useRef({ kind, target, period });
  liveRef.current = { kind, target, period };

  useEffect(() => {
    return () => {
      uploadGen.current += 1;
      previewGen.current += 1;
    };
  }, []);

  const reset = () => {
    uploadGen.current += 1;
    previewGen.current += 1;
    setSending(null);
    setChosen(null);
    setImportId(null);
    setUploadError(null);
    preview.reset();
    run.reset();
  };

  /** What the file would do, read again when the person changes where it goes or the period it covers. */
  const ask = (documentId: string, options: { kind?: ImportKind; target: Target; period: string }) => {
    const gen = ++previewGen.current;
    setImportId(null);
    preview.reset();
    run.reset();
    preview.mutate(
      {
        body: previewBody({
          administrationId: admin.id,
          kind: options.kind ?? liveRef.current.kind,
          documentId,
          target: options.target,
          period: options.period,
        }),
      },
      {
        onSuccess: (answer) => {
          if (previewGen.current === gen) setImportId(answer.import.id);
        },
      },
    );
  };

  /**
   * Import what the preview showed. When the business changed since (its settings, its chart), the import is refused as
   * stale: the preview is read again under the refusal's words, so the person looks at it before importing.
   */
  const runImport = (importId: string) =>
    run.mutate(
      { params: { importId } },
      {
        onError: (error) => {
          if (financeRefusal(error)?.code !== 'stale' || !chosen) return;
          const gen = ++previewGen.current;
          const live = liveRef.current;
          preview.mutate(
            {
              body: previewBody({
                administrationId: admin.id,
                kind: live.kind,
                documentId: chosen.documentId,
                target: live.target,
                period: live.period,
              }),
            },
            {
              onSuccess: (answer) => {
                if (previewGen.current === gen) setImportId(answer.import.id);
              },
            },
          );
        },
      },
    );

  const chooseTarget = (next: Target) => {
    setTarget(next);
    liveRef.current = { ...liveRef.current, target: next };
    if (chosen && next !== target) ask(chosen.documentId, { target: next, period: liveRef.current.period });
  };

  const choosePeriod = (next: string) => {
    setChosenPeriod(next);
    liveRef.current = { ...liveRef.current, period: next };
    if (chosen && next !== period) ask(chosen.documentId, { target: liveRef.current.target, period: next });
  };

  const choose = async (file: File | undefined) => {
    if (!file) return;
    reset();
    const gen = uploadGen.current;
    if (file.size > FINANCE_DOCUMENT_MAX_BYTES) {
      setUploadError(t('fin.err.too_large'));
      return;
    }
    setSending(0);
    try {
      // Any photo goes without its metadata, as on every Finance picker.
      const done = await upload(await financeFileSource(file), {
        purpose: 'import',
        administrationId: admin.id,
        onProgress: (p) => {
          if (uploadGen.current !== gen) return;
          setSending(p.total ? Math.round((p.sent / p.total) * 100) : 0);
        },
      });
      if (uploadGen.current !== gen) return;
      setSending(null);
      if (!done.documentId) {
        setUploadError(t('fin.err.upload_mismatch'));
        return;
      }
      setChosen({ name: file.name, size: file.size, documentId: done.documentId });
      const live = liveRef.current;
      ask(done.documentId, { kind: live.kind, target: live.target, period: live.period });
    } catch (error) {
      if (uploadGen.current !== gen) return;
      setSending(null);
      setUploadError(refusal(error));
    }
  };

  const imp = current.data?.import ?? preview.data?.import ?? null;
  const requested =
    kind === 'camt053' && search.bank
      ? banks.data?.bankAccounts.find((a) => a.id === search.bank)
      : undefined;

  return (
    <div className={pg.inside} data-finance-import={kind}>
      {requested && search.since && search.until ? (
        <p className={fin.hint} data-requested-statement="">
          {t('fin.focus.checkBalances', {
            account: requested.name,
            from: fmt.day(search.since),
            to: fmt.day(search.until),
          })}
        </p>
      ) : null}
      <section className={fin.card}>
        <div className={fin.ch}>
          <h3>{t('fin.imp.what')}</h3>
        </div>
        <div className={fin.kinds}>
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              className={fin.kind}
              aria-pressed={kind === k.kind}
              data-kind={k.kind}
              onClick={() => {
                reset();
                onSearch({ ...search, kind: k.kind });
              }}
            >
              <b>{t(`fin.imp.kind.${k.kind}`)}</b>
              <small>{t(`fin.imp.kind.${k.kind}.line`)}</small>
              <span className={fin.fmt}>{k.format}</span>
            </button>
          ))}
        </div>
        {kind === 'xaf' ? (
          <div className={cx(fin.pad, fin.filters)} data-import-target={target}>
            <span className={cx(fin.muted, fin.small13)} id="fin-import-target">
              {t('fin.imp.target')}
            </span>
            {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not form fields */}
            <div className={cx(fin.seg, fin.segScroll)} role="group" aria-labelledby="fin-import-target">
              {(['books', 'reference'] as const).map((x) => (
                <button
                  key={x}
                  type="button"
                  aria-pressed={target === x}
                  data-target={x}
                  onClick={() => chooseTarget(x)}
                >
                  {t(`fin.imp.target.${x}`)}
                </button>
              ))}
            </div>
          </div>
        ) : kind === 'reference_vat_csv' ? (
          <div className={cx(fin.pad, fin.filters)} data-import-period={period}>
            <span className={cx(fin.muted, fin.small13)} aria-hidden="true">
              {t('fin.imp.vatPeriod')}
            </span>
            <PlainSelect
              label={t('fin.imp.vatPeriod')}
              value={period}
              onChange={choosePeriod}
              options={periods.map((p) => ({ value: p, label: fmt.period(p) }))}
            />
          </div>
        ) : null}
        <div className={fin.pad}>
          <section
            className={fin.drop}
            aria-label={t('fin.imp.drop')}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void choose(e.dataTransfer.files[0]);
            }}
          >
            <Icon icon={chosen ? FileText : Upload} size={20} />
            <div>
              <b>
                {chosen
                  ? chosen.name
                  : sending !== null
                    ? t('fin.imp.sending', { pct: sending })
                    : t('fin.imp.drop')}
              </b>
              <small>
                {chosen
                  ? t('fin.imp.fileFor', { size: fmt.size(chosen.size), business: admin.legalName })
                  : t('fin.imp.dropLine')}
              </small>
            </div>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              disabled={sending !== null}
              onClick={() => input.current?.click()}
            >
              {chosen ? t('fin.imp.chooseAnother') : t('fin.imp.chooseFile')}
            </button>
            <input
              ref={input}
              type="file"
              className={fin.hiddenInput}
              tabIndex={-1}
              aria-hidden="true"
              accept={
                kind === 'camt053' || kind === 'xaf' ? '.xml,.xaf,application/xml,text/xml' : '.csv,text/csv'
              }
              onChange={(e) => {
                void choose(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </section>
          {uploadError ? <p className={fin.formError}>{uploadError}</p> : null}
        </div>
      </section>
      {preview.isPending ? <p className={fin.shadow}>{t('fin.imp.reading')}</p> : null}
      <Refusal error={preview.error} />
      {imp ? (
        <PreviewCard
          imp={imp}
          business={admins.find((a) => a.id === imp.administrationId)?.name ?? ''}
          startDate={admins.find((a) => a.id === imp.administrationId)?.startDate ?? admin.startDate}
          ownBooks={(admins.find((a) => a.id === imp.administrationId) ?? admin).officialFiler === 'whombat'}
          currency={previewCurrency(
            imp,
            banks.data?.bankAccounts.find((b) => b.iban === imp.preview?.bank?.iban)?.currency,
            admins.find((a) => a.id === imp.administrationId)?.baseCurrency,
          )}
          fmt={fmt}
          running={run.isPending}
          onRun={() => runImport(imp.id)}
          onCancel={reset}
        />
      ) : null}
      <Refusal error={run.error} />
      <Earlier burrow={burrow} admins={admins} fmt={fmt} />
      <PayRuns burrow={burrow} admin={admin} fmt={fmt} />
    </div>
  );
}

/** What a finished import brought, in a few words (“opening balance · 5 open invoices”). */
function broughtWords(imp: FinanceImport, fmt: FinanceFormat): string {
  return importSummaryParts(imp)
    .map((p) => ('n' in p ? fmt.tp(p.key, p.n) : fmt.t(p.key)))
    .join(' · ');
}

function counts(preview: ImportPreview, kind: ImportKind, fmt: FinanceFormat) {
  const { t } = fmt;
  const c = preview.counts;
  const tiles: { label: string; value: string; note?: string }[] = [];
  if (c.statements) tiles.push({ label: t('fin.imp.count.statements'), value: String(c.statements) });
  if (c.bankLines)
    tiles.push({
      label: t('fin.imp.count.bankLines'),
      value: String(c.bankLines),
      note: t('fin.imp.count.bankLinesNew', { n: c.bankLinesNew }),
    });
  if (c.entries) tiles.push({ label: t('fin.imp.count.entries'), value: String(c.entries) });
  if (c.lines && kind !== 'camt053') tiles.push({ label: t('fin.imp.count.lines'), value: String(c.lines) });
  if (c.accounts)
    tiles.push({
      label: t('fin.imp.count.accounts'),
      value: String(c.accounts),
      note: t('fin.imp.count.accountsNew', { n: c.accountsNew }),
    });
  if (c.openItems) tiles.push({ label: t('fin.imp.count.openItems'), value: String(c.openItems) });
  if (c.payrollRuns) tiles.push({ label: t('fin.imp.count.payrollRuns'), value: String(c.payrollRuns) });
  return tiles;
}

/**
 * What a preview's money is in: what the file says (a statement file's own currency, or null for statements in several,
 * which have no one total), else the bank account of a one-account statement file, else the business's own currency. A
 * statement file of several accounts previewed before the file said it has no currency to trust: it shows no total.
 */
export function previewCurrency(
  imp: FinanceImport,
  accountCurrency: string | undefined,
  businessCurrency: string | undefined,
): string | null | undefined {
  const p = imp.preview;
  if (p?.totals.currency !== undefined) return p.totals.currency;
  if (imp.kind === 'camt053') return p?.bank ? (accountCurrency ?? businessCurrency) : null;
  return businessCurrency;
}

/** How many of a preview's problems its card lists before “Show more”. */
const PROBLEMS_FIRST = 8;

function PreviewCard({
  imp,
  business,
  startDate,
  ownBooks,
  currency,
  fmt,
  running,
  onRun,
  onCancel,
}: {
  imp: FinanceImport;
  business: string;
  startDate: string;
  /** The owner keeps the books: a file with the wrong first day comes from their previous program, not an accountant. */
  ownBooks: boolean;
  /**
   * What the file's amounts are in: the business's own currency, or a statement file's (its accounts'); null for a
   * statement file whose money has no one currency, which shows no total.
   */
  currency: string | null | undefined;
  fmt: FinanceFormat;
  running: boolean;
  onRun: () => void;
  onCancel: () => void;
}) {
  const { t } = fmt;
  const p = imp.preview;
  const blocking = p?.problems.some((x) => x.blocking) ?? false;
  // A run that stopped on the file (another business's, say) says why, rather than what the preview said before.
  const problems =
    imp.status === 'failed' && imp.error?.problems?.length ? imp.error.problems : (p?.problems ?? []);
  // The first few, and every one on request: running the import leaves as it was each changed pay run the list names,
  // so none of them may stay out of reach. The box lists the blocking ones first, then the changed runs.
  const [allFor, setAllFor] = useState<string | null>(null);
  const shown = allFor === imp.id ? problems : problems.slice(0, PROBLEMS_FIRST);
  // Money in and out of bank accounts needn't be equal: only a file of entries adds up when its two sides are.
  const bankFile = imp.kind === 'camt053';
  const addsUp = p && !bankFile ? p.totals.debit === p.totals.credit : false;
  const toImport = p ? p.counts.bankLinesNew || p.counts.lines || p.counts.entries : 0;
  const errorCode = imp.error?.code ?? null;
  const errorWords =
    errorCode && (FINANCE_ERROR_CODES as readonly string[]).includes(errorCode)
      ? t(`fin.err.${errorCode}` as never)
      : t('fin.err.failed');
  return (
    <section className={fin.card} data-import-status={imp.status}>
      <div className={fin.ch}>
        <h3>{t('fin.imp.before')}</h3>
        <div className={fin.chRight}>
          <span>{imp.status === 'previewed' ? t('fin.imp.nothingYet') : null}</span>
        </div>
      </div>
      {p?.bank ? (
        <BankFigures
          preview={p}
          bank={p.bank}
          business={business}
          currency={currency ?? undefined}
          fmt={fmt}
        />
      ) : p ? (
        <>
          {p.from && p.to ? (
            <div className={cx(fin.row, fin.first)}>
              <div className={fin.tx}>
                <b>{t(`fin.imp.kind.${imp.kind}`)}</b>
                <small>{t('fin.imp.span', { from: fmt.day(p.from), to: fmt.day(p.to) })}</small>
              </div>
            </div>
          ) : null}
          <div className={fin.kpis}>
            {counts(p, imp.kind, fmt)
              .slice(0, 2)
              .map((tile) => (
                <div key={tile.label} className={fin.kpi}>
                  <span className={fin.label}>{tile.label}</span>
                  <b>{tile.value}</b>
                  {tile.note ? <small>{tile.note}</small> : null}
                </div>
              ))}
            {/* Totals only in the one currency the file's money is in, never across two. */}
            {currency !== null ? (
              <>
                <div className={fin.kpi} data-preview-total="debit">
                  <span className={fin.label}>
                    {bankFile ? t('fin.imp.bank.moneyIn') : t('fin.imp.total.debit')}
                  </span>
                  <b>{fmt.money(p.totals.debit, currency)}</b>
                </div>
                <div className={fin.kpi} data-preview-total="credit">
                  <span className={fin.label}>
                    {bankFile ? t('fin.imp.bank.moneyOut') : t('fin.imp.total.credit')}
                  </span>
                  <b>{fmt.money(bankFile ? -p.totals.credit : p.totals.credit, currency)}</b>
                  {addsUp ? (
                    <small>
                      <Dot tone="ok" /> {t('fin.imp.addsUp')}
                    </small>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
          {bankFile ? <BankRepeats preview={p} fmt={fmt} /> : null}
        </>
      ) : null}
      {problems.length ? (
        <div className={fin.row}>
          <span className={cx(fin.ic, fin.icWarn)}>
            <Icon icon={Copy} size={17} />
          </span>
          <div className={fin.tx}>
            <b>{fmt.tp('fin.imp.problems', problems.length)}</b>
            {shown.map((x, i) => {
              const openingDateLine =
                x.code === 'opening_date'
                  ? x.at && isCalendarDate(x.at)
                    ? t(
                        imp.kind === 'opening_csv'
                          ? ownBooks
                            ? 'fin.imp.openingDate.csvOwn'
                            : 'fin.imp.openingDate.csv'
                          : ownBooks
                            ? 'fin.imp.openingDate.xafOwn'
                            : 'fin.imp.openingDate.xaf',
                        { fileDate: fmt.day(x.at), startDate: fmt.day(startDate), business },
                      )
                    : t(ownBooks ? 'fin.imp.openingDate.noFileDateOwn' : 'fin.imp.openingDate.noFileDate', {
                        startDate: fmt.day(startDate),
                      })
                  : null;
              return (
                <small
                  // biome-ignore lint/suspicious/noArrayIndexKey: a preview's list never reorders, and one kept before may say two problems in the same words
                  key={`${i}:${x.code}`}
                  className={x.blocking ? fin.warnText : undefined}
                  data-import-problem={x.code}
                >
                  {openingDateLine ? (
                    openingDateLine
                  ) : (
                    <>
                      {t(`fin.imp.problem.${x.code}`)}
                      {x.at ? ` · ${x.at}` : ''}
                      {/* The line its run starts on: two runs whose references read alike are never said alike. */}
                      {x.line ? ` · ${t('fin.imp.problemLine', { line: x.line })}` : ''}
                      {x.blocking ? ` · ${t('fin.imp.blocking')}` : ''}
                    </>
                  )}
                </small>
              );
            })}
            {shown.length < problems.length ? (
              <button
                type="button"
                className={fin.linkish}
                data-import-problems-more=""
                onClick={() => setAllFor(imp.id)}
              >
                {t('fin.showMore')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {imp.status === 'running' ? (
        <>
          <p className={cx(fin.txt, fin.pad)}>
            {t('fin.imp.running', { done: imp.progress.done, total: imp.progress.total })}
          </p>
          <div
            className={fin.progress}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={imp.progress.total || 1}
            aria-valuenow={imp.progress.done}
          >
            <span
              style={{ width: `${imp.progress.total ? (imp.progress.done / imp.progress.total) * 100 : 0}%` }}
            />
          </div>
        </>
      ) : imp.status === 'done' ? (
        <p className={cx(fin.toast, fin.pad)} role="status">
          {imp.summary ? t('fin.imp.doneWhat', { what: broughtWords(imp, fmt) }) : t('fin.imp.done')}
        </p>
      ) : imp.status === 'failed' ? (
        <>
          <p className={cx(fin.formError, fin.pad)} role="alert">
            {t('fin.imp.failed', { why: errorWords })}
          </p>
          {/* An import that stopped goes on where it stopped, or starts over for the accountant's figures. */}
          <div className={fin.actionbar}>
            <button
              type="button"
              className={cx(fin.btn, fin.primary)}
              disabled={running}
              data-run-import=""
              onClick={onRun}
            >
              {t('fin.imp.runAgain')}
            </button>
            <button type="button" className={fin.btn} onClick={onCancel}>
              {t('fin.cancel')}
            </button>
          </div>
        </>
      ) : (
        <div className={fin.actionbar}>
          <button
            type="button"
            className={cx(fin.btn, fin.primary)}
            disabled={blocking || running}
            data-run-import=""
            onClick={onRun}
          >
            {toImport ? fmt.tp('fin.imp.runLines', toImport) : t('fin.imp.run')}
          </button>
          <button type="button" className={fin.btn} onClick={onCancel}>
            {t('fin.cancel')}
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * A bank statement file for one account, as the mock has it: the account and period, its opening and closing balance
 * with the money in and out between them (each line the file repeats counted once), the lines an earlier file brought
 * in already, and apart from those the lines the file itself holds twice. When the file's statements of one day can't be
 * ordered, it says so instead of an opening and a closing balance.
 */
function BankFigures({
  preview,
  bank,
  business,
  currency,
  fmt,
}: {
  preview: ImportPreview;
  bank: NonNullable<ImportPreview['bank']>;
  business: string;
  currency: string | undefined;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const c = preview.counts;
  // Said only when the figures shown add up, also for a preview kept from before the server checked that itself.
  const addsUp = bank.addsUp && bank.opening + preview.totals.debit - preview.totals.credit === bank.closing;
  const all: { key: string; amount: number; note: ReactNode }[] = [
    {
      key: 'opening',
      amount: bank.opening,
      note:
        bank.followsOn === null ? null : bank.followsOn ? (
          t('fin.imp.bank.followsOn')
        ) : (
          <span className={fin.warnText}>{t('fin.imp.bank.notFollowing')}</span>
        ),
    },
    { key: 'moneyIn', amount: preview.totals.debit, note: fmt.tp('fin.imp.sum.lines', bank.linesIn) },
    { key: 'moneyOut', amount: -preview.totals.credit, note: fmt.tp('fin.imp.sum.lines', bank.linesOut) },
    {
      key: 'closing',
      amount: bank.closing,
      note: addsUp ? (
        <>
          <Dot tone="ok" /> {t('fin.imp.addsUp')}
        </>
      ) : null,
    },
  ];
  const tiles = bank.unordered
    ? all.filter((tile) => tile.key === 'moneyIn' || tile.key === 'moneyOut')
    : all;
  return (
    <>
      <div className={cx(fin.row, fin.first)} data-preview-bank="">
        <span className={fin.ic}>
          <Icon icon={Landmark} size={17} />
        </span>
        <div className={fin.tx}>
          <b>{t('fin.imp.bank.head', { iban: ibanGroups(bank.iban), business })}</b>
          <small>
            {preview.from && preview.to
              ? `${t('fin.imp.span', { from: fmt.day(preview.from), to: fmt.day(preview.to) })} · `
              : ''}
            {fmt.tp('fin.imp.bank.lines', c.bankLines, { fresh: c.bankLinesNew })}
          </small>
        </div>
      </div>
      <div className={fin.kpis}>
        {tiles.map((tile) => (
          <div key={tile.key} className={fin.kpi}>
            <span className={fin.label}>{t(`fin.imp.bank.${tile.key}` as never)}</span>
            <b>{fmt.money(tile.amount, currency)}</b>
            {tile.note ? <small>{tile.note}</small> : null}
          </div>
        ))}
      </div>
      {bank.unordered ? (
        <p className={cx(fin.txt, fin.small13)} data-preview-bank-unordered="">
          {t('fin.imp.bank.unordered')}
        </p>
      ) : null}
      {bank.beforeUnknown ? (
        <p className={cx(fin.txt, fin.small13)} data-preview-bank-before-unknown="">
          {t('fin.imp.bank.beforeUnknown')}
        </p>
      ) : null}
      <BankRepeats preview={preview} fmt={fmt} />
    </>
  );
}

/**
 * The lines of a statement file an earlier file brought in already, and apart from those the lines the file itself
 * holds twice: both are skipped. A line the preview can't tell is neither.
 */
function BankRepeats({ preview, fmt }: { preview: ImportPreview; fmt: FinanceFormat }) {
  const c = preview.counts;
  // A line the file holds twice is a repeat of it, not one imported before: each is said apart.
  const repeated = c.bankLinesRepeated ?? 0;
  // As the server counted them; a preview made before it did is told from the lines left over, unless it holds a line
  // it can't tell, which would be taken for one imported before.
  const unsure = preview.problems.some((p) => p.code === 'unclear_repeat');
  const known =
    c.bankLinesImportedBefore ?? (unsure ? 0 : Math.max(c.bankLines - c.bankLinesNew - repeated, 0));
  return (
    <>
      {known > 0 ? (
        <div className={fin.row} data-preview-known={known}>
          <span className={cx(fin.ic, fin.icWarn)}>
            <Icon icon={Copy} size={17} />
          </span>
          <div className={fin.tx}>
            <b>{fmt.tp('fin.imp.bank.known', known)}</b>
            <small>{fmt.tp('fin.imp.bank.skipped', known)}</small>
          </div>
        </div>
      ) : null}
      {repeated > 0 ? (
        <div className={fin.row} data-preview-repeated={repeated}>
          <span className={cx(fin.ic, fin.icWarn)}>
            <Icon icon={Copy} size={17} />
          </span>
          <div className={fin.tx}>
            <b>{fmt.tp('fin.imp.bank.repeated', repeated)}</b>
            <small>{fmt.tp('fin.imp.bank.skipped', repeated)}</small>
          </div>
        </div>
      ) : null}
    </>
  );
}

function Earlier({
  burrow,
  admins,
  fmt,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const imports = useFinanceImports({ params: { burrow }, query: { limit: 10 } });
  const list = imports.data?.imports ?? [];
  return (
    <section className={fin.card} data-finance-imports="">
      <div className={fin.ch}>
        <h3>{t('fin.imp.earlier')}</h3>
      </div>
      {imports.data && list.length === 0 ? (
        <p className={cx(fin.txt, fin.pad, fin.muted)}>{t('fin.imp.noneYet')}</p>
      ) : null}
      {list.map((imp, i) => (
        <EarlierRow
          key={imp.id}
          burrow={burrow}
          imp={imp}
          first={i === 0}
          business={admins.find((a) => a.id === imp.administrationId)?.name ?? ''}
          fmt={fmt}
        />
      ))}
    </section>
  );
}

function EarlierRow({
  burrow,
  imp,
  first,
  business,
  fmt,
}: {
  burrow: string;
  imp: FinanceImport;
  first: boolean;
  business: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const doc = useFinanceDocument({ params: { burrow, documentId: imp.documentId } });
  const when = fmt.dayShort(imp.finishedAt ?? imp.createdAt);
  const brought = imp.status === 'done' ? broughtWords(imp, fmt) : '';
  return (
    <div className={cx(fin.row, first && fin.first)} data-import={imp.id}>
      <span className={fin.ic}>
        <Icon icon={FileText} size={17} />
      </span>
      <div className={fin.tx}>
        <b>{doc.data?.document.name ?? t(`fin.imp.kind.${imp.kind}`)}</b>
        <small>{t('fin.imp.earlierLine', { kind: t(`fin.imp.kind.${imp.kind}`), business })}</small>
      </div>
      <div className={fin.fg}>
        {brought ? <span className={fin.brought}>{brought}</span> : null}
        <small className={imp.status === 'failed' ? fin.warnText : undefined}>
          {t(`fin.imp.state.${imp.status}`, { date: when })}
        </small>
      </div>
    </div>
  );
}

function PayRuns({
  burrow,
  admin,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const runs = useFinancePayrollRuns({
    params: { burrow },
    query: { administrationId: admin.id, limit: 50 },
  });
  const list = runs.data?.runs ?? [];
  return (
    <section className={fin.card} data-finance-payroll="">
      <div className={fin.ch}>
        <h3>{t('fin.pay.title')}</h3>
      </div>
      {runs.data && list.length === 0 ? (
        <p className={cx(fin.txt, fin.pad, fin.muted)}>{t('fin.pay.none')}</p>
      ) : null}
      {list.map((r, i) => (
        <div key={r.id} className={cx(fin.row, i === 0 && fin.first)} data-payroll-run={r.id}>
          <div className={fin.tx}>
            <b>{fmt.period(r.period)}</b>
            <small>{t('fin.pay.line', { provider: r.provider, ref: r.runRef })}</small>
          </div>
          <div className={fin.fg}>
            <small>{r.proposalId ? t('fin.pay.booked') : t('fin.pay.notBooked')}</small>
          </div>
        </div>
      ))}
    </section>
  );
}
