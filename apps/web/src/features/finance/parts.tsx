/**
 * Finance's small shared pieces (Whombat finance.md; docs/design-handoff/finance): the status chip and dot, a field's
 * source marker, the business picker, a link to a tab that keeps the business, an empty card and a refusal's words.
 */
import { Link } from '@tanstack/react-router';
import { type FinanceChart, type FinanceView, financeRefusal } from '@whombat/client/finance';
import type { FinanceAdministration } from '@whombat/core';
import { formatLocaleNumber } from '@whombat/core/i18n';
import { Building2, ChevronDown, ChevronRight, Info } from 'lucide-react';
import { createContext, type MouseEvent, type ReactNode, useContext } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import styles from './Finance.module.css';
import forms from './FinanceForms.module.css';
import narrow from './FinanceNarrow.module.css';
import place from './FinancePlace.module.css';
import trail from './FinanceTrail.module.css';
import { type FinanceFormat, useFinanceFormat } from './format';
import { lookReasonText, lookWordFormat, parseDraftLookReason } from './lookWords';
import { type ChipTone, refusalKey, type SourceMark } from './model';
import type { FinanceSearch } from './search';

/** Finance's classes: the screens', the forms' and the place's (files each under the size a file may have). */
export const fin: Readonly<Record<string, string>> = { ...styles, ...forms, ...trail, ...narrow, ...place };

export function Dot({ tone }: { tone: 'ok' | 'warn' | 'off' }) {
  return (
    <i
      className={cx(
        styles.st,
        tone === 'ok' && styles.stOk,
        tone === 'warn' && styles.stWarn,
        tone === 'off' && styles.stOff,
      )}
      aria-hidden="true"
    />
  );
}

/** A status chip: a dot and plain words (amber is for the person, green is done, an outline is set aside). */
export function StatusChip({ tone, children }: { tone: ChipTone; children: ReactNode }) {
  return (
    <span className={cx(styles.chipSt, styles[tone])} data-tone={tone}>
      {tone === 'plain' ? null : <Dot tone={tone} />}
      {children}
    </span>
  );
}

/**
 * Where a field's value came from: UBL, PDF, You, AI, the assistant's name, Import, Bank or Mail, with its full words as a
 * title.
 */
export function SourceMarker({ mark, assistant }: { mark: SourceMark; assistant: string }) {
  const { t } = useWebI18n();
  const text =
    mark === 'ubl'
      ? t('fin.src.ubl')
      : mark === 'pdf'
        ? t('fin.src.pdf')
        : mark === 'you'
          ? t('fin.src.you')
          : mark === 'import'
            ? t('fin.src.import')
            : mark === 'ai'
              ? t('fin.src.ai')
              : mark === 'payment'
                ? t('fin.src.payment')
                : mark === 'mail'
                  ? t('fin.src.mail')
                  : assistant;
  const title =
    mark === 'ubl'
      ? t('fin.srcTitle.ubl')
      : mark === 'pdf'
        ? t('fin.srcTitle.pdf')
        : mark === 'you'
          ? t('fin.srcTitle.you')
          : mark === 'import'
            ? t('fin.srcTitle.import')
            : mark === 'ai'
              ? t('fin.srcTitle.ai')
              : mark === 'payment'
                ? t('fin.srcTitle.payment')
                : mark === 'mail'
                  ? t('fin.srcTitle.mail')
                  : t('fin.srcTitle.assistant', { assistant });
  return (
    <span
      className={cx(
        styles.src,
        mark === 'you' && styles.srcYou,
        mark === 'assistant' && styles.srcAssistant,
        mark === 'ai' && forms.srcAi,
      )}
      title={title}
      data-source={mark}
    >
      <span aria-hidden="true">{text}</span>
      <span className={styles.hiddenInput}>{title}</span>
    </span>
  );
}

/** The chevron at a row's end. */
export function Chevron() {
  return (
    <span className={styles.chev} aria-hidden="true">
      <Icon icon={ChevronRight} size={16} />
    </span>
  );
}

/**
 * A choice among the businesses, dressed as the mock's picker: every business (or none, `allLabel` left out), each one
 * by name, and optionally the documents that wait for one.
 */
