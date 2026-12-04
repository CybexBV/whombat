/**
 * To do's business setup strip (Whombat finance.md): confirms legal form and VAT filing once per business with work in
 * To do, then offers the roles its chart still lacks (prefilling exact template matches, picking an existing unroled
 * account, adding the template's account, making a new one under the next free code, or skipping). Each role is saved
 * on its own through the chart command with the updated administration version; a refused one stays on the strip with
 * its reason.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useFinanceChart } from '@whombat/client/finance/react';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import type {
  AccountRole,
  FinanceAccount,
  FinanceAdministration,
  FinanceAdministrationInput,
  FinanceLeftBehindBalance,
  FinanceTodoStrip,
  FormKind,
  VatFiling,
  VatPeriod,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  chartTemplate,
  hidesVatDueDate,
  isNoVatReturns,
  nextFreeCodeAfter,
  roleFitsAccountType,
  templateForForm,
} from '@whombat/core/finance';
import { FINANCE_VAT_SCHEME_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useEffect, useState } from 'react';
import { cx } from '../../components/cx';
import s from './BusinessStrip.module.css';
import type { FinanceFormat } from './format';
import { fin, Refusal, today, useRefusalWords } from './parts';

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

/** Roles that cannot sit on an asset account carrying posted VAT-coded lines. */
const VAT_ASSET_ROLES: ReadonlySet<AccountRole> = new Set(['transit', 'vat_settlement', 'current_account']);

type RoleChoice =
  | { kind: 'pick'; code: string }
  | { kind: 'add_template' }
  | { kind: 'add_new'; code: string }
  | { kind: 'skip' };

interface RoleOption {
  value: string;
  label: string;
  choice: RoleChoice;
}

function templateAccountForRole(role: AccountRole, formKind: FormKind | null | undefined) {
  return (
    chartTemplate(templateForForm(formKind)).find((a) => a.role === role) ??
    chartTemplate('nl_small_business').find((a) => a.role === role) ??
    chartTemplate('nl_eenmanszaak').find((a) => a.role === role) ??
    null
  );
}

function buildRoleOptions(
  role: AccountRole,
  formKind: FormKind | null | undefined,
  accounts: readonly FinanceAccount[],
  strip: FinanceTodoStrip,
  t: FinanceFormat['t'],
  existingCodes: ReadonlySet<string>,
  reservedCodes: Set<string>,
  excludedPickCodes: ReadonlySet<string>,
  keptNewCode?: string,
): { options: RoleOption[]; prefill: string } {
  const tpl = templateAccountForRole(role, formKind);
  const bankMapped = new Set(strip.bankMappedCodes);
  const vatBlocked = new Set(strip.vatBlockedCodes);
  const eligible = accounts.filter(
    (a) =>
      a.role === null &&
      roleFitsAccountType(role, a.type) &&
      !bankMapped.has(a.code) &&
      !excludedPickCodes.has(a.code) &&
      !(VAT_ASSET_ROLES.has(role) && a.type === 'asset' && vatBlocked.has(a.code)),
  );
  const options: RoleOption[] = [];
  let prefill = '';
  const exact = tpl
    ? eligible.find((a) => a.code === tpl.code && a.type === tpl.type && a.name === tpl.name)
    : undefined;
  if (exact) prefill = `pick:${exact.code}`;
  for (const a of eligible) {
    options.push({
      value: `pick:${a.code}`,
      label: t('fin.strip.rolePick', { code: a.code, name: a.name }),
      choice: { kind: 'pick', code: a.code },
    });
  }
  const templateFree = tpl !== null && !existingCodes.has(tpl.code);
  if (tpl && templateFree) {
    options.push({
      value: 'add_template',
      label: t('fin.strip.roleAddTemplate', { code: tpl.code, name: tpl.name }),
      choice: { kind: 'add_template' },
    });
  }
  if (tpl && !templateFree) {
    const nextCode = keptNewCode ?? nextFreeCodeAfter(tpl.code, reservedCodes);
    reservedCodes.add(nextCode);
    options.push({
      value: `add_new:${nextCode}`,
      label: t('fin.strip.roleAddNew', { code: nextCode, name: tpl.name }),
      choice: { kind: 'add_new', code: nextCode },
    });
  }
  options.push({
    value: 'skip',
    label: t('fin.strip.roleSkip'),
    choice: { kind: 'skip' },
  });
  return { options, prefill };
}

/**
 * Computes per-role choices across all editable rows: reserves every free template code, keeps any already-chosen
 * `add_new` code while it is still free, reserves generated `add_new` codes across rows so two rows never propose
 * colliding codes, and removes an account picked in one row from the other rows' choices so one account can never be
 * assigned two roles.
 */
