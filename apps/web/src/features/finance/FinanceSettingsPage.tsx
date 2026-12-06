/**
 * Settings → Finance (Whombat finance.md; docs/design-handoff/finance, “Settings → Finance”): the owner's switch, a
 * note when the box's disk isn't encrypted, then the businesses, their accounts, bank accounts, the bank link, the
 * mailboxes Finance reads and the months. A business's own form opens here too (`?tab=finance&admin=<id|new>`), so the page is one place.
 * Only the owner sees it; the settings list shows it only to them.
 */
import { Link, useSearch } from '@tanstack/react-router';
import { financeRefusal } from '@whombat/client/finance';
import {
  useFinanceAdministrations,
  useFinanceBankAccounts,
  useFinanceChange,
  useFinanceChart,
  useFinanceMailSources,
  useFinancePeriods,
} from '@whombat/client/finance/react';
import { useFinanceStatus } from '@whombat/client/finance/status';
import { useBootstrap, useConnectors, useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceBankAccount,
  FinanceMailSource,
  FinancePeriod,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { fiscalYearOf, isNoVatScheme, vatSchemeOn, vatSchemeRefDay } from '@whombat/core/finance';
import { FINANCE_AI_READING_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { Book, Building2, Check, Landmark, Mail, Plus } from 'lucide-react';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Toggle } from '../../components/Toggle';
import { useNow } from '../messaging/useRoom';
import { SplitNudgeBanner } from '../unified/PurposePicker';
import { AiReadingSection } from './AiReadingSection';
import { BankLinkSettings } from './BankLink';
import { BankRulesSection } from './BankRulesSection';
import { BusinessForm } from './BusinessForm';
import { type FinanceFormat, ibanGroups, useFinanceFormat } from './format';
import { lastClosed, nextToClose } from './model';
import {
  businessesWords,
  Chevron,
  Dot,
  fin,
  Notice,
  PlainSelect,
  Refusal,
  readingWords,
  today,
} from './parts';
import {
  AccountsModal,
  BankAccountModal,
  MailSourceModal,
  mailFolderName,
  ReopenModal,
} from './SettingsModals';

const f = api.finance;

/** Settings → Finance, or one business's form when the address names it. */
export function FinanceSettingsPage({ burrow }: { burrow: string }) {
  const admin = useSearch({ strict: false, select: (s) => (s as { admin?: unknown }).admin });
  if (typeof admin === 'string' && admin) return <BusinessForm burrow={burrow} adminId={admin} />;
  return <FinanceSettings burrow={burrow} />;
}

function FinanceSettings({ burrow }: { burrow: string }) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const status = useFinanceStatus(burrow);
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const protocol = useSessionProtocol();
  const aiReadingOn = protocolAtLeast(protocol, FINANCE_AI_READING_MINOR);
  const toggle = useFinanceChange(burrow, f.setEnabled);
  const enabled = status.data?.enabled ?? false;
  const admins = useFinanceAdministrations(status.data?.enabled ? { params: { burrow } } : null);
  if (!status.available) return null;
  const list = admins.data?.administrations ?? [];
  return (
    <div className={fin.settings} data-finance-settings="">
      {!enabled && bootstrap?.burrow && (
        <SplitNudgeBanner
          currentPurpose={bootstrap.burrow.purpose}
          currentName={bootstrap.burrow.name}
          target={{ feature: 'finance' }}
        />
      )}
      <section className={fin.card}>
        <div className={cx(fin.row, fin.first)}>
          <div className={fin.tx}>
            <b>{t('fin.set.switch')}</b>
            <small>{t('fin.set.switchLine')}</small>
          </div>
          <Toggle
            checked={enabled}
            disabled={!status.data || toggle.isPending}
            aria-label={t('fin.set.switch')}
            onCheckedChange={(on) => toggle.mutate({ body: { enabled: on } })}
          />
        </div>
      </section>
      <Refusal error={toggle.error} />
      {status.data?.diskEncrypted === false ? (
        <div className={fin.settingsNote}>
          <Notice>{t('fin.set.disk')}</Notice>
        </div>
      ) : null}
      {enabled ? (
        <>
          <Businesses admins={list} fmt={fmt} />
          {list.length > 0 ? (
            <>
              <Accounts burrow={burrow} admins={list} fmt={fmt} />
              <BankAccounts burrow={burrow} admins={list} fmt={fmt} />
              <BankLinkSettings burrow={burrow} fmt={fmt} />
              <BankRulesSection burrow={burrow} admins={list} fmt={fmt} />
              <Mailboxes burrow={burrow} admins={list} fmt={fmt} />
              {aiReadingOn ? <AiReadingSection burrow={burrow} admins={list} fmt={fmt} /> : null}
              <Months burrow={burrow} admins={list} fmt={fmt} />
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** A link to this page with a business's form open (`new` for a new one). */
function BusinessLink({
  admin,
  className,
  children,
}: {
  admin: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Link to="/settings" search={{ tab: 'finance', admin } as never} className={className}>
      {children}
    </Link>
  );
}

function Businesses({ admins, fmt }: { admins: FinanceAdministration[]; fmt: FinanceFormat }) {
  const { t } = fmt;
  return (
    <div className={fin.sgroup}>
      <h2>{t('fin.set.businesses')}</h2>
      <section className={fin.card}>
        {admins.length === 0 ? (
          <div className={cx(fin.row, fin.first)}>
            <div className={fin.tx}>
              <small>{t('fin.set.noBusinesses')}</small>
            </div>
          </div>
        ) : null}
        {admins.map((a, i) => {
          const day = today();
          const stopped = Boolean(a.endedOn && day > a.endedOn);
          return (
            <BusinessLink
              key={a.id}
              admin={a.id}
              className={cx(fin.row, fin.rowLink, fin.click, i === 0 && fin.first)}
            >
              <span className={fin.ic}>
                <Icon icon={Building2} size={17} />
              </span>
              <span className={fin.rowMain}>
                <span className={fin.tx}>
                  <b>{a.legalName}</b>
                  <small>
                    {[
                      a.legalForm,
                      a.registrationId ? t('fin.kvk', { number: a.registrationId }) : null,
                      stopped ||
                      isNoVatScheme(vatSchemeOn(a.vatSchemes, vatSchemeRefDay(day, a.startDate), a.vatFiling))
                        ? null
                        : t(`fin.vatEvery.${a.vatPeriod}`),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
                {a.endedOn ? (
                  <span className={cx(fin.chipSt, fin.off)} data-business-stopped={a.endedOn}>
                    <Dot tone="off" />
                    {t(stopped ? 'fin.ov.stopped' : 'fin.ov.stopsOn', { date: fmt.day(a.endedOn) })}
                  </span>
                ) : null}
              </span>
              <Chevron />
            </BusinessLink>
          );
        })}
        <div className={cx(fin.row, admins.length === 0 && fin.first)}>
          <BusinessLink admin="new" className={cx(fin.btn, fin.small)}>
            <Icon icon={Plus} size={16} />
            {t('fin.set.addBusiness')}
          </BusinessLink>
        </div>
      </section>
    </div>
  );
}

function Accounts({
  burrow,
  admins,
  fmt,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const [open, setOpen] = useState<FinanceAdministration | null>(null);
  return (
    <div className={fin.sgroup}>
      <h2>{t('fin.set.accounts')}</h2>
      <p>{t('fin.set.accountsLine')}</p>
      <section className={fin.card}>
        {admins.map((a, i) => (
          <AccountsRow
            key={a.id}
            burrow={burrow}
            admin={a}
            first={i === 0}
            fmt={fmt}
            onEdit={() => setOpen(a)}
          />
        ))}
      </section>
      {open ? <AccountsModal burrow={burrow} admin={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function AccountsRow({
  burrow,
  admin,
  first,
  fmt,
  onEdit,
}: {
  burrow: string;
  admin: FinanceAdministration;
  first: boolean;
  fmt: FinanceFormat;
  onEdit: () => void;
}) {
  const { t, tp } = fmt;
  const accounts = useFinanceChart(burrow, admin.id);
  const count = accounts.data?.accounts.length;
  return (
    <div className={cx(fin.row, first && fin.first)}>
      <span className={fin.ic}>
        <Icon icon={Book} size={17} />
      </span>
      <div className={fin.tx}>
        <b>{admin.legalName}</b>
        <small>
          {[
            admin.chartTemplate === 'nl_small_business'
              ? t('fin.set.template.nl_small_business')
              : admin.chartTemplate === 'nl_eenmanszaak'
                ? t('fin.set.template.nl_eenmanszaak')
                : null,
            count === undefined ? null : tp('fin.set.accountsCount', count),
            t('fin.set.since', { date: fmt.day(admin.startDate) }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </small>
      </div>
      <button type="button" className={cx(fin.btn, fin.small)} onClick={onEdit}>
        {t('fin.edit')}
      </button>
    </div>
  );
}

function BankAccounts({
  burrow,
  admins,
  fmt,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const banks = useFinanceBankAccounts({ params: { burrow }, query: {} });
  const [open, setOpen] = useState<FinanceBankAccount | 'new' | null>(null);
  const list = banks.data?.bankAccounts ?? [];
  return (
    <div className={fin.sgroup}>
      <h2>{t('fin.set.bankAccounts')}</h2>
      <section className={fin.card}>
        {list.map((b, i) => (
          <BankRow
            key={b.id}
            burrow={burrow}
            bank={b}
            admin={admins.find((a) => a.id === b.administrationId)}
            first={i === 0}
            fmt={fmt}
            onChange={() => setOpen(b)}
          />
        ))}
        <div className={cx(fin.row, list.length === 0 && fin.first)}>
          <button type="button" className={cx(fin.btn, fin.small)} onClick={() => setOpen('new')}>
            <Icon icon={Plus} size={16} />
            {t('fin.set.addBank')}
          </button>
        </div>
      </section>
      {open ? (
        <BankAccountModal
          burrow={burrow}
          admins={admins}
          account={open === 'new' ? null : open}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

function BankRow({
  burrow,
  bank,
  admin,
  first,
  fmt,
  onChange,
}: {
  burrow: string;
  bank: FinanceBankAccount;
  admin: FinanceAdministration | undefined;
  first: boolean;
  fmt: FinanceFormat;
  onChange: () => void;
}) {
  const { t } = fmt;
  // The same list the accounts row reads, so one request serves both.
  const accounts = useFinanceChart(burrow, bank.administrationId);
  const account = accounts.data?.accounts.find((a) => a.code === bank.accountCode);
  return (
    <div className={cx(fin.row, first && fin.first)}>
      <span className={fin.ic}>
        <Icon icon={Landmark} size={17} />
      </span>
      <div className={fin.tx}>
        <b>{ibanGroups(bank.iban)}</b>
        <small>
          {t('fin.set.bankLine', {
            business: admin?.name ?? '',
            name: bank.name,
            account: account ? `${account.code} ${account.name}` : bank.accountCode,
          })}
        </small>
      </div>
      <button type="button" className={cx(fin.btn, fin.small)} onClick={onChange}>
        {t('fin.change')}
      </button>
    </div>
  );
}

function Mailboxes({
  burrow,
  admins,
  fmt,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const sources = useFinanceMailSources({ params: { burrow } });
  const connectors = useConnectors({}, { retry: false, staleTime: 60_000 });
  const now = useNow(60_000);
  const [open, setOpen] = useState<FinanceMailSource | 'new' | null>(null);
  const list = sources.data?.sources ?? [];
  const email = (id: string) => connectors.data?.connections.find((c) => c.id === id)?.email;
  const folderOf = (s: FinanceMailSource) =>
    mailFolderName(t, s.provider, { id: s.folderId, name: s.folderName });
  return (
    <div className={fin.sgroup}>
      <h2>{t('fin.set.mail')}</h2>
      <p>{t('fin.set.mailLine')}</p>
      <section className={fin.card}>
        {list.map((s, i) => (
          <button
            key={s.id}
            type="button"
            className={cx(fin.row, fin.rowButton, fin.click, i === 0 && fin.first)}
            onClick={() => setOpen(s)}
          >
            <span className={fin.ic}>
              <Icon icon={Mail} size={17} />
            </span>
            <span className={fin.tx}>
              <b>{email(s.connectionId) ?? folderOf(s)}</b>
              <small>
                {t('fin.set.mailRow', {
                  label: folderOf(s),
                  businesses: businessesWords(s.administrationIds, admins, fmt),
                  date: fmt.day(s.activeFrom),
                })}
              </small>
              {s.counts.gone ? (
                <small className={fin.warnText} data-mail-gone={s.counts.gone}>
                  {fmt.tp('fin.mail.gone', s.counts.gone)}
                </small>
              ) : null}
            </span>
            <span className={fin.fg}>
              <small className={s.problem ? fin.warnText : undefined}>
                {s.problem
                  ? t(`fin.set.mailProblem.${s.problem}`)
                  : !s.enabled
                    ? t('fin.set.mailOff')
                    : s.reading
                      ? readingWords(s.reading, fmt)
                      : s.lastSuccessAt
                        ? t('fin.ov.checked', { ago: fmt.ago(s.lastSuccessAt, now) })
                        : t('fin.ov.notChecked')}
              </small>
            </span>
            <Chevron />
          </button>
        ))}
        <div className={cx(fin.row, list.length === 0 && fin.first)}>
          <button type="button" className={cx(fin.btn, fin.small)} onClick={() => setOpen('new')}>
            <Icon icon={Plus} size={16} />
            {t('fin.set.addMail')}
          </button>
        </div>
      </section>
      {open ? (
        <MailSourceModal
          burrow={burrow}
          admins={admins}
          source={open === 'new' ? null : open}
          sources={list}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

function Months({
  burrow,
  admins,
  fmt,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  return (
    <div className={fin.sgroup}>
      <h2>{t('fin.set.months')}</h2>
      <p>{t('fin.set.monthsLine')}</p>
      <section className={fin.card}>
        {admins.map((a, i) => (
          <BusinessMonths key={a.id} burrow={burrow} admin={a} first={i === 0} fmt={fmt} />
        ))}
      </section>
    </div>
  );
}

/** The months of the year the books are in now: closed up to, the next to close, and those reopened with why. */
function BusinessMonths({
  burrow,
  admin,
  first,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  first: boolean;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const day = today();
  const years = bookYears(admin, day);
  const [chosenYear, setYear] = useState<number | null>(null);
  const year =
    chosenYear !== null && years.includes(chosenYear) ? chosenYear : (years[0] ?? fiscalYearOf(day));
  const periods = useFinancePeriods({ params: { burrow, administrationId: admin.id }, query: { year } });
  // The last closed month of all years, as the overview says it; the year shown may have none closed yet.
  const status = useFinanceStatus(burrow);
  const closedThrough = status.data?.administrations.find((a) => a.id === admin.id)?.closedThrough;
  const close = useFinanceChange(burrow, f.periodsClose);
  const [reopening, setReopening] = useState(false);
  const all = periods.data?.periods ?? [];
  const shown = all.filter((p) => p.startsOn <= day);
  const closed = closedThrough ?? (closedThrough === null ? null : lastClosed(all)?.period);
  const next = nextToClose(all, day);
  // The month last asked to close: a bank link that hasn't brought in its last days asks before it closes.
  const [closing, setClosing] = useState<string | null>(null);
  const closeMonth = (p: FinancePeriod, evenIfLinkBehind = false) => {
    setClosing(p.period);
    close.mutate({
      params: { administrationId: admin.id, period: p.period },
      ...(evenIfLinkBehind ? { body: { evenIfLinkBehind: true } } : {}),
    });
  };
  const linkBehind =
    closing !== null && financeRefusal(close.error)?.code === 'bank_link_behind_month'
      ? all.find((p) => p.period === closing)
      : undefined;
  return (
    <>
      <div className={cx(fin.ch, fin.chWrap, !first && fin.chLine)}>
        <div>
          <h3>{admin.legalName}</h3>
          <small>
            {closed ? t('fin.set.closedUpTo', { month: fmt.month(closed) }) : t('fin.set.nothingClosed')}
          </small>
        </div>
        <div className={fin.chRight}>
          {years.length > 1 ? (
            <PlainSelect
              label={t('fin.set.monthsYear', { business: admin.legalName })}
              value={String(year)}
              onChange={(next) => setYear(Number(next))}
              options={years.map((y) => ({
                value: String(y),
                label: yearLabel(y, admin.fiscalYearStartMonth),
              }))}
            />
          ) : null}
          {next ? (
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              disabled={close.isPending}
              onClick={() => closeMonth(next)}
            >
              {t('fin.set.close', { month: fmt.monthOnly(next.period) })}
            </button>
          ) : null}
          {all.some((p) => p.status === 'closed') ? (
            <button type="button" className={cx(fin.btn, fin.small)} onClick={() => setReopening(true)}>
              {t('fin.set.reopenMonth')}
            </button>
          ) : null}
        </div>
      </div>
      <div className={fin.months}>
        {shown.map((p) => (
          <MonthChip key={p.period} period={p} fmt={fmt} />
        ))}
      </div>
      {shown
        .filter((p) => p.status === 'reopened')
        .map((p) => (
          <div key={p.period} className={fin.row}>
            <div className={fin.tx}>
              <b>{t('fin.set.openAgain', { month: fmt.month(p.period) })}</b>
              <small>
                {t('fin.set.reopenedOn', {
                  date: p.reopenedAt ? fmt.dayShort(p.reopenedAt.slice(0, 10)) : '',
                  reason: p.reason ?? '',
                })}
              </small>
            </div>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              disabled={close.isPending}
              onClick={() => closeMonth(p)}
            >
              {t('fin.set.closeAgain')}
            </button>
          </div>
        ))}
      {linkBehind ? (
        <div className={fin.pad} data-close-link-behind={linkBehind.period}>
          <Notice warn>{t('fin.set.closeLinkBehind', { month: fmt.month(linkBehind.period) })}</Notice>
          <div className={fin.modalActions}>
            <button type="button" className={cx(fin.btn, fin.small)} onClick={() => close.reset()}>
              {t('fin.set.closeLinkWait')}
            </button>
            <button
              type="button"
              className={cx(fin.btn, fin.small, fin.primary)}
              disabled={close.isPending}
              onClick={() => closeMonth(linkBehind, true)}
            >
              {t('fin.set.closeLinkAnyway')}
            </button>
          </div>
        </div>
      ) : close.error ? (
        <div className={fin.pad}>
          <Refusal error={close.error} />
        </div>
      ) : null}
      {reopening ? (
        <ReopenModal burrow={burrow} admin={admin} periods={all} onClose={() => setReopening(false)} />
      ) : null}
    </>
  );
}

/**
 * The fiscal years the books have, newest first: from the one the books start in to the one today is in (the year a
 * fiscal year starts in names it, as the months list takes it).
 */
export function bookYears(
  admin: Pick<FinanceAdministration, 'startDate' | 'fiscalYearStartMonth' | 'endedOn'>,
  day: string,
): number[] {
  const first = fiscalYearOf(admin.startDate, admin.fiscalYearStartMonth);
  const upTo = admin.endedOn && admin.endedOn < day ? admin.endedOn : day;
  const last = Math.max(first, fiscalYearOf(upTo, admin.fiscalYearStartMonth));
  return Array.from({ length: last - first + 1 }, (_, i) => last - i);
}

/** A fiscal year as the picker shows it: “2027”, or “2026–2027” when it doesn't start in January. */
function yearLabel(year: number, startMonth: number): string {
  return startMonth === 1 ? String(year) : `${year}–${year + 1}`;
}

function MonthChip({ period, fmt }: { period: FinancePeriod; fmt: FinanceFormat }) {
  const { t } = fmt;
  const short = fmt.monthShort(period.period);
  const full = fmt.month(period.period);
  // The chip shows a short month and a mark; a screen reader hears the month and whether it is closed.
  const spoken =
    period.status === 'closed'
      ? t('fin.set.monthClosed', { month: full })
      : period.status === 'reopened'
        ? t('fin.set.monthReopened', { month: full })
        : t('fin.set.monthOpen', { month: full });
  return (
    <span
      className={cx(
        fin.mo,
        period.status === 'closed' && fin.moClosed,
        period.status === 'reopened' && fin.moReopened,
        period.status === 'open' && fin.moOpen,
      )}
    >
      <span className={fin.srOnly}>{spoken}</span>
      <span className={fin.mo2} aria-hidden="true">
        {period.status === 'closed' ? <Icon icon={Check} size={14} /> : null}
        {period.status === 'reopened' ? <Dot tone="warn" /> : null}
        {period.status === 'reopened' ? t('fin.set.reopened', { month: short }) : short}
      </span>
    </span>
  );
}