export function BusinessSelect({
  admins,
  value,
  onChange,
  allLabel,
  staging = false,
  stagingLabel,
  label,
  big = false,
}: {
  admins: readonly FinanceAdministration[];
  value: string | undefined;
  onChange: (next: string | undefined) => void;
  allLabel?: string;
  staging?: boolean;
  /** The words for what waits for a business (“Not chosen yet” without). */
  stagingLabel?: string;
  label: string;
  big?: boolean;
}) {
  const { t } = useWebI18n();
  return (
    <span className={cx(styles.selectWrap, big && styles.selectBig)}>
      {/* The header's picker wears the building; the ones in a tab's own row don't, as in the mocks. */}
      {big ? <Icon icon={Building2} size={16} /> : null}
      <select
        aria-label={label}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || undefined)}
        data-business-select=""
      >
        {allLabel ? <option value="">{allLabel}</option> : null}
        {staging ? <option value="staging">{stagingLabel ?? t('fin.notChosen')}</option> : null}
        {admins.map((a) => (
          <option key={a.id} value={a.id}>
            {a.legalName}
          </option>
        ))}
      </select>
      <Icon icon={ChevronDown} size={16} />
    </span>
  );
}

/** A plain choice dressed as the picker (a month, a period, an account). */
export function PlainSelect({
  id,
  label,
  value,
  onChange,
  options,
}: {
  /** For a `<label htmlFor>` beside it. */
  id?: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  options: readonly { value: string; label: string }[];
}) {
  return (
    <span className={styles.selectWrap}>
      <select id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon icon={ChevronDown} size={16} />
    </span>
  );
}

/** A link to one of Finance's tabs (or Import, a page without one), keeping what the address says beside it. */
export function TabLink({
  tab,
  search,
  className,
  children,
  ...rest
}: {
  tab: FinanceView;
  search?: FinanceSearch;
  className?: string;
  children: ReactNode;
  'aria-current'?: 'page' | undefined;
  role?: string;
  onClick?: () => void;
  [data: `data-${string}`]: string | undefined;
}) {
  const to = tab === 'overview' ? '/finance' : '/finance/$tab';
  return (
    <Link
      to={to as never}
      params={(tab === 'overview' ? {} : { tab }) as never}
      search={(search ?? {}) as never}
      // The router marks a link current by its path, which would also match the pages below it: a document opened from
      // To do sits under Documents. Only the exact path counts, so the place's own choice of tab is the one shown.
      activeOptions={{ exact: true, includeSearch: false }}
      className={className}
      {...rest}
    >
      {children}
    </Link>
  );
}

/**
 * Where a document's link shows the document in place instead of going to its page: a Finance question in Chat keeps
 * the owner in the conversation. A click with a modifier key still opens the page, as any link does.
 */
export const DossierOpenContext = createContext<((dossierId: string) => void) | null>(null);

/** A link to a document's page; from To do it says so (`?from=todo`), so its page steps through To do. */
export function DossierLink({
  id,
  search,
  className,
  children,
  ...rest
}: {
  id: string;
  search?: FinanceSearch;
  className?: string;
  children: ReactNode;
  'aria-label'?: string;
  role?: string;
}) {
  const openHere = useContext(DossierOpenContext);
  return (
    <Link
      to={'/finance/documents/$dossierId' as never}
      params={{ dossierId: id } as never}
      search={(search ?? {}) as never}
      className={className}
      {...(openHere
        ? {
            onClick: (e: MouseEvent) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              openHere(id);
            },
          }
        : {})}
      {...rest}
    >
      {children}
    </Link>
  );
}

/** A quiet card for nothing here, or a read that failed. */
export function EmptyCard({ title, line, children }: { title: string; line?: string; children?: ReactNode }) {
  return (
    <section className={styles.card}>
      <div className={forms.empty} role="status">
        <b>{title}</b>
        {line ? <p>{line}</p> : null}
        {children}
      </div>
    </section>
  );
}

/** A grey note with an info mark (the disk note, a hint). */
export function Notice({ children, warn = false }: { children: ReactNode; warn?: boolean }) {
  return (
    <p className={cx(styles.notice, warn && styles.noticeWarn)}>
      <Icon icon={Info} size={18} />
      <span>{children}</span>
    </p>
  );
}

/**
 * Where an account is chosen, a chart longer than Whombat reads (`useFinanceChart` stops after its most pages) says so,
 * so a missing account isn't taken for one that isn't there. Nothing otherwise.
 */
export function ChartCut({ chart }: { chart: FinanceChart | undefined }) {
  const { t, locale } = useWebI18n();
  if (!chart?.truncated) return null;
  return (
    <Notice warn>
      <span data-chart-cut="">
        {t('fin.chartCut', { n: formatLocaleNumber(chart.accounts.length, locale) })}
      </span>
    </Notice>
  );
}

