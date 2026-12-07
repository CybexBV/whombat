/**
 * One business in Settings → Finance (docs/design-handoff/finance, “Settings → Finance → one business”): the entity's
 * facts, its former names with the day each ended, VAT (and the day a VAT change counts from), the books, who files
 * officially, and what changed when. A new one also picks the accounts to start with. Saving sends only what changed,
 * with the version it was read at; when it changed elsewhere first, the page shows it as it is now and says so.
 */
import { Link, useNavigate } from '@tanstack/react-router';
import { financeAddressLookup, financeRefusal } from '@whombat/client/finance';
import { useFinanceAddress, useFinanceAdministration, useFinanceChange } from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceAdministrationInput,
  FormKind,
  OfficialFiler,
  PostalAddress,
  VatFiling,
  VatPeriod,
  VatSchemePeriod,
} from '@whombat/core';
import type { FinanceAdministrationChange } from '@whombat/core/contracts';
import { api } from '@whombat/core/contracts';
import {
  accountantCutoffPresets,
  type ChartTemplateId,
  dutchPostcode,
  HOUSE_NUMBER_MAX,
  hidesVatDueDate,
  houseNumberText,
  isNoVatReturns,
  SHORT_NAME_MAX,
  shortNameOf,
  startDateFromAccountantDay,
  streetParts,
  templateForForm,
  vatFilingForScheme,
  vatSchemeOn,
  vatSchemeRefDay,
} from '@whombat/core/finance';
import {
  FINANCE_ADDRESS_MATCH_MINOR,
  FINANCE_BUSINESS_STOP_MINOR,
  FINANCE_DEADLINES_MINOR,
  FINANCE_EENMANSZAAK_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_ICP_MINOR,
  FINANCE_VAT_SCHEME_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { ChevronLeft } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Toggle } from '../../components/Toggle';
import { BusinessDeadlines } from './BusinessDeadlines';
import stripCss from './BusinessStrip.module.css';
import { type FinanceFormat, useFinanceFormat } from './format';
import startCss from './GuidedStart.module.css';
import { IcpKorFields } from './IcpKorFields';
import { ChoiceList, ChoiceOption, EmptyCard, fin, Notice, Refusal, today } from './parts';
import { useSettled } from './settled';
import { VatSchemesField } from './VatSchemesField';
import { YearEndSavedRefusal, yearEndSavedRefusal } from './YearEnd';

const f = api.finance;

type Draft = FinanceAdministrationInput;
type Chart = ChartTemplateId | 'empty';

/**
 * Settings' new business: the kind of the legal form it shows (B.V.) and filing VAT returns, as the guided start
 * starts one, so Save takes what the owner sees. An older box gets neither.
 */
function newDraft(formsOn: boolean): Draft {
  const draft = newBusinessDraft(today());
  return formsOn
    ? { ...draft, formKind: formKindOf(draft.legalForm), vatFiling: 'returns', vatCashScheme: false }
    : draft;
}

/** The legal forms offered. */
const LEGAL_FORMS = [
  'B.V.',
  'N.V.',
  'Eenmanszaak',
  'V.O.F.',
  'Maatschap',
  'Stichting',
  'Vereniging',
  'Coöperatie',
];

/**
 * The kind of business a legal form is, so the owner picks the form once: a B.V. or N.V. keeps its books like a BV,
 * an eenmanszaak like an eenmanszaak, every other form (a vof, a foundation, …) is other.
 */
export function formKindOf(legalForm: string | null | undefined): FormKind | null {
  const plain = (legalForm ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (!plain) return null;
  if (plain === 'bv' || plain === 'nv') return 'bv';
  if (plain === 'eenmanszaak') return 'eenmanszaak';
  return 'other';
}
const VAT_FILINGS: readonly VatFiling[] = ['returns', 'mixed', 'unity', 'kor', 'exempt'];
const VAT_PERIODS: readonly VatPeriod[] = ['month', 'quarter', 'year'];
const FILERS: readonly OfficialFiler[] = ['accountant', 'whombat', 'other'];
/**
 * The settings a VAT return, the Opgaaf ICP and the EU limits are built from: a change to one counts from a day, so an
 * earlier period is still read with the settings it had.
 */
const VAT_FIELDS: readonly (keyof Draft)[] = [
  'vatPeriod',
  'vatId',
  'vatTaxNumber',
  'vatFiling',
  'icpPeriod',
  'icpYearlyPermit',
  'icpYearlyPermitDue',
  'euKor',
  'euKorCountries',
  'distanceSalesForeignVat',
  'distanceSalesOptedForeign',
];
/** The most addresses a business has (the contract's limit). */
const ADDRESSES_MAX = 5;

/** A new business's first draft: starts the day after the accountant finished, or 1 January of this year. */
export function newBusinessDraft(day: string, accountantDoneUpTo?: string | null): Draft {
  return {
    name: '',
    legalName: '',
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: null,
    vatId: null,
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: startDateFromAccountantDay(accountantDoneUpTo, day),
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  };
}

/** A business as its form edits it. */
export function draftOf(a: FinanceAdministration): Draft {
  const { id: _id, version: _v, createdAt: _c, updatedAt: _u, ledgerOfRecord: _l, ...input } = a;
  return input;
}

/** Only what changed, so the box's history names the fields a person actually changed. */
export function changedFields(before: Draft, after: Draft): Partial<Draft> {
  const out: Partial<Draft> = {};
  for (const key of Object.keys(after) as (keyof Draft)[]) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key]))
      (out as Record<string, unknown>)[key] = after[key];
  }
  return out;
}

/** The form's free text fields besides the names. */
const TEXT_FIELDS = ['legalForm', 'registrationId', 'vatId', 'vatTaxNumber', 'officialFilerNote'] as const;

/** Text as saved: without the spaces around it (and one space between words in a street), null when nothing is left. */
function tidy(text: string | null, oneLine = false): string | null {
  const v = oneLine ? text?.trim().replace(/\s+/g, ' ') : text?.trim();
  return v ? v : null;
}

/** An address with nothing in it: no street, postcode or town. */
const emptyAddress = (a: PostalAddress) => !a.street && !a.postcode && !a.city;

/** An address without the spaces around its parts (and one space between words in the street and town). */
const tidyAddress = (a: PostalAddress): PostalAddress => ({
  ...a,
  street: tidy(a.street, true),
  postcode: tidy(a.postcode),
  city: tidy(a.city, true),
});

