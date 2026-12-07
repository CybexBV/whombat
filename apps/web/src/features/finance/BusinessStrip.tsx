/**
 * To do's business setup strip (Whombat finance.md): confirms legal form and VAT filing once per business with work in
 * To do. Account roles are applied automatically from the legal form's standard chart template (no role dropdowns for
 * the owner); if an existing business still arrives with missing roles, a single button applies the template's standard
 * accounts and roles at once. Changing roles stays in Settings → Finance → For your accountant → Accounts.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useFinanceChart } from '@whombat/client/finance/react';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import type {
  AccountRole,
  FinanceAdministration,
  FinanceAdministrationInput,
  FinanceTodoStrip,
  FormKind,
  VatFiling,
  VatPeriod,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { hidesVatDueDate, isNoVatReturns, planDefaultRoles } from '@whombat/core/finance';
import { FINANCE_VAT_SCHEME_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useState } from 'react';
import { cx } from '../../components/cx';
import s from './BusinessStrip.module.css';
import type { FinanceFormat } from './format';
import { fin, Refusal, today } from './parts';

const f = api.finance;

const FORM_KINDS: readonly FormKind[] = ['bv', 'eenmanszaak', 'other'];
const VAT_FILINGS: readonly VatFiling[] = ['returns', 'mixed', 'unity', 'kor', 'exempt'];
const VAT_PERIODS: readonly VatPeriod[] = ['month', 'quarter', 'year'];

/** Roles gated by the release-B migration marker on the box (BV roles and eenmanszaak private roles). */
const GATED_ROLES: ReadonlySet<AccountRole> = new Set([
  'transit',
  'vat_settlement',
  'vpb_payable',
  'private_withdrawals',
  'private_deposits',
]);

export function BusinessStrip({
  burrow,
  strip,
  admin,
  fmt,
  onNotice,
}: {
  burrow: string;
  strip: FinanceTodoStrip;
  admin: FinanceAdministration | undefined;
  fmt: FinanceFormat;
  onNotice: (lines: string[]) => void;
}) {
  if (strip.needsForm) {
    return <FormStep burrow={burrow} strip={strip} admin={admin} fmt={fmt} onNotice={onNotice} />;
  }
  if (strip.missingRoles.length > 0) {
    return <RolesStep burrow={burrow} strip={strip} admin={admin} fmt={fmt} onNotice={onNotice} />;
  }
  return null;
}

