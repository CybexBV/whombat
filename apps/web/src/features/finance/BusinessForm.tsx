/**
 * One business in Settings → Finance (docs/design-handoff/finance, “Settings → Finance → one business”): the entity's
 * facts, its former names with the day each ended, VAT (and the day a VAT change counts from), the books, who files
 * officially, and what changed when. A new one also picks the accounts to start with. Saving sends only what changed,
 * with the version it was read at; when it changed elsewhere first, the page shows it as it is now and says so.
 */
import { Link, useNavigate } from '@tanstack/react-router';
import { financeRefusal } from '@whombat/client/finance';
import { useFinanceAdministration, useFinanceChange } from '@whombat/client/finance/react';
import type {
  FinanceAdministration,
  FinanceAdministrationInput,
  OfficialFiler,
  PostalAddress,
  VatPeriod,
} from '@whombat/core';
import type { FinanceAdministrationChange } from '@whombat/core/contracts';
import { api } from '@whombat/core/contracts';
import { ChevronLeft } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { type FinanceFormat, useFinanceFormat } from './format';
import { ChoiceList, ChoiceOption, EmptyCard, fin, Notice, Refusal, today } from './parts';

const f = api.finance;

type Draft = FinanceAdministrationInput;
type Chart = 'nl_small_business' | 'empty';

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
const VAT_PERIODS: readonly VatPeriod[] = ['month', 'quarter', 'year'];
const FILERS: readonly OfficialFiler[] = ['accountant', 'whombat', 'other'];
/** The settings a VAT return is built from: a change to one counts from a day. */
const VAT_FIELDS: readonly (keyof Draft)[] = ['vatPeriod', 'vatId', 'vatTaxNumber'];