function buildAllRoleOptions(
  editableRoles: readonly AccountRole[],
  formKind: FormKind | null | undefined,
  accounts: readonly FinanceAccount[],
  strip: FinanceTodoStrip,
  t: FinanceFormat['t'],
  selected: Partial<Record<AccountRole, string>>,
): Map<AccountRole, { options: RoleOption[]; prefill: string }> {
  const existingCodes = new Set(accounts.map((a) => a.code));
  const reservedCodes = new Set(existingCodes);
  for (const role of editableRoles) {
    const tpl = templateAccountForRole(role, formKind);
    if (tpl && !existingCodes.has(tpl.code)) reservedCodes.add(tpl.code);
  }
  const keptNewCodeByRole = new Map<AccountRole, string>();
  for (const role of editableRoles) {
    const tpl = templateAccountForRole(role, formKind);
    const val = selected[role];
    if (tpl && existingCodes.has(tpl.code) && val?.startsWith('add_new:')) {
      const code = val.slice('add_new:'.length);
      if (code && !reservedCodes.has(code)) {
        keptNewCodeByRole.set(role, code);
        reservedCodes.add(code);
      }
    }
  }
  const out = new Map<AccountRole, { options: RoleOption[]; prefill: string }>();
  for (const role of editableRoles) {
    const excludedPickCodes = new Set<string>();
    for (const other of editableRoles) {
      if (other === role) continue;
      const val = selected[other];
      if (val?.startsWith('pick:')) excludedPickCodes.add(val.slice('pick:'.length));
    }
    out.set(
      role,
      buildRoleOptions(
        role,
        formKind,
        accounts,
        strip,
        t,
        existingCodes,
        reservedCodes,
        excludedPickCodes,
        keptNewCodeByRole.get(role),
      ),
    );
  }
  return out;
}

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
  const refusalWords = useRefusalWords();
  const editableRoles = strip.rolesReady
    ? strip.missingRoles
    : strip.missingRoles.filter((r) => !GATED_ROLES.has(r));
  const waitingRoles = strip.rolesReady ? [] : strip.missingRoles.filter((r) => GATED_ROLES.has(r));
  const chart = useFinanceChart(burrow, editableRoles.length > 0 ? strip.administrationId : null);
  const accounts = chart.data?.accounts ?? [];
  const [selected, setSelected] = useState<Partial<Record<AccountRole, string>>>({});
  const [roleErrors, setRoleErrors] = useState<Partial<Record<AccountRole, string>>>({});
  const [pending, setPending] = useState(false);

  // Prefill exact template matches once per role when the chart first loads; on refresh, clear selections that are no
  // longer valid to blank (`''`) and never auto-pick a different account for the owner.
  useEffect(() => {
    if (!chart.data) return;
    const loadedAccounts = chart.data.accounts;
    setSelected((prev) => {
      let changed = false;
      const next: Partial<Record<AccountRole, string>> = {};
      const editableSet = new Set(editableRoles);
      for (const [k, v] of Object.entries(prev) as [AccountRole, string | undefined][]) {
        if (editableSet.has(k) && v !== undefined) {
          next[k] = v;
        } else {
          changed = true;
        }
      }
      const built = buildAllRoleOptions(editableRoles, admin?.formKind, loadedAccounts, strip, t, next);
      let cleared = false;
      for (const role of editableRoles) {
        const current = next[role];
        if (current && !built.get(role)?.options.some((o) => o.value === current)) {
          next[role] = '';
          changed = true;
          cleared = true;
        }
      }
      if (editableRoles.some((role) => next[role] === undefined)) {
        const rebuilt =
          changed || cleared
            ? buildAllRoleOptions(editableRoles, admin?.formKind, loadedAccounts, strip, t, next)
            : built;
        for (const role of editableRoles) {
          if (next[role] !== undefined) continue;
          next[role] = rebuilt.get(role)?.prefill ?? '';
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [admin?.formKind, chart.data, editableRoles, strip, t]);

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

  const optionsByRole = buildAllRoleOptions(editableRoles, admin?.formKind, accounts, strip, t, selected);
  const isValidChoice = (role: AccountRole): boolean => {
    const value = selected[role];
    return Boolean(value && optionsByRole.get(role)?.options.some((o) => o.value === value));
  };
  const allChosen =
    !!chart.data && editableRoles.length > 0 && editableRoles.every((role) => isValidChoice(role));

  const saveRoles = async () => {
    if (!allChosen || !chart.data || pending) return;
    setPending(true);
    setRoleErrors({});
    let version = chart.data.administrationVersion;
    const newlySkipped: AccountRole[] = [];
    const errors: Partial<Record<AccountRole, string>> = {};
    let totalFreed = 0;
    const leftBehind: FinanceLeftBehindBalance[] = [];

    for (const role of editableRoles) {
      const value = selected[role];
      const opt = optionsByRole.get(role)?.options.find((o) => o.value === value);
      if (!opt) continue;
      if (opt.choice.kind === 'skip') {
        newlySkipped.push(role);
        continue;
      }
      const tpl = templateAccountForRole(role, admin?.formKind);
      let accountInput:
        | {
            code: string;
            name: string;
            type: FinanceAccount['type'];
            rgsCode: string | null;
            defaultVatCode: FinanceAccount['defaultVatCode'];
            role: AccountRole;
            activeFrom: string | null;
            activeUntil: string | null;
          }
        | undefined;
      if (opt.choice.kind === 'pick') {
        const pickedCode = opt.choice.code;
        const acc = accounts.find((a) => a.code === pickedCode);
        if (!acc) continue;
        accountInput = {
          code: acc.code,
          name: acc.name,
          type: acc.type,
          rgsCode: acc.rgsCode,
          defaultVatCode: acc.defaultVatCode,
          role,
          activeFrom: acc.activeFrom,
          activeUntil: acc.activeUntil,
        };
      } else if (opt.choice.kind === 'add_template' && tpl) {
        accountInput = {
          code: tpl.code,
          name: tpl.name,
          type: tpl.type,
          rgsCode: null,
          defaultVatCode: tpl.defaultVatCode,
          role,
          activeFrom: null,
          activeUntil: null,
        };
      } else if (opt.choice.kind === 'add_new' && tpl) {
        accountInput = {
          code: opt.choice.code,
          name: tpl.name,
          type: tpl.type,
          rgsCode: null,
          defaultVatCode: tpl.defaultVatCode,
          role,
          activeFrom: null,
          activeUntil: null,
        };
      }
      if (!accountInput) continue;
      try {
        const res = await client.request(f.accountsUpsert, {
          params: { burrow, administrationId: strip.administrationId },
          body: { expectedVersion: version, accounts: [accountInput] },
        });
        if (res.status !== 'ok') throw new Error('That needs an approval first.');
        version = res.data.administrationVersion;
        totalFreed += res.data.freedAnswerDrafts ?? 0;
        if (res.data.leftBehindBalances) leftBehind.push(...res.data.leftBehindBalances);
      } catch (err) {
        errors[role] = refusalWords(err);
      }
    }

    if (newlySkipped.length > 0) {
      const existingSkipped = admin?.skippedRoles ?? [];
      const mergedSkipped = [...new Set([...existingSkipped, ...newlySkipped])];
      try {
        const res = await client.request(f.administrationsUpdate, {
          params: { burrow, administrationId: strip.administrationId },
          body: { expectedVersion: version, changes: { skippedRoles: mergedSkipped } },
        });
        if (res.status !== 'ok') throw new Error('That needs an approval first.');
        version = res.data.administration.version;
        totalFreed += res.data.freedAnswerDrafts ?? 0;
      } catch (err) {
        for (const r of newlySkipped) errors[r] = refusalWords(err);
      }
    }

    const notices: string[] = [];
    for (const lb of leftBehind) {
      notices.push(
        t('fin.acc.leftBehind', {
          code: lb.accountCode,
          name: lb.accountName,
          balance: fmt.money(Math.abs(lb.balance), admin?.baseCurrency ?? 'EUR'),
        }),
      );
    }
    if (totalFreed > 0) notices.push(fmt.tp('fin.acc.freedDrafts', totalFreed));
    if (notices.length > 0) onNotice(notices);

    setRoleErrors(errors);
    setPending(false);
    invalidateFinance(qc);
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
        <small>{t('fin.strip.rolesLine')}</small>
      </div>
      {showPrivateNote ? (
        <p className={s.hint} data-strip-private-note="">
          {t('fin.strip.privateNote')}
        </p>
      ) : null}
      {balance0700Note}
      {editableRoles.map((role) => {
        const opts = optionsByRole.get(role)?.options ?? [];
        const id = `fin-strip-role-${strip.administrationId}-${role}`;
        return (
          <div key={role} className={s.roleRow} data-strip-role={role}>
            <label htmlFor={id} className={s.label}>
              {t(`fin.acc.role.${role}`)}
            </label>
            <select
              id={id}
              className={fin.inp}
              value={isValidChoice(role) ? (selected[role] ?? '') : ''}
              disabled={!chart.data || pending}
              onChange={(e) => setSelected((prev) => ({ ...prev, [role]: e.target.value }))}
            >
              <option value="">{t('fin.choose')}</option>
              {opts.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {roleErrors[role] ? (
              <p className={s.roleErr} role="alert">
                {roleErrors[role]}
              </p>
            ) : null}
          </div>
        );
      })}
      {waitingRoles.length > 0 ? (
        <p className={s.hint} data-strip-gated="">
          {t('fin.strip.rolesNextUpdate')}
        </p>
      ) : null}
      <div className={s.foot}>
        <button
          type="button"
          className={cx(fin.btn, fin.small, fin.primary)}
          disabled={!allChosen || pending}
          data-strip-roles-save=""
          onClick={() => void saveRoles()}
        >
          {pending ? t('fin.saving') : t('fin.strip.rolesSave')}
        </button>
      </div>
    </section>
  );
}