/** The words for why a change was refused, each Finance code its own. */
export function useRefusalWords() {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  return (error: unknown) => {
    const refusal = financeRefusal(error);
    if (refusal?.code === 'needs_look' || refusal?.code === 'same_purchase') {
      const parsed = parseDraftLookReason(refusal.reason);
      if (parsed)
        return lookReasonText(parsed, (key, values) => t(key as never, values), lookWordFormat(fmt));
    }
    return t(refusalKey(refusal));
  };
}

/**
 * A refused change's words, in the warning colour; nothing while there is no error. A bank line another receipt holds
 * names that receipt, with a link to open it.
 */
export function Refusal({ error, problems }: { error: unknown; problems?: boolean }) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const words = useRefusalWords();
  if (!error) return null;
  const refusal = financeRefusal(error);
  const holder = refusal?.holder;
  return (
    <div role="alert" data-refusal={refusal?.code ?? 'failed'}>
      <p className={forms.formError}>{words(error)}</p>
      {holder ? (
        <p className={forms.hint}>
          <DossierLink
            id={holder.dossierId}
            className={styles.linkish}
            data-refusal-holder={holder.dossierId}
          >
            {holder.date
              ? t('fin.rc.openHolderOn', {
                  shop: holder.shop ?? t('fin.docs.unnamed'),
                  date: fmt.dayShort(holder.date),
                })
              : t('fin.rc.openHolder', { shop: holder.shop ?? t('fin.docs.unnamed') })}
          </DossierLink>
        </p>
      ) : null}
      {problems && refusal?.problems?.length ? (
        <ul className={styles.problems}>
          {refusal.problems.map((p) => (
            <li key={p}>{t(`fin.problem.${p}` as never)}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Today as a calendar date, in this device's own day. */
export function today(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** How far Finance got looking through a mailbox's older mail: “reading older mail, now at 14 Mar 2026”. */
export function readingWords(
  reading: { reachedAt: string | null },
  fmt: Pick<FinanceFormat, 't' | 'day'>,
): string {
  const at = reading.reachedAt ? new Date(reading.reachedAt) : null;
  return at && Number.isFinite(at.getTime())
    ? fmt.t('fin.mail.readingAt', { date: fmt.day(today(at)) })
    : fmt.t('fin.mail.reading');
}

/** The businesses a mailbox or a list is for: “both businesses”, “every business”, or their short names. */
export function businessesWords(
  ids: readonly string[],
  admins: readonly Pick<FinanceAdministration, 'id' | 'name'>[],
  fmt: Pick<FinanceFormat, 't'>,
) {
  const { t } = fmt;
  if (admins.length > 1 && admins.every((a) => ids.includes(a.id)))
    return admins.length === 2 ? t('fin.bothBusinesses') : t('fin.everyBusiness');
  return admins
    .filter((a) => ids.includes(a.id))
    .map((a) => a.name)
    .join(', ');
}

/** A Finance dialog: its heading shown (and its name for assistive technology), closed by Esc or outside. */
export function FinanceModal({
  title,
  onClose,
  width,
  children,
}: {
  title: string;
  onClose: () => void;
  width?: 'md' | 'lg';
  children: ReactNode;
}) {
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} width={width}>
      <ModalTitle className={forms.modalTitle}>{title}</ModalTitle>
      {children}
    </Modal>
  );
}

/** A choice of one, drawn as cards (the business, the earlier document, who files): real radio buttons underneath. */
export function ChoiceList({
  label,
  flush,
  children,
}: {
  label: string;
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <fieldset className={cx(styles.choose, flush && styles.chooseFlush)}>
      <legend className={forms.srOnly}>{label}</legend>
      {children}
    </fieldset>
  );
}

export function ChoiceOption({
  name,
  checked,
  likely = false,
  onChoose,
  children,
}: {
  name: string;
  checked: boolean;
  /** Whombat's reasons point to it: it keeps an outline. */
  likely?: boolean;
  onChoose: () => void;
  children: ReactNode;
}) {
  return (
    <label
      className={cx(styles.opt, checked && styles.optOn, likely && place.suggested)}
      data-likely={likely || undefined}
    >
      <input type="radio" className={forms.srOnly} name={name} checked={checked} onChange={onChoose} />
      <span className={styles.rad} aria-hidden="true" />
      <span>{children}</span>
    </label>
  );
}