function FormStep({
  burrow,
  strip,
  admin,
  fmt,
  onNotice,
}: {
  burrow: string;
  strip: FinanceTodoStrip;
  admin: FinanceAdministration | undefined;
  fmt: FinanceFormat;
  onNotice: (lines: string[]) => void;
}) {
  const { t } = fmt;
  const { client } = useWhombat();
  const vatSchemeOn = protocolAtLeast(useSessionProtocol(), FINANCE_VAT_SCHEME_MINOR);
  const qc = useQueryClient();
  const [formKind, setFormKind] = useState<FormKind | null>(null);
  const [vatFiling, setVatFiling] = useState<VatFiling | null>(null);
  const [vatPeriod, setVatPeriod] = useState<VatPeriod | null>(null);
  // KOR or exempt counts from a day: the books' first day unless the owner names a later one, never silently today.
  const [schemeFrom, setSchemeFrom] = useState<'start' | 'day'>('start');
  const [schemeDay, setSchemeDay] = useState(today());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const needsPeriod = vatFiling !== null && !isNoVatReturns(vatFiling);
  // The start day only matters once a purchase is posted: before that, the answer covers every day.
  const asksStart = vatSchemeOn && isNoVatReturns(vatFiling) && strip.purchasePosted === true;
  const canConfirm =
    !pending &&
    !!admin &&
    formKind !== null &&
    vatFiling !== null &&
    (!needsPeriod || vatPeriod !== null) &&
    (!asksStart || schemeFrom === 'start' || schemeDay !== '');

  const confirm = async () => {
    if (!canConfirm || !admin || !formKind || !vatFiling) return;
    setPending(true);
    setError(null);
    try {
      const periodChanged = needsPeriod && vatPeriod !== null && vatPeriod !== admin.vatPeriod;
      const changes: Partial<FinanceAdministrationInput> = {
        formKind,
        vatFiling,
        ...(periodChanged ? { vatPeriod } : {}),
      };
      const effectiveFrom = asksStart
        ? schemeFrom === 'start'
          ? admin.startDate
          : schemeDay
        : periodChanged
          ? today()
          : null;
      const res = await client.request(f.administrationsUpdate, {
        params: { burrow, administrationId: strip.administrationId },
        body: {
          expectedVersion: admin.version,
          changes,
          ...(effectiveFrom ? { effectiveFrom } : {}),
        },
      });
      if (res.status !== 'ok') throw new Error('That needs an approval first.');
      const freed = res.data.freedAnswerDrafts ?? 0;
      if (freed > 0) onNotice([fmt.tp('fin.acc.freedDrafts', freed)]);
      invalidateFinance(qc);
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <section
      id={`fin-strip-${strip.administrationId}`}
      className={s.strip}
      data-finance-strip={strip.administrationId}
      data-strip-step="form"
    >
      <div className={s.group}>
        <span className={s.label}>{t('fin.strip.isA', { business: strip.name })}</span>
        {/* biome-ignore lint/a11y/useSemanticElements: choice buttons, not form fields */}
        <div className={s.choices} role="group" aria-label={t('fin.strip.isA', { business: strip.name })}>
          {FORM_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              className={s.choice}
              aria-pressed={formKind === kind}
              data-strip-form={kind}
              onClick={() => setFormKind(kind)}
            >
              {t(`fin.biz.formKind.${kind}`)}
            </button>
          ))}
        </div>
        <p className={s.hint}>{t('fin.biz.formChangeNote')}</p>
        {formKind === 'eenmanszaak' && typeof strip.balance0700 === 'number' && strip.balance0700 !== 0 ? (
          <p className={s.note} data-strip-balance0700="">
            {t('fin.strip.balance0700', {
              balance: fmt.money(Math.abs(strip.balance0700), admin?.baseCurrency ?? 'EUR'),
            })}
          </p>
        ) : null}
      </div>

      <div className={s.group}>
        <span className={s.label}>{t('fin.strip.filesVat')}</span>
        {/* biome-ignore lint/a11y/useSemanticElements: choice buttons, not form fields */}
        <div className={s.choices} role="group" aria-label={t('fin.strip.filesVat')}>
          {VAT_FILINGS.map((filing) => (
            <button
              key={filing}
              type="button"
              className={s.choice}
              aria-pressed={vatFiling === filing}
              data-strip-vat={filing}
              onClick={() => {
                setVatFiling(filing);
                if (isNoVatReturns(filing)) setVatPeriod(null);
              }}
            >
              {t(`fin.biz.vatFiling.${filing}`)}
            </button>
          ))}
        </div>
        <p className={s.hint}>{t('fin.biz.vatFilingHint')}</p>
        {vatFiling && hidesVatDueDate(vatFiling) ? (
          <p className={s.note} data-strip-no-due="">
            {t('fin.biz.vatNoDueDates')}
          </p>
        ) : null}
        {vatFiling === 'kor' || vatFiling === 'exempt' ? (
          <p className={vatSchemeOn ? s.note : s.warn} data-strip-kor-warn="">
            {t(vatSchemeOn ? 'fin.biz.vatKorSchemeNote' : 'fin.biz.vatKorWarning')}
          </p>
        ) : null}
        {vatFiling === 'mixed' ? (
          <p className={s.note} data-strip-mixed="">
            {t('fin.biz.vatMixedNote')}
          </p>
        ) : null}
      </div>

      {asksStart ? (
        <div className={s.group} data-strip-vat-from="">
          <span className={s.label}>{t('fin.biz.vatFrom')}</span>
          {/* biome-ignore lint/a11y/useSemanticElements: choice buttons, not form fields */}
          <div className={s.choices} role="group" aria-label={t('fin.biz.vatFrom')}>
            <button
              type="button"
              className={s.choice}
              aria-pressed={schemeFrom === 'start'}
              data-strip-vat-from-start=""
              onClick={() => setSchemeFrom('start')}
            >
              {t('fin.biz.vatSinceStart')}
            </button>
            <button
              type="button"
              className={s.choice}
              aria-pressed={schemeFrom === 'day'}
              data-strip-vat-from-day=""
              onClick={() => setSchemeFrom('day')}
            >
              {t('fin.biz.vatChangedOn')}
            </button>
          </div>
          {schemeFrom === 'day' ? (
            <input
              className={cx(fin.inp, fin.dateNarrow)}
              type="date"
              aria-label={t('fin.biz.vatChangedOn')}
              value={schemeDay}
              min={admin?.startDate}
              max={today()}
              required
              onChange={(e) => setSchemeDay(e.target.value)}
            />
          ) : null}
        </div>
      ) : null}

      {needsPeriod ? (
        <div className={s.group}>
          <span className={s.label}>{t('fin.strip.howOften')}</span>
          {/* biome-ignore lint/a11y/useSemanticElements: choice buttons, not form fields */}
          <div className={s.choices} role="group" aria-label={t('fin.strip.howOften')}>
            {VAT_PERIODS.map((period) => (
              <button
                key={period}
                type="button"
                className={s.choice}
                aria-pressed={vatPeriod === period}
                data-strip-period={period}
                onClick={() => setVatPeriod(period)}
              >
                {t(`fin.strip.every.${period}`)}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <p className={s.hint} data-strip-roles-auto="">
        {t(admin?.officialFiler === 'whombat' ? 'fin.strip.rolesAutoNoteOwn' : 'fin.strip.rolesAutoNote')}
      </p>
      <Refusal error={error} />
      <div className={s.foot}>
        <button
          type="button"
          className={cx(fin.btn, fin.small, fin.primary)}
          disabled={!canConfirm}
          data-strip-confirm=""
          onClick={() => void confirm()}
        >
          {pending ? t('fin.saving') : t('fin.strip.confirm')}
        </button>
      </div>
    </section>
  );
}

/**
 * Fallback for a pre-existing business that still arrives with missing chart roles: applies the legal form's standard
 * template accounts and roles in one click, without asking the owner to pick individual account roles.
 */
function RolesStep({
  burrow,
  strip,
  admin,
  fmt,
  onNotice,
}: {
  burrow: string;
  strip: FinanceTodoStrip;
  admin: FinanceAdministration | undefined;
  fmt: FinanceFormat;
  onNotice: (lines: string[]) => void;
}) {
  const { t } = fmt;
  const { client } = useWhombat();
  const qc = useQueryClient();
  const editableRoles = strip.rolesReady
    ? strip.missingRoles
    : strip.missingRoles.filter((r) => !GATED_ROLES.has(r));
  const waitingRoles = strip.rolesReady ? [] : strip.missingRoles.filter((r) => GATED_ROLES.has(r));
  const chart = useFinanceChart(burrow, editableRoles.length > 0 ? strip.administrationId : null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const isEenmanszaak = admin?.formKind === 'eenmanszaak';
  const showPrivateNote =
    isEenmanszaak && strip.missingRoles.some((r) => r === 'private_withdrawals' || r === 'private_deposits');
  const balance0700Note =
    isEenmanszaak && typeof strip.balance0700 === 'number' && strip.balance0700 !== 0 ? (
      <p className={s.note} data-strip-balance0700="">
        {t('fin.strip.balance0700', {
          balance: fmt.money(Math.abs(strip.balance0700), admin?.baseCurrency ?? 'EUR'),
        })}
      </p>
    ) : null;

  if (editableRoles.length === 0 && waitingRoles.length > 0) {
    return (
      <section
        id={`fin-strip-${strip.administrationId}`}
        className={s.strip}
        data-finance-strip={strip.administrationId}
        data-strip-step="roles"
        data-strip-gated=""
      >
        <div className={s.head}>
          <h2>{t('fin.strip.rolesTitle', { business: strip.name })}</h2>
        </div>
        <p className={s.hint}>{t('fin.strip.rolesNextUpdate')}</p>
        {showPrivateNote ? (
          <p className={s.hint} data-strip-private-note="">
            {t('fin.strip.privateNote')}
          </p>
        ) : null}
        {balance0700Note}
      </section>
    );
  }

  const applyDefaults = async () => {
    if (!chart.data || pending) return;
    const planned = planDefaultRoles({
      formKind: admin?.formKind ?? null,
      roles: editableRoles,
      accounts: chart.data.accounts,
      bankMappedCodes: new Set(strip.bankMappedCodes),
      vatBlockedCodes: new Set(strip.vatBlockedCodes),
    });
    if (planned.length === 0) return;
    setPending(true);
    setError(null);
    try {
      const res = await client.request(f.accountsUpsert, {
        params: { burrow, administrationId: strip.administrationId },
        body: {
          expectedVersion: chart.data.administrationVersion,
          accounts: planned.map((p) => {
            const existing = chart.data?.accounts.find((a) => a.code === p.code);
            return {
              code: p.code,
              name: p.name,
              type: p.type,
              rgsCode: existing?.rgsCode ?? null,
              defaultVatCode: p.defaultVatCode,
              role: p.role,
              activeFrom: existing?.activeFrom ?? null,
              activeUntil: existing?.activeUntil ?? null,
            };
          }),
        },
      });
      if (res.status !== 'ok') throw new Error('That needs an approval first.');
      const notices: string[] = [];
      for (const lb of res.data.leftBehindBalances ?? []) {
        notices.push(
          t('fin.acc.leftBehind', {
            code: lb.accountCode,
            name: lb.accountName,
            balance: fmt.money(Math.abs(lb.balance), admin?.baseCurrency ?? 'EUR'),
          }),
        );
      }
      if ((res.data.freedAnswerDrafts ?? 0) > 0) {
        notices.push(fmt.tp('fin.acc.freedDrafts', res.data.freedAnswerDrafts ?? 0));
      }
      if (notices.length > 0) onNotice(notices);
      invalidateFinance(qc);
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <section
      id={`fin-strip-${strip.administrationId}`}
      className={s.strip}
      data-finance-strip={strip.administrationId}
      data-strip-step="roles"
    >
      <div className={s.head}>
        <h2>{t('fin.strip.rolesTitle', { business: strip.name })}</h2>
      </div>
      <p className={s.hint} data-strip-roles-auto="">
        {t(admin?.officialFiler === 'whombat' ? 'fin.strip.rolesAutoLineOwn' : 'fin.strip.rolesAutoLine', {
          business: strip.name,
        })}
      </p>
      {showPrivateNote ? (
        <p className={s.hint} data-strip-private-note="">
          {t('fin.strip.privateNote')}
        </p>
      ) : null}
      {balance0700Note}
      {waitingRoles.length > 0 ? (
        <p className={s.hint} data-strip-gated="">
          {t('fin.strip.rolesNextUpdate')}
        </p>
      ) : null}
      <Refusal error={error} />
      <div className={s.foot}>
        <button
          type="button"
          className={cx(fin.btn, fin.small, fin.primary)}
          disabled={!chart.data || pending}
          data-strip-roles-save=""
          onClick={() => void applyDefaults()}
        >
          {pending ? t('fin.saving') : t('fin.strip.rolesAutoAction')}
        </button>
      </div>
    </section>
  );
}