/** A new business's first draft: the books start on the first of this year. */
export function newBusinessDraft(day: string): Draft {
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
    startDate: `${day.slice(0, 4)}-01-01`,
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

/**
 * What a form saves: the first address (the one it shows) emptied is left out, and the others are kept as they are.
 * The form keeps the emptied address while it is open, so its fields don't fill with the next one as they clear. An
 * empty first address the business already had (`before`) stays as it was.
 */
export function savedDraft(draft: Draft, before: Draft | null = null): Draft {
  const [first, ...rest] = draft.addresses;
  if (!first || first.street || first.postcode || first.city) return draft;
  if (before && JSON.stringify(before.addresses[0]) === JSON.stringify(first)) return draft;
  return { ...draft, addresses: rest };
}

/** Empty text is “not given”: the contracts say null, not an empty string. */
function orNull(text: string): string | null {
  const v = text.trim();
  return v ? v : null;
}

export function BusinessForm({ burrow, adminId }: { burrow: string; adminId: string }) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const fresh = adminId === 'new';
  const detail = useFinanceAdministration(fresh ? null : { params: { burrow, administrationId: adminId } });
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
        <Form key={admin.version} burrow={burrow} admin={admin} fmt={fmt} onStale={() => setStale(true)} />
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
  const [draft, setDraft] = useState<Draft>(() => (admin ? draftOf(admin) : newBusinessDraft(today())));
  const [chart, setChart] = useState<Chart>('nl_small_business');
  const [effectiveFrom, setEffectiveFrom] = useState(today());
  const [missing, setMissing] = useState(false);
  const [saved, setSaved] = useState(false);
  const create = useFinanceChange(burrow, f.administrationsCreate);
  const update = useFinanceChange(burrow, f.administrationsUpdate);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setSaved(false);
    setDraft((d) => ({ ...d, [key]: value }));
  };
  const changes = admin ? changedFields(draftOf(admin), savedDraft(draft, draftOf(admin))) : {};
  const vatChanged = admin !== null && VAT_FIELDS.some((k) => k in changes);
  const address: PostalAddress = draft.addresses[0] ?? {
    street: null,
    postcode: null,
    city: null,
    country: 'NL',
  };
  // The form shows the first address; the others stay as they are, also when the first is cleared.
  const setAddress = (patch: Partial<PostalAddress>) =>
    set('addresses', [{ ...address, ...patch }, ...draft.addresses.slice(1)]);
  const back = () => navigate({ to: '/settings', search: { tab: 'finance' } as never });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.legalName.trim() || !draft.name.trim() || !draft.startDate) {
      setMissing(true);
      return;
    }
    setMissing(false);
    if (!admin) {
      create.mutate({ body: { ...savedDraft(draft), chart } }, { onSuccess: back });
      return;
    }
    if (Object.keys(changes).length === 0) return back();
    update.mutate(
      {
        params: { administrationId: admin.id },
        body: { expectedVersion: admin.version, changes, ...(vatChanged ? { effectiveFrom } : {}) },
      },
      {
        onSuccess: () => setSaved(true),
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
              maxLength={60}
              required
              onChange={(e) => set('name', e.target.value)}
            />
          )}
        </Field>
        <Field label={t('fin.biz.legalForm')}>
          {(id) => (
            <select
              id={id}
              className={fin.inp}
              value={draft.legalForm ?? ''}
              onChange={(e) => set('legalForm', orNull(e.target.value))}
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
              onChange={(e) => set('registrationId', orNull(e.target.value))}
            />
          )}
        </Field>
        <Field label={t('fin.biz.street')} full>
          {(id) => (
            <input
              id={id}
              className={fin.inp}
              value={address.street ?? ''}
              maxLength={200}
              autoComplete="street-address"
              onChange={(e) => setAddress({ street: orNull(e.target.value) })}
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
              onChange={(e) => setAddress({ postcode: orNull(e.target.value) })}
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
              onChange={(e) => setAddress({ city: orNull(e.target.value) })}
            />
          )}
        </Field>
        <FormerNames names={draft.formerNames} fmt={fmt} onChange={(names) => set('formerNames', names)} />
      </Card>

      <Card title={t('fin.biz.vat')}>
        <Field label={t('fin.biz.vatId')} hint={t('fin.biz.vatIdHint')}>
          {(id) => (
            <input
              id={id}
              className={cx(fin.inp, fin.inpMono)}
              value={draft.vatId ?? ''}
              maxLength={20}
              onChange={(e) => set('vatId', orNull(e.target.value.toUpperCase()))}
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
              onChange={(e) => set('vatTaxNumber', orNull(e.target.value))}
            />
          )}
        </Field>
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
        {vatChanged ? (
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
        <Field label={t('fin.biz.startDate')} hint={t('fin.biz.startDateHint')} full>
          {(id) => (
            <input
              id={id}
              className={cx(fin.inp, fin.dateNarrow)}
              type="date"
              value={draft.startDate}
              required
              onChange={(e) => set('startDate', e.target.value)}
            />
          )}
        </Field>
        {admin === null ? (
          <Field label={t('fin.biz.chart')} full>
            {(id) => (
              <select
                id={id}
                className={fin.inp}
                value={chart}
                onChange={(e) => setChart(e.target.value as Chart)}
              >
                <option value="nl_small_business">{t('fin.set.template.nl_small_business')}</option>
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
              onChoose={() => set('officialFiler', x)}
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
                  onChange={(e) => set('officialFilerNote', orNull(e.target.value))}
                />
              )}
            </Field>
          </div>
        ) : null}
      </section>

      {missing ? <p className={fin.formError}>{t('fin.biz.missing')}</p> : null}
      {financeRefusal(update.error)?.code === 'stale' ? null : (
        <Refusal error={create.error ?? update.error} />
      )}
      {saved ? <p className={fin.toast}>{t('fin.biz.saved')}</p> : null}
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
  country: 'fin.biz.country',
  registrationId: 'fin.biz.kvk',
  vatId: 'fin.biz.vatId',
  vatTaxNumber: 'fin.biz.vatTax',
  vatPeriod: 'fin.biz.vatEvery',
  addresses: 'fin.biz.address',
  formerNames: 'fin.biz.formerNames',
  baseCurrency: 'fin.biz.currency',
  fiscalYearStartMonth: 'fin.biz.yearStarts',
  startDate: 'fin.biz.startDate',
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