/**
 * What a form saves. A field keeps its spaces while it is typed in (a space typed between two words must stay) and
 * loses those around it here; an empty short name becomes the legal name without its legal form; a field the form
 * didn't change (`before`) stays as it was. The first address emptied is left out, and so is another one left empty.
 * The form keeps the emptied first address while it is open, so its fields don't fill with the next one as they clear.
 * An address the business already had, empty or not, stays exactly as it was.
 */
export function savedDraft(draft: Draft, before: Draft | null = null): Draft {
  const legalName = draft.legalName.trim();
  // The short name is optional: left empty, it is the legal name without its legal form.
  const out: Draft = { ...draft, legalName, name: draft.name.trim() || (shortNameOf(legalName) ?? '') };
  for (const key of TEXT_FIELDS) if (!before || draft[key] !== before[key]) out[key] = tidy(draft[key]);
  const [shown, ...rest] = draft.addresses;
  if (!shown) return out;
  const had = new Set((before?.addresses ?? []).map((a) => JSON.stringify(a)));
  const same = before !== null && JSON.stringify(before.addresses[0]) === JSON.stringify(shown);
  const first = same ? shown : tidyAddress(shown);
  const others = rest.flatMap((a) => {
    if (had.has(JSON.stringify(a))) return [a];
    const kept = tidyAddress(a);
    return emptyAddress(kept) ? [] : [kept];
  });
  if (same || !emptyAddress(first)) return { ...out, addresses: [first, ...others] };
  return { ...out, addresses: others };
}

/** Text as typed, spaces and all; empty is “not given”, which the contracts say as null (`savedDraft` trims). */
function typed(text: string): string | null {
  return text === '' ? null : text;
}

export function BusinessForm({ burrow, adminId }: { burrow: string; adminId: string }) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const fresh = adminId === 'new';
  const detail = useFinanceAdministration(fresh ? null : { params: { burrow, administrationId: adminId } });
  const deadlinesOn = protocolAtLeast(useSessionProtocol(), FINANCE_DEADLINES_MINOR);
  const [stale, setStale] = useState(false);
  const admin = detail.data?.administration;
  return (
    <div className={fin.settings} data-finance-business={adminId}>
      <Link to="/settings" search={{ tab: 'finance' } as never} className={fin.back}>
        <Icon icon={ChevronLeft} size={16} />
        {t('fin.biz.back')}
      </Link>
      <h2 className={cx(fin.title, fin.titleSmall)}>{fresh ? t('fin.biz.new') : (admin?.legalName ?? '')}</h2>
      {stale ? <Notice warn>{t('fin.err.stale')}</Notice> : null}
      {fresh ? (
        <Form burrow={burrow} admin={null} fmt={fmt} onStale={() => setStale(true)} />
      ) : admin ? (
        // A new version (saved here, or the current one after a stale refusal) starts the form again from it.
        <>
          <Form key={admin.version} burrow={burrow} admin={admin} fmt={fmt} onStale={() => setStale(true)} />
          {deadlinesOn ? (
            <BusinessDeadlines burrow={burrow} admin={admin} changes={detail.data?.changes} fmt={fmt} />
          ) : null}
        </>
      ) : detail.isError ? (
        <EmptyCard title={t('fin.loadFailed')} />
      ) : null}
      {detail.data && detail.data.changes.length > 0 ? (
        <History changes={detail.data.changes} fmt={fmt} />
      ) : null}
    </div>
  );
}

function Form({
  burrow,
  admin,
  fmt,
  onStale,
}: {
  burrow: string;
  admin: FinanceAdministration | null;
  fmt: FinanceFormat;
  onStale: () => void;
}) {
  const { t } = fmt;
  const navigate = useNavigate();
  const protocol = useSessionProtocol();
  const lookup = financeAddressLookup(protocol);
  const formsOn = protocolAtLeast(protocol, FINANCE_FORMS_MINOR);
  const eenmanszaakOn = protocolAtLeast(protocol, FINANCE_EENMANSZAAK_MINOR);
  // An older box doesn't know a business by its address: no switch, no other addresses, and the field never sent.
  const matchOn = protocolAtLeast(protocol, FINANCE_ADDRESS_MATCH_MINOR);
  const vatSchemeOnBox = protocolAtLeast(protocol, FINANCE_VAT_SCHEME_MINOR);
  const icpOnBox = protocolAtLeast(protocol, FINANCE_ICP_MINOR);
  const stopOnBox = protocolAtLeast(protocol, FINANCE_BUSINESS_STOP_MINOR);
  const [draft, setDraft] = useState<Draft>(() =>
    admin
      ? // A business whose kind was never confirmed takes it from the legal form it shows, saved with the next Save.
        formsOn && !admin.formKind && formKindOf(admin.legalForm)
        ? { ...draftOf(admin), formKind: formKindOf(admin.legalForm) }
        : draftOf(admin)
      : newDraft(formsOn),
  );
  const [emptyChart, setEmptyChart] = useState(false);
  const [vatAskAccountant, setVatAskAccountant] = useState(false);
  const [accountantCutoff, setAccountantCutoff] = useState('');
  const formTemplate: ChartTemplateId = eenmanszaakOn
    ? templateForForm(draft.formKind ?? null)
    : 'nl_small_business';
  const chart: Chart = emptyChart ? 'empty' : formTemplate;
  const [effectiveFrom, setEffectiveFrom] = useState(today());
  const [vatTiming, setVatTiming] = useState<'changed' | 'always'>('changed');
  // A first “KOR” or “exempt” answer counts from the books' first day unless the owner names a later day.
  const [firstFrom, setFirstFrom] = useState<'start' | 'day'>('start');
  // What the owner must still fill in, said once they press Save.
  const [missing, setMissing] = useState<{
    legalName: boolean;
    startDate: boolean;
    formVat: boolean;
    vatSchemes: boolean;
  } | null>(null);
  const [saved, setSaved] = useState(false);
  const [freedCount, setFreedCount] = useState(0);
  const create = useFinanceChange(burrow, f.administrationsCreate);
  const update = useFinanceChange(burrow, f.administrationsUpdate);
  // Saved year-end answers keep the currency and the year: the refusal names the years.
  const yearEndSaved = yearEndSavedRefusal(update.error);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setSaved(false);
    setFreedCount(0);
    setDraft((d) => ({ ...d, [key]: value }));
  };
  // On a box that knows kinds, the legal form also says the kind: the owner chooses it once.
  const chooseLegalForm = (legalForm: string | null) => {
    setSaved(false);
    setFreedCount(0);
    setDraft((d) => {
      const kind = formKindOf(legalForm);
      return formsOn && kind ? { ...d, legalForm, formKind: kind } : { ...d, legalForm };
    });
  };
  const setVatSchemes = (next: VatSchemePeriod[]) => {
    setSaved(false);
    setFreedCount(0);
    setDraft((d) => {
      if (next.length === 0) return { ...d, vatSchemes: next };
      const active = vatSchemeOn(next, vatSchemeRefDay(today(), d.startDate), d.vatFiling) ?? 'standard';
      return {
        ...d,
        vatSchemes: next,
        vatFiling: vatFilingForScheme(active, d.vatFiling ?? null),
      };
    });
  };
  // The answer and the periods say the same thing: picking an answer drops period edits not saved yet, and the box
  // dates the answer from the day the form names.
  const chooseVatFiling = (filing: VatFiling) => {
    setSaved(false);
    setFreedCount(0);
    setVatAskAccountant(false);
    setDraft((d) => ({
      ...d,
      vatFiling: filing,
      ...(vatSchemeOnBox ? { vatSchemes: admin?.vatSchemes ?? [] } : {}),
    }));
  };
  const chooseVatAsk = () => {
    setSaved(false);
    setFreedCount(0);
    setVatAskAccountant(true);
    setDraft((d) => ({ ...d, vatFiling: null }));
  };
  // Nobody to ask once the owner files from these books: “I'll ask my accountant” goes, and the plain default is
  // chosen again.
  const chooseFiler = (filer: OfficialFiler) => {
    if (filer === 'whombat' && vatAskAccountant) chooseVatFiling('returns');
    set('officialFiler', filer);
  };
  const changes = admin ? changedFields(draftOf(admin), savedDraft(draft, draftOf(admin))) : {};
  if (!matchOn) delete changes.matchByAddress;
  if (!stopOnBox) delete changes.endedOn;
  const endedOnBefore = admin?.endedOn ?? null;
  const endedOnNow = draft.endedOn ?? null;
  const endedOnChanging = stopOnBox && endedOnNow !== endedOnBefore;
  const vatSchemesEdited = vatSchemeOnBox && 'vatSchemes' in changes;
  const vatChanged =
    admin !== null && VAT_FIELDS.some((k) => k in changes && !(k === 'vatFiling' && vatSchemesEdited));
  const leavingNoReturns =
    formsOn &&
    !vatSchemesEdited &&
    admin !== null &&
    isNoVatReturns(admin.vatFiling) &&
    draft.vatFiling !== null &&
    draft.vatFiling !== undefined &&
    !isNoVatReturns(draft.vatFiling);
  const firstNoReturns =
    vatSchemeOnBox &&
    !vatSchemesEdited &&
    admin !== null &&
    admin.vatFiling === null &&
    isNoVatReturns(draft.vatFiling);
  const address: PostalAddress = draft.addresses[0] ?? {
    street: null,
    postcode: null,
    city: null,
    country: 'NL',
  };
  // The form shows the first address; the others stay as they are, also when the first is cleared.
  const setAddress = (patch: Partial<PostalAddress>) =>
    set('addresses', [{ ...address, ...patch }, ...draft.addresses.slice(1)]);
  // The others, after the first; adding one while there is no first keeps an empty first in front of it.
  const setOthers = (others: PostalAddress[]) => set('addresses', [address, ...others]);
  const back = () => navigate({ to: '/settings', search: { tab: 'finance' } as never });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const formVatMissing =
      !admin &&
      formsOn &&
      (draft.formKind === null ||
        draft.formKind === undefined ||
        (!vatAskAccountant && (draft.vatFiling === null || draft.vatFiling === undefined)));
    const vatSchemesMissing =
      admin !== null && vatSchemesEdited && (draft.vatSchemes?.length ?? 0) === 0 && draft.vatFiling !== null;
    const lacking = {
      legalName: !draft.legalName.trim(),
      startDate: !draft.startDate,
      formVat: formVatMissing,
      vatSchemes: vatSchemesMissing,
    };
    if (lacking.legalName || lacking.startDate || lacking.formVat || lacking.vatSchemes) {
      setMissing(lacking);
      return;
    }
    setMissing(null);
    if (!admin) {
      const payload = savedDraft(draft);
      if (!formsOn) {
        delete payload.formKind;
        delete payload.vatFiling;
        delete payload.vatCashScheme;
        delete payload.skippedRoles;
      }
      if (!matchOn) delete payload.matchByAddress;
      if (!stopOnBox) delete payload.endedOn;
      if (!vatSchemeOnBox || !payload.vatSchemes?.length) {
        delete payload.vatSchemes;
      }
      if (!icpOnBox) {
        delete payload.icpPeriod;
        delete payload.icpYearlyPermit;
        delete payload.icpYearlyPermitDue;
        delete payload.euKor;
        delete payload.euKorCountries;
        delete payload.distanceSalesForeignVat;
        delete payload.distanceSalesOptedForeign;
      }
      create.mutate({ body: { ...payload, chart } }, { onSuccess: back });
      return;
    }
    if (Object.keys(changes).length === 0) return back();
    const resolvedEffectiveFrom =
      (leavingNoReturns && vatTiming === 'always') || (firstNoReturns && firstFrom === 'start')
        ? draft.startDate
        : effectiveFrom;
    update.mutate(
      {
        params: { administrationId: admin.id },
        body: {
          expectedVersion: admin.version,
          changes,
          ...(vatChanged ? { effectiveFrom: resolvedEffectiveFrom } : {}),
        },
      },
      {
        onSuccess: (data) => {
          setSaved(true);
          setFreedCount(data.freedAnswerDrafts ?? 0);
        },
        onError: (error) => {
          if (financeRefusal(error)?.code === 'stale') onStale();
        },
      },
    );
  };
  const pending = create.isPending || update.isPending;
  return (
    <form onSubmit={submit} noValidate>
      <Card title={t('fin.biz.the')}>
        <Field label={t('fin.biz.legalName')} hint={t('fin.biz.legalNameHint')} full>
          {(id) => (
            <input
              id={id}
              className={fin.inp}
              value={draft.legalName}
              maxLength={200}
              required
              aria-invalid={missing?.legalName || undefined}
              onChange={(e) => set('legalName', e.target.value)}
            />
          )}
        </Field>
        <Field label={t('fin.biz.shortName')} hint={t('fin.biz.shortNameHint')}>
          {(id) => (
            <input
              id={id}
              className={fin.inp}
              value={draft.name}
              maxLength={SHORT_NAME_MAX}
              placeholder={shortNameOf(draft.legalName) ?? ''}
              onChange={(e) => set('name', e.target.value)}
            />
          )}
        </Field>
        <Field
          label={t('fin.biz.legalForm')}
          hint={formsOn && admin ? t('fin.biz.formChangeNote') : undefined}
        >
          {(id) => (
            <select
              id={id}
              className={fin.inp}
              value={draft.legalForm ?? ''}
              aria-invalid={(missing?.formVat && !draft.formKind) || undefined}
              onChange={(e) => chooseLegalForm(typed(e.target.value))}
            >
              {draft.legalForm === null ? <option value="">—</option> : null}
              {LEGAL_FORMS.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
              {/* A form saved before, or by another app, that isn't in the list stays choosable. */}
              {draft.legalForm !== null && !LEGAL_FORMS.includes(draft.legalForm) ? (
                <option value={draft.legalForm}>{draft.legalForm}</option>
              ) : null}
            </select>
          )}
        </Field>
        <Field label={t('fin.biz.country')}>
          {(id) => (
            <select
              id={id}
              className={fin.inp}
              value={draft.country}
              onChange={(e) => set('country', e.target.value)}
            >
              <option value="NL">{t('fin.biz.country.NL')}</option>
              {draft.country !== 'NL' ? <option value={draft.country}>{draft.country}</option> : null}
            </select>
          )}
        </Field>
        <Field label={t('fin.biz.kvk')}>
          {(id) => (
            <input
              id={id}
              className={cx(fin.inp, fin.inpMono)}
              inputMode="numeric"
              value={draft.registrationId ?? ''}
              maxLength={40}
              onChange={(e) => set('registrationId', typed(e.target.value))}
            />
          )}
        </Field>
        <AddressFields burrow={burrow} address={address} lookup={lookup} fmt={fmt} onChange={setAddress} />
        {matchOn ? (
          <ByAddress
            business={draft.name.trim() || draft.legalName.trim()}
            on={draft.matchByAddress === true}
            others={draft.addresses.slice(1)}
            fmt={fmt}
            onSwitch={(on) => set('matchByAddress', on)}
            onOthers={setOthers}
          />
        ) : null}
        <FormerNames names={draft.formerNames} fmt={fmt} onChange={(names) => set('formerNames', names)} />
      </Card>

      <Card title={t('fin.biz.vat')}>
        {formsOn ? (
          <div className={cx(fin.fld, fin.full)} data-business-vat-filing="">
            <span className={fin.fldLabel}>{t('fin.biz.vatFiling')}</span>
            {/* biome-ignore lint/a11y/useSemanticElements: choice buttons, not form fields */}
            <div className={stripCss.choices} role="group" aria-label={t('fin.biz.vatFiling')}>
              {VAT_FILINGS.map((filing) => (
                <button
                  key={filing}
                  type="button"
                  className={stripCss.choice}
                  aria-pressed={!vatAskAccountant && draft.vatFiling === filing}
                  data-vat-filing={filing}
                  onClick={() => chooseVatFiling(filing)}
                >
                  {t(`fin.biz.vatFiling.${filing}`)}
                </button>
              ))}
              {!admin && draft.officialFiler !== 'whombat' ? (
                <button
                  type="button"
                  className={stripCss.choice}
                  aria-pressed={vatAskAccountant}
                  data-vat-filing="ask"
                  onClick={chooseVatAsk}
                >
                  {t('fin.start.s1.vatAsk')}
                </button>
              ) : null}
            </div>
            <div className={fin.hint}>
              {t(vatAskAccountant ? 'fin.start.s1.vatAskHint' : 'fin.biz.vatFilingHint')}
            </div>
            {draft.vatFiling && hidesVatDueDate(draft.vatFiling) ? (
              <p className={stripCss.note} data-biz-no-due="">
                {t('fin.biz.vatNoDueDates')}
              </p>
            ) : null}
            {draft.vatFiling === 'kor' || draft.vatFiling === 'exempt' ? (
              <p className={vatSchemeOnBox ? stripCss.note : stripCss.warn} data-biz-kor-warn="">
                {t(vatSchemeOnBox ? 'fin.biz.vatKorSchemeNote' : 'fin.biz.vatKorWarning')}
              </p>
            ) : null}
            {draft.vatFiling === 'mixed' ? (
              <p className={stripCss.note} data-biz-mixed="">
                {t('fin.biz.vatMixedNote')}
              </p>
            ) : null}
          </div>
        ) : null}
        <Field label={t('fin.biz.vatId')} hint={t('fin.biz.vatIdHint')}>
          {(id) => (
            <input
              id={id}
              className={cx(fin.inp, fin.inpMono)}
              value={draft.vatId ?? ''}
              maxLength={20}
              onChange={(e) => set('vatId', typed(e.target.value.toUpperCase()))}
            />
          )}
        </Field>
        <Field label={t('fin.biz.vatTax')} hint={t('fin.biz.vatTaxHint')}>
          {(id) => (
            <input
              id={id}
              className={cx(fin.inp, fin.inpMono)}
              value={draft.vatTaxNumber ?? ''}
              maxLength={20}
              onChange={(e) => set('vatTaxNumber', typed(e.target.value))}
            />
          )}
        </Field>
        {!formsOn || !isNoVatReturns(draft.vatFiling) ? (
          <div className={cx(fin.fld, fin.full)}>
            <span className={fin.fldLabel}>{t('fin.biz.vatEvery')}</span>
            {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not form fields */}
            <div className={fin.seg} role="group" aria-label={t('fin.biz.vatEvery')}>
              {VAT_PERIODS.map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={draft.vatPeriod === p}
                  onClick={() => set('vatPeriod', p)}
                >
                  {t(`fin.biz.every.${p}`)}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {formsOn ? (
          <div className={cx(fin.fld, fin.full)}>
            <label className={fin.checkLine}>
              <input
                type="checkbox"
                checked={draft.vatCashScheme === true}
                data-vat-cash-scheme=""
                onChange={(e) => set('vatCashScheme', e.target.checked)}
              />
              <span>{t('fin.biz.vatCashScheme')}</span>
            </label>
            <div className={fin.hint}>{t('fin.biz.vatCashSchemeHint')}</div>
          </div>
        ) : null}
        {vatSchemeOnBox ? (
          <VatSchemesField
            schemes={draft.vatSchemes ?? []}
            defaultStartDate={draft.startDate || today()}
            bounds={{ today: today(), startDate: draft.startDate || null }}
            fmt={fmt}
            onChange={setVatSchemes}
          />
        ) : null}
        {icpOnBox ? (
          <IcpKorFields
            values={draft}
            fmt={fmt}
            onChange={(patch) => {
              setSaved(false);
              setFreedCount(0);
              setDraft((d) => ({ ...d, ...patch }));
            }}
          />
        ) : null}
        {leavingNoReturns ? (
          <div className={cx(fin.fld, fin.full)} data-vat-leave-timing="">
            <ChoiceList label={t('fin.biz.vatFrom')}>
              <ChoiceOption
                name="vat-leave-timing"
                checked={vatTiming === 'changed'}
                onChoose={() => setVatTiming('changed')}
              >
                {t('fin.biz.vatChangedOn')}
              </ChoiceOption>
              <ChoiceOption
                name="vat-leave-timing"
                checked={vatTiming === 'always'}
                onChoose={() => setVatTiming('always')}
              >
                {t('fin.biz.vatAlwaysSo')}
              </ChoiceOption>
            </ChoiceList>
            {vatTiming === 'changed' ? (
              <input
                className={cx(fin.inp, fin.dateNarrow)}
                type="date"
                aria-label={t('fin.biz.vatChangedOn')}
                value={effectiveFrom}
                required
                onChange={(e) => setEffectiveFrom(e.target.value)}
              />
            ) : null}
          </div>
        ) : firstNoReturns ? (
          <div className={cx(fin.fld, fin.full)} data-vat-first-timing="">
            <ChoiceList label={t('fin.biz.vatFrom')}>
              <ChoiceOption
                name="vat-first-timing"
                checked={firstFrom === 'start'}
                onChoose={() => setFirstFrom('start')}
              >
                {t('fin.biz.vatSinceStart')}
              </ChoiceOption>
              <ChoiceOption
                name="vat-first-timing"
                checked={firstFrom === 'day'}
                onChoose={() => setFirstFrom('day')}
              >
                {t('fin.biz.vatChangedOn')}
              </ChoiceOption>
            </ChoiceList>
            {firstFrom === 'day' ? (
              <input
                className={cx(fin.inp, fin.dateNarrow)}
                type="date"
                aria-label={t('fin.biz.vatChangedOn')}
                value={effectiveFrom}
                max={today()}
                required
                onChange={(e) => setEffectiveFrom(e.target.value)}
              />
            ) : null}
          </div>
        ) : vatChanged ? (
          <Field label={t('fin.biz.vatFrom')} hint={t('fin.biz.vatFromHint')} full>
            {(id) => (
              <input
                id={id}
                className={cx(fin.inp, fin.dateNarrow)}
                type="date"
                value={effectiveFrom}
                required
                onChange={(e) => setEffectiveFrom(e.target.value)}
              />
            )}
          </Field>
        ) : null}
      </Card>

      <Card title={t('fin.biz.books')}>
        <Field label={t('fin.biz.currency')}>
          {(id) => (
            <select
              id={id}
              className={fin.inp}
              value={draft.baseCurrency}
              disabled={admin !== null}
              onChange={(e) => set('baseCurrency', e.target.value)}
            >
              <option value="EUR">{t('fin.biz.currency.EUR')}</option>
              {draft.baseCurrency !== 'EUR' ? (
                <option value={draft.baseCurrency}>{draft.baseCurrency}</option>
              ) : null}
            </select>
          )}
        </Field>
        <Field label={t('fin.biz.yearStarts')}>
          {(id) => (
            <select
              id={id}
              className={fin.inp}
              value={draft.fiscalYearStartMonth}
              onChange={(e) => set('fiscalYearStartMonth', Number(e.target.value))}
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <option key={m} value={m}>
                  {fmt.monthOnly(`2027-${String(m).padStart(2, '0')}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        {admin === null ? (
          <Field
            label={t(draft.officialFiler === 'whombat' ? 'fin.start.s1.cutoffMe' : 'fin.start.s1.cutoff')}
            hint={t('fin.start.s1.cutoffHint')}
            full
          >
            {(id) => {
              const day = today();
              const presets = accountantCutoffPresets(day);
              const pickCutoff = (next: string) => {
                setAccountantCutoff(next);
                set('startDate', startDateFromAccountantDay(next || null, day));
              };
              return (
                <div className={startCss.cutoffRow}>
                  <input
                    id={id}
                    className={cx(fin.inp, fin.dateNarrow)}
                    type="date"
                    value={accountantCutoff}
                    data-business-cutoff=""
                    onChange={(e) => pickCutoff(e.target.value)}
                  />
                  {presets.map((preset) => {
                    const label =
                      preset.kind === 'last_year'
                        ? t('fin.start.s1.cutoffPresetLastYear', { year: preset.date.slice(0, 4) })
                        : t('fin.start.s1.cutoffPresetQuarter', {
                            period: fmt.period(
                              `${preset.date.slice(0, 4)}-Q${Math.ceil(Number(preset.date.slice(5, 7)) / 3)}`,
                            ),
                          });
                    return (
                      <button
                        key={preset.date}
                        type="button"
                        className={startCss.preset}
                        aria-pressed={accountantCutoff === preset.date}
                        onClick={() => pickCutoff(preset.date)}
                      >
                        {label}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className={startCss.preset}
                    // Pressed only while the books start on the day it gives, not once a day was typed below.
                    aria-pressed={
                      accountantCutoff === '' && draft.startDate === startDateFromAccountantDay(null, day)
                    }
                    onClick={() => pickCutoff('')}
                  >
                    {t('fin.start.s1.cutoffUnknown')}
                  </button>
                </div>
              );
            }}
          </Field>
        ) : null}
        <Field label={t('fin.biz.startDate')} hint={t('fin.biz.startDateHint')} full>
          {(id) => (
            <input
              id={id}
              className={cx(fin.inp, fin.dateNarrow)}
              type="date"
              value={draft.startDate}
              required
              aria-invalid={missing?.startDate || undefined}
              onChange={(e) => {
                setAccountantCutoff('');
                set('startDate', e.target.value);
              }}
            />
          )}
        </Field>
        {stopOnBox ? (
          <>
            <Field label={t('fin.biz.endedOn')} hint={t('fin.biz.endedOnHint')} full>
              {(id) => (
                <div className={fin.inline}>
                  <input
                    id={id}
                    className={cx(fin.inp, fin.dateNarrow)}
                    type="date"
                    value={draft.endedOn ?? ''}
                    data-business-ended-on=""
                    onChange={(e) => set('endedOn', typed(e.target.value))}
                  />
                  {draft.endedOn ? (
                    <button
                      type="button"
                      className={fin.btn}
                      data-business-ended-clear=""
                      onClick={() => set('endedOn', null)}
                    >
                      {t('fin.biz.endedOnClear')}
                    </button>
                  ) : null}
                </div>
              )}
            </Field>
            {endedOnChanging && endedOnNow ? (
              <div className={fin.full} data-business-ended-explain="">
                <Notice>{t('fin.biz.endedOnExplain', { date: fmt.day(endedOnNow) })}</Notice>
              </div>
            ) : endedOnChanging && endedOnBefore ? (
              <div className={fin.full} data-business-ended-explain="">
                <Notice>{t('fin.biz.endedOnClearing')}</Notice>
              </div>
            ) : null}
          </>
        ) : null}
        {admin === null ? (
          <Field label={t('fin.biz.chart')} full>
            {(id) => (
              <select
                id={id}
                className={fin.inp}
                value={chart}
                onChange={(e) => setEmptyChart(e.target.value === 'empty')}
              >
                <option value={formTemplate}>{t(`fin.set.template.${formTemplate}`)}</option>
                <option value="empty">{t('fin.set.template.empty')}</option>
              </select>
            )}
          </Field>
        ) : null}
      </Card>

      <section className={cx(fin.card, fin.cardGap)}>
        <div className={fin.ch}>
          <div>
            <h3>{t('fin.biz.filer')}</h3>
            <small>{t('fin.biz.filerLine')}</small>
          </div>
        </div>
        <ChoiceList label={t('fin.biz.filer')}>
          {FILERS.map((x) => (
            <ChoiceOption
              key={x}
              name="official-filer"
              checked={draft.officialFiler === x}
              onChoose={() => chooseFiler(x)}
            >
              {t(`fin.filer.${x}`)}
              {x === 'accountant' ? <small>{t('fin.biz.filerAccountantHint')}</small> : null}
            </ChoiceOption>
          ))}
        </ChoiceList>
        {draft.officialFiler !== 'whombat' ? (
          <div className={fin.form}>
            <Field label={t('fin.biz.filerNote')} full>
              {(id) => (
                <input
                  id={id}
                  className={fin.inp}
                  value={draft.officialFilerNote ?? ''}
                  maxLength={200}
                  onChange={(e) => set('officialFilerNote', typed(e.target.value))}
                />
              )}
            </Field>
          </div>
        ) : null}
      </section>

      {missing ? (
        <p className={fin.formError}>
          {t(
            missing.legalName && missing.startDate
              ? 'fin.biz.missing'
              : missing.legalName
                ? 'fin.biz.missingLegalName'
                : missing.startDate
                  ? 'fin.biz.missingStart'
                  : missing.vatSchemes
                    ? 'fin.biz.vatSchemeEmpty'
                    : 'fin.biz.missingFormVat',
          )}
        </p>
      ) : null}
      {financeRefusal(update.error)?.code === 'stale' ? null : admin && yearEndSaved ? (
        <YearEndSavedRefusal admin={admin} fmt={fmt} {...yearEndSaved} />
      ) : (
        <Refusal error={create.error ?? update.error} />
      )}
      {saved ? (
        <p className={fin.toast}>
          {t('fin.biz.saved')}
          {freedCount > 0 ? ` ${fmt.tp('fin.acc.freedDrafts', freedCount)}` : ''}
        </p>
      ) : null}
      <div className={fin.formActions}>
        <button type="submit" className={cx(fin.btn, fin.primary)} disabled={pending}>
          {pending ? t('fin.saving') : t('fin.save')}
        </button>
        <button type="button" className={fin.btn} onClick={back}>
          {t('fin.cancel')}
        </button>
      </div>
    </form>
  );
}

/** Whether an address can be shown as its postcode and house number: a whole Dutch one, or none yet. */
function fitsLookup(a: PostalAddress): boolean {
  if (!a.street && !a.postcode && !a.city) return true;
  return (
    (a.country ?? 'NL') === 'NL' &&
    dutchPostcode(a.postcode) !== null &&
    streetParts(a.street) !== null &&
    Boolean(a.city?.trim())
  );
}

/** `Voorbeeldstraat 12, 1234 AB Voorbeeldstad`. */
const addressLine = (a: Pick<PostalAddress, 'street' | 'postcode' | 'city'>) =>
  [a.street, [a.postcode, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');

/**
 * The business's first address. On a box that looks addresses up, a Dutch one is asked as its postcode and house
 * number and the address register fills in the street and town; the owner can always type the whole address instead
 * (one the register doesn't have, one abroad), and does on an older box.
 */
function AddressFields({
  burrow,
  address,
  lookup,
  fmt,
  onChange,
}: {
  burrow: string;
  address: PostalAddress;
  lookup: boolean;
  fmt: FinanceFormat;
  onChange: (patch: Partial<PostalAddress>) => void;
}) {
  const { t } = fmt;
  const [byHand, setByHand] = useState(() => !lookup || !fitsLookup(address));
  const [postcode, setPostcode] = useState(address.postcode ?? '');
  const [number, setNumber] = useState(() => streetParts(address.street)?.number ?? '');
  // Only what the owner typed is looked up: the address the business has shows as it is.
  const [asked, setAsked] = useState(false);
  const code = dutchPostcode(postcode);
  const num = houseNumberText(number);
  const key = code && num ? `${code}|${num}` : null;
  const settled = useSettled(key);
  const asking = !byHand && asked && key !== null && settled === key;
  const [askCode = '', askNumber = ''] = (settled ?? '').split('|');
  const found = useFinanceAddress(
    asking ? { params: { burrow }, query: { postcode: askCode, number: askNumber } } : null,
  );
  const answer = asking ? found.data : undefined;
  const change = useRef(onChange);
  change.current = onChange;
  // The register's answer fills in the street and town; none leaves them empty for the owner to see.
  useEffect(() => {
    if (answer) change.current(answer.address ?? { street: null, city: null });
  }, [answer]);

  if (byHand) {
    return (
      <>
        <Field label={t('fin.biz.street')} full>
          {(id) => (
            <input
              id={id}
              className={fin.inp}
              value={address.street ?? ''}
              maxLength={200}
              autoComplete="street-address"
              onChange={(e) => onChange({ street: typed(e.target.value) })}
            />
          )}
        </Field>
        <Field label={t('fin.biz.postcode')}>
          {(id) => (
            <input
              id={id}
              className={fin.inp}
              value={address.postcode ?? ''}
              maxLength={20}
              autoComplete="postal-code"
              onChange={(e) => onChange({ postcode: typed(e.target.value) })}
            />
          )}
        </Field>
        <Field label={t('fin.biz.city')}>
          {(id) => (
            <input
              id={id}
              className={fin.inp}
              value={address.city ?? ''}
              maxLength={100}
              autoComplete="address-level2"
              onChange={(e) => onChange({ city: typed(e.target.value) })}
            />
          )}
        </Field>
        {lookup ? (
          <div className={cx(fin.fld, fin.full)}>
            <button
              type="button"
              className={fin.linkish}
              onClick={() => {
                setPostcode(address.postcode ?? '');
                setNumber(streetParts(address.street)?.number ?? '');
                setAsked(true);
                setByHand(false);
              }}
            >
              {t('fin.biz.addressByPostcode')}
            </button>
          </div>
        ) : null}
      </>
    );
  }

  const whole = address.street && address.city;
  const line = whole
    ? addressLine(address)
    : key === null
      ? t('fin.biz.addressHint')
      : asking && found.isError
        ? t('fin.biz.addressFailed')
        : answer && !answer.address
          ? t('fin.biz.addressNone')
          : t('fin.biz.addressLooking');
  // Typing changes the address: its street and town wait for the register's answer.
  const retype = (next: { postcode?: string; number?: string }) => {
    const p = next.postcode ?? postcode;
    if (next.postcode !== undefined) setPostcode(next.postcode);
    if (next.number !== undefined) setNumber(next.number);
    setAsked(true);
    onChange({ postcode: dutchPostcode(p) ?? typed(p), street: null, city: null });
  };
  return (
    <>
      <Field label={t('fin.biz.postcode')}>
        {(id) => (
          <input
            id={id}
            className={fin.inp}
            value={postcode}
            maxLength={7}
            autoComplete="postal-code"
            onChange={(e) => retype({ postcode: e.target.value })}
          />
        )}
      </Field>
      <Field label={t('fin.biz.houseNumber')}>
        {(id) => (
          <input
            id={id}
            className={fin.inp}
            value={number}
            maxLength={HOUSE_NUMBER_MAX}
            onChange={(e) => retype({ number: e.target.value })}
          />
        )}
      </Field>
      <div className={cx(fin.fld, fin.full)}>
        <div className={whole ? fin.txt : fin.hint} aria-live="polite" data-finance-address>
          {line}
        </div>
        <button type="button" className={cx(fin.linkish, fin.linkGap)} onClick={() => setByHand(true)}>
          {t('fin.biz.addressByHand')}
        </button>
      </div>
    </>
  );
}

/**
 * Whether the business is recognised by its address, and its addresses besides the first. They are its addresses
 * whether or not the switch is on, so they show either way; one left empty is dropped when the form saves.
 */
function ByAddress({
  business,
  on,
  others,
  fmt,
  onSwitch,
  onOthers,
}: {
  business: string;
  on: boolean;
  others: PostalAddress[];
  fmt: FinanceFormat;
  onSwitch: (on: boolean) => void;
  onOthers: (others: PostalAddress[]) => void;
}) {
  const { t } = fmt;
  const id = useId();
  const edit = (i: number, patch: Partial<PostalAddress>) =>
    onOthers(others.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  return (
    <>
      <div className={cx(fin.fld, fin.full, fin.switchLine)} data-business-match-address="">
        <div className={fin.switchText}>
          <span id={`${id}-label`} className={fin.fldLabel}>
            {t('fin.biz.matchByAddress')}
          </span>
          <div id={`${id}-hint`} className={fin.hint}>
            {business ? t('fin.biz.matchByAddressHint', { business }) : t('fin.biz.matchByAddressHintNew')}
          </div>
        </div>
        <Toggle
          checked={on}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-hint`}
          onCheckedChange={onSwitch}
        />
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a titled group of address rows, not one form field */}
      <div className={cx(fin.fld, fin.full)} role="group" aria-labelledby={`${id}-others`}>
        <span id={`${id}-others`} className={fin.fldLabel}>
          {t('fin.biz.otherAddresses')}
        </span>
        {others.map((a, i) => (
          <OtherAddress
            // biome-ignore lint/suspicious/noArrayIndexKey: an address has no id; its rows hold no state of their own
            key={i}
            n={i + 2}
            address={a}
            fmt={fmt}
            onChange={(p) => edit(i, p)}
            onRemove={() => onOthers(others.filter((_, j) => j !== i))}
          />
        ))}
        {others.length + 1 < ADDRESSES_MAX ? (
          <button
            type="button"
            className={cx(fin.linkish, fin.linkGap)}
            data-business-add-address=""
            onClick={() => onOthers([...others, { street: null, postcode: null, city: null, country: 'NL' }])}
          >
            {t('fin.biz.addAddress')}
          </button>
        ) : null}
      </div>
    </>
  );
}

/** One of the business's other addresses, typed as it is: street and number, postcode, town. */
function OtherAddress({
  n,
  address,
  fmt,
  onChange,
  onRemove,
}: {
  n: number;
  address: PostalAddress;
  fmt: FinanceFormat;
  onChange: (patch: Partial<PostalAddress>) => void;
  onRemove: () => void;
}) {
  const { t } = fmt;
  const name = t('fin.biz.otherAddress', { n });
  return (
    // biome-ignore lint/a11y/useSemanticElements: one address's fields, named for screen readers
    <div className={fin.otherAddress} role="group" aria-label={name} data-business-other-address="">
      <input
        className={cx(fin.inp, fin.otherStreet)}
        aria-label={t('fin.biz.street')}
        placeholder={t('fin.biz.street')}
        value={address.street ?? ''}
        maxLength={200}
        onChange={(e) => onChange({ street: typed(e.target.value) })}
      />
      <input
        className={fin.inp}
        aria-label={t('fin.biz.postcode')}
        placeholder={t('fin.biz.postcode')}
        value={address.postcode ?? ''}
        maxLength={20}
        onChange={(e) => onChange({ postcode: typed(e.target.value) })}
      />
      <input
        className={fin.inp}
        aria-label={t('fin.biz.city')}
        placeholder={t('fin.biz.city')}
        value={address.city ?? ''}
        maxLength={100}
        onChange={(e) => onChange({ city: typed(e.target.value) })}
      />
      <button type="button" className={cx(fin.btn, fin.small)} onClick={onRemove}>
        {t('fin.remove')}
      </button>
    </div>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={cx(fin.card, fin.cardGap)}>
      <div className={fin.ch}>
        <h3>{title}</h3>
      </div>
      <div className={fin.form}>{children}</div>
    </section>
  );
}

/** A labelled field; the control gets the label's id so a click on the label reaches it. */
function Field({
  label,
  hint,
  full = false,
  children,
}: {
  label: string;
  hint?: string;
  full?: boolean;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={cx(fin.fld, full && fin.full)}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint ? <div className={fin.hint}>{hint}</div> : null}
    </div>
  );
}

function FormerNames({
  names,
  fmt,
  onChange,
}: {
  names: Draft['formerNames'];
  fmt: FinanceFormat;
  onChange: (names: Draft['formerNames']) => void;
}) {
  const { t } = fmt;
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [until, setUntil] = useState('');
  return (
    <div className={cx(fin.fld, fin.full)}>
      <span className={fin.fldLabel}>{t('fin.biz.formerNames')}</span>
      {names.map((n, i) => (
        <div key={`${n.name}-${n.until}`} className={fin.former}>
          <div className={fin.tx}>
            <b>{n.name}</b>
            <small>{t('fin.biz.until', { date: fmt.day(n.until) })}</small>
          </div>
          <button
            type="button"
            className={cx(fin.btn, fin.small)}
            onClick={() => onChange(names.filter((_, j) => j !== i))}
          >
            {t('fin.remove')}
          </button>
        </div>
      ))}
      {adding ? (
        <div className={fin.inline}>
          <input
            className={fin.inp}
            aria-label={t('fin.biz.formerName')}
            placeholder={t('fin.biz.formerName')}
            value={name}
            maxLength={200}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className={cx(fin.inp, fin.dateNarrow)}
            type="date"
            aria-label={t('fin.biz.formerUntil')}
            value={until}
            onChange={(e) => setUntil(e.target.value)}
          />
          <button
            type="button"
            className={cx(fin.btn, fin.small)}
            disabled={!name.trim() || !until}
            onClick={() => {
              onChange([...names, { name: name.trim(), until }]);
              setName('');
              setUntil('');
              setAdding(false);
            }}
          >
            {t('fin.biz.addFormer')}
          </button>
        </div>
      ) : (
        <button type="button" className={cx(fin.linkish, fin.linkGap)} onClick={() => setAdding(true)}>
          {t('fin.biz.addFormer')}
        </button>
      )}
    </div>
  );
}

/** What a change's field is called on this form; an account's change is “Accounts”. */
const FIELD_WORDS: Record<string, string> = {
  name: 'fin.biz.shortName',
  legalName: 'fin.biz.legalName',
  legalForm: 'fin.biz.legalForm',
  formKind: 'fin.biz.formKind',
  country: 'fin.biz.country',
  registrationId: 'fin.biz.kvk',
  vatId: 'fin.biz.vatId',
  vatTaxNumber: 'fin.biz.vatTax',
  vatPeriod: 'fin.biz.vatEvery',
  vatFiling: 'fin.biz.vatFiling',
  vatSchemes: 'fin.biz.vatSchemes',
  vatCashScheme: 'fin.biz.vatCashScheme',
  icpPeriod: 'fin.biz.icpPeriod',
  icpYearlyPermit: 'fin.biz.icpYearlyPermit',
  icpYearlyPermitDue: 'fin.biz.icpYearlyPermitDue',
  euKor: 'fin.biz.euKor',
  euKorCountries: 'fin.biz.euKorCountries',
  distanceSalesForeignVat: 'fin.biz.distanceSalesForeignVat',
  distanceSalesOptedForeign: 'fin.biz.distanceSalesOptedForeign',
  skippedRoles: 'fin.biz.skippedRoles',
  addresses: 'fin.biz.address',
  matchByAddress: 'fin.biz.matchByAddress',
  formerNames: 'fin.biz.formerNames',
  baseCurrency: 'fin.biz.currency',
  fiscalYearStartMonth: 'fin.biz.yearStarts',
  startDate: 'fin.biz.startDate',
  endedOn: 'fin.biz.endedOn',
  officialFiler: 'fin.biz.filer',
  officialFilerNote: 'fin.biz.filer',
};

/** The words for the fields one change touched, each once. */
export function changeFieldKeys(changed: Record<string, unknown>): string[] {
  const keys = Object.keys(changed).map((k) =>
    k.startsWith('accounts') ? 'fin.set.accounts' : (FIELD_WORDS[k] ?? ''),
  );
  return [...new Set(keys.filter(Boolean))];
}

function History({ changes, fmt }: { changes: FinanceAdministrationChange[]; fmt: FinanceFormat }) {
  const { t } = fmt;
  return (
    <section className={cx(fin.card, fin.cardGap)}>
      <div className={fin.ch}>
        <h3>{t('fin.biz.history')}</h3>
      </div>
      {changes.slice(0, 20).map((c, i) => (
        <div key={c.id} className={cx(fin.row, i === 0 && fin.first)}>
          <div className={fin.tx}>
            <small>
              {t('fin.biz.historyLine', {
                date: fmt.day((c.effectiveFrom ?? c.at).slice(0, 10)),
                fields: changeFieldKeys(c.changed)
                  .map((k) => t(k as never))
                  .join(', '),
              })}
            </small>
          </div>
        </div>
      ))}
    </section>
  );
}
