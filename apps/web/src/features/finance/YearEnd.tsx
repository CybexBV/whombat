/**
 * Reports → For your accountant: the year-end checklist (`finance.yearEnd`, session minor 48; plan item 18). The facts
 * an accountant asks once a year, per legal form, filled in by the owner: hours, the car and its private use, a room at
 * home, larger purchases, and for a BV the salary, a dividend and its return, and the current account with what the
 * books say about its size and the notes that gives. Whombat works out no tax from them. A checklist shows from its
 * fiscal year's last quarter until the owner says it went to the accountant, and with any period that reaches into
 * that quarter afterwards.
 */
import { financeRefusal } from '@whombat/client/finance';
import { useFinanceChange, useFinanceYearEnd } from '@whombat/client/finance/react';
import type { FinanceAdministration, FinanceYearEnd, YearEndAnswers, YearEndCar } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { currencyExponent, yearEndFieldsFor } from '@whombat/core/finance';
import { type ReactNode, useId, useState } from 'react';
import { cx } from '../../components/cx';
import strip from './BusinessStrip.module.css';
import type { FinanceFormat } from './format';
import { decimalText, typedAmount } from './model';
import { fin, Notice, Refusal } from './parts';

const f = api.finance;

/** The checklists for a business and Reports' period; nothing while there are none. */
export function YearEndChecklists({
  burrow,
  admin,
  from,
  to,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  from: string;
  to: string;
  fmt: FinanceFormat;
}) {
  const read = useFinanceYearEnd({
    params: { burrow },
    query: { administrationId: admin.id, from, to },
  });
  const checklists = read.data?.checklists ?? [];
  if (checklists.length === 0) return null;
  return (
    <div data-year-end-list="">
      {checklists.map((c) => (
        <YearEndCard key={`${c.administrationId}|${c.fiscalYear}`} burrow={burrow} checklist={c} fmt={fmt} />
      ))}
    </div>
  );
}

/** How a fiscal year is named: its calendar year, or both years when it runs across one. */
export function yearEndLabel(c: Pick<FinanceYearEnd, 'from' | 'to'>): string {
  const a = c.from.slice(0, 4);
  const b = c.to.slice(0, 4);
  return a === b ? a : `${a}–${b}`;
}

/** Amounts the form keeps as typed text until they are saved. */
type Texts = { dgaSalary: string; dividendAmount: string };

function YearEndCard({
  burrow,
  checklist: c,
  fmt,
}: {
  burrow: string;
  checklist: FinanceYearEnd;
  fmt: FinanceFormat;
}) {
  const { t, locale } = fmt;
  const exp = currencyExponent(c.currency);
  const textsOf = (a: YearEndAnswers): Texts => ({
    dgaSalary: a.dgaSalary != null ? decimalText(a.dgaSalary, locale, exp) : '',
    dividendAmount: a.dividendAmount != null ? decimalText(a.dividendAmount, locale, exp) : '',
  });
  const [draft, setDraft] = useState<YearEndAnswers>(c.answers);
  const [texts, setTexts] = useState<Texts>(() => textsOf(c.answers));
  const [seen, setSeen] = useState(c.version);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [badAmount, setBadAmount] = useState(false);
  const save = useFinanceChange(burrow, f.yearEndSave);
  // The box's checklist moved on (another device, or a refusal read it again): show it, unless the owner is typing.
  if (c.version !== seen && !dirty) {
    setSeen(c.version);
    setDraft(c.answers);
    setTexts(textsOf(c.answers));
  }
  const topics = new Set(c.topics);
  const handedOver = c.handedOverAt !== null;
  const set = (patch: Partial<YearEndAnswers>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setDirty(true);
    setSaved(false);
  };
  const setText = (key: keyof Texts, value: string) => {
    setTexts((x) => ({ ...x, [key]: value }));
    setDirty(true);
    setSaved(false);
    setBadAmount(false);
  };

  const submit = async (handOver?: boolean) => {
    const amount = (text: string) => (text.trim() === '' ? null : typedAmount(text, locale, exp));
    const dgaSalary = amount(texts.dgaSalary);
    const dividendAmount = amount(texts.dividendAmount);
    if (
      (texts.dgaSalary.trim() && dgaSalary === null) ||
      (texts.dividendAmount.trim() && dividendAmount === null)
    ) {
      setBadAmount(true);
      return;
    }
    const all: Record<string, unknown> = { ...draft, dgaSalary, dividendAmount };
    // Every field this form shows goes, empty ones as null, so clearing an answer clears it on the box too.
    const answers = Object.fromEntries([...yearEndFieldsFor(c.formKind)].map((k) => [k, all[k] ?? null]));
    try {
      const res = await save.mutateAsync({
        body: {
          administrationId: c.administrationId,
          fiscalYear: c.fiscalYear,
          answers,
          expectedVersion: c.version,
          ...(handOver === undefined ? {} : { handedOver: handOver }),
        },
      });
      setSeen(res.checklist.version);
      setDraft(res.checklist.answers);
      setTexts(textsOf(res.checklist.answers));
      setDirty(false);
      setSaved(true);
    } catch (e) {
      // Changed elsewhere: the read comes again, and the form follows it once it is no longer the owner's to finish.
      if (financeRefusal(e)?.code === 'stale') setDirty(false);
    }
  };

  const yesNo = (key: keyof YearEndAnswers, label: string, hint?: string) => (
    <Choice
      label={label}
      hint={hint}
      value={draft[key] as boolean | null | undefined}
      options={[
        { value: true, label: t('fin.ye.yes') },
        { value: false, label: t('fin.ye.no') },
      ]}
      onChange={(v) => set({ [key]: v })}
      name={key}
    />
  );
  const count = (
    key: 'hours' | 'carPrivateKm' | 'carBusinessKm',
    label: string,
    hint?: string,
    max = 1_000_000,
  ) => (
    <Field label={label} hint={hint}>
      {(id) => (
        <input
          id={id}
          className={cx(fin.inp, fin.inpNum)}
          inputMode="numeric"
          data-year-end-field={key}
          value={draft[key] ?? ''}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, '');
            set({ [key]: digits === '' ? null : Math.min(Number(digits), max) });
          }}
        />
      )}
    </Field>
  );
  const money = (key: keyof Texts, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      {(id) => (
        <input
          id={id}
          className={cx(fin.inp, fin.inpNum)}
          inputMode="decimal"
          data-year-end-field={key}
          value={texts[key]}
          onChange={(e) => setText(key, e.target.value)}
        />
      )}
    </Field>
  );
  const text = (key: 'assetsList' | 'note', label: string) => (
    <Field label={label} full>
      {(id) => (
        <textarea
          id={id}
          className={fin.inp}
          maxLength={2000}
          data-year-end-field={key}
          value={draft[key] ?? ''}
          onChange={(e) => set({ [key]: e.target.value === '' ? null : e.target.value })}
        />
      )}
    </Field>
  );

  const ca = c.currentAccount;
  const caLine = (() => {
    if (!ca) return null;
    const amount = fmt.money(Math.abs(ca.balance), c.currency);
    const date = fmt.day(ca.december31);
    const key = ca.balance > 0 ? 'fin.ye.ca.owe' : ca.balance < 0 ? 'fin.ye.ca.owed' : 'fin.ye.ca.zero';
    return t(key, { date, amount });
  })();

  return (
    <section
      className={cx(fin.card, fin.cardGap)}
      data-year-end={c.fiscalYear}
      data-year-end-handed={handedOver ? '' : undefined}
    >
      <div className={fin.ch}>
        <div>
          <h3>{t('fin.ye.title', { year: yearEndLabel(c) })}</h3>
          <small>{t('fin.ye.line')}</small>
        </div>
        <span className={fin.chRight}>
          <span data-year-end-progress={`${c.answered}/${c.total}`}>
            {handedOver && c.handedOverAt
              ? t('fin.ye.handedOn', { date: fmt.day(c.handedOverAt.slice(0, 10)) })
              : t('fin.ye.progress', { answered: c.answered, total: c.total })}
          </span>
        </span>
      </div>
      <div className={fin.form}>
        {c.formKind === null ? (
          <div className={fin.full}>
            <Notice>{t('fin.ye.formUnknown')}</Notice>
          </div>
        ) : null}
        {topics.has('hours') ? (
          <>
            {count('hours', t('fin.ye.q.hours'), t('fin.ye.q.hours.hint'), 8784)}
            {yesNo('moreThanOtherWork', t('fin.ye.q.moreThanOtherWork'))}
          </>
        ) : null}
        <Choice<YearEndCar>
          label={t('fin.ye.q.car')}
          value={draft.car}
          options={(['none', 'business', 'own'] as const).map((v) => ({
            value: v,
            label: t(`fin.ye.q.car.${v}`),
          }))}
          onChange={(v) => set({ car: v })}
          name="car"
        />
        {draft.car === 'business' ? (
          <>
            {count('carPrivateKm', t('fin.ye.q.carPrivateKm'), t('fin.ye.q.carPrivateKm.hint'))}
            {yesNo('carTripLog', t('fin.ye.q.carTripLog'))}
          </>
        ) : null}
        {draft.car === 'own' ? count('carBusinessKm', t('fin.ye.q.carBusinessKm')) : null}
        {yesNo('homeOffice', t('fin.ye.q.homeOffice'))}
        {draft.homeOffice
          ? yesNo(
              'homeOfficeSelfContained',
              t('fin.ye.q.homeOfficeSelfContained'),
              t('fin.ye.q.homeOfficeSelfContained.hint'),
            )
          : null}
        {yesNo('assets', t('fin.ye.q.assets'), t('fin.ye.q.assets.hint'))}
        {draft.assets ? text('assetsList', t('fin.ye.q.assetsList')) : null}
        {topics.has('dga_salary')
          ? money('dgaSalary', t('fin.ye.q.dgaSalary'), t('fin.ye.q.dgaSalary.hint'))
          : null}
        {topics.has('dividend') ? (
          <>
            {yesNo('dividend', t('fin.ye.q.dividend'))}
            {draft.dividend ? (
              <>
                <Field label={t('fin.ye.q.dividendDate')}>
                  {(id) => (
                    <input
                      id={id}
                      type="date"
                      className={fin.inp}
                      data-year-end-field="dividendDate"
                      value={draft.dividendDate ?? ''}
                      onChange={(e) => set({ dividendDate: e.target.value === '' ? null : e.target.value })}
                    />
                  )}
                </Field>
                {money('dividendAmount', t('fin.ye.q.dividendAmount'))}
                {yesNo(
                  'dividendReturnFiled',
                  t('fin.ye.q.dividendReturnFiled'),
                  t('fin.ye.q.dividendReturnFiled.hint'),
                )}
              </>
            ) : null}
          </>
        ) : null}
        {topics.has('current_account') ? (
          <>
            <div className={cx(fin.fld, fin.full)} data-year-end-current-account="">
              <span className={fin.fldLabel}>{t('fin.ye.ca.title')}</span>
              {ca ? (
                <>
                  <div data-year-end-balance={ca.balance}>{caLine}</div>
                  <div className={fin.hint}>
                    {t('fin.ye.ca.largest', {
                      byYou: fmt.money(ca.largestOwedByYou, c.currency),
                      toYou: fmt.money(ca.largestOwedToYou, c.currency),
                    })}
                    {' · '}
                    {t('fin.ye.ca.account', { code: ca.accountCode, name: ca.accountName })}
                  </div>
                </>
              ) : (
                <div className={fin.hint}>{t('fin.ye.ca.none')}</div>
              )}
            </div>
            {c.notes.map((n) => (
              <div className={fin.full} key={n.code} data-year-end-note={n.code}>
                <Notice warn>
                  {n.code === 'current_account_limit'
                    ? t('fin.ye.note.limit', { limit: fmt.whole(Math.round(n.limit / 100)) })
                    : t('fin.ye.note.interest', { threshold: fmt.whole(Math.round(n.threshold / 100)) })}
                </Notice>
              </div>
            ))}
            {yesNo(
              'currentAccountLoan',
              t('fin.ye.q.currentAccountLoan'),
              t('fin.ye.q.currentAccountLoan.hint'),
            )}
          </>
        ) : null}
        {text('note', t('fin.ye.q.note'))}
        <div className={fin.full}>
          {badAmount ? <p className={fin.formError}>{t('fin.ye.badAmount')}</p> : null}
          {save.error && financeRefusal(save.error)?.code !== 'stale' ? <Refusal error={save.error} /> : null}
          <div className={fin.formActions}>
            <button
              type="button"
              className={cx(fin.btn, fin.primary)}
              disabled={save.isPending}
              data-year-end-save=""
              onClick={() => void submit()}
            >
              {saved && !dirty ? t('fin.ye.saved') : t('fin.ye.save')}
            </button>
            <button
              type="button"
              className={fin.btn}
              disabled={save.isPending}
              data-year-end-hand={handedOver ? 'reopen' : 'hand'}
              onClick={() => void submit(!handedOver)}
            >
              {handedOver ? t('fin.ye.reopen') : t('fin.ye.handOver')}
            </button>
          </div>
        </div>
      </div>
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
  hint?: string | undefined;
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

/** A question answered by one of a few buttons (yes or no, which car), pressed again to leave it unanswered. */
function Choice<V extends string | boolean>({
  label,
  hint,
  value,
  options,
  onChange,
  name,
}: {
  label: string;
  hint?: string | undefined;
  value: V | null | undefined;
  options: readonly { value: V; label: string }[];
  onChange: (value: V | null) => void;
  name: string;
}) {
  return (
    <div className={cx(fin.fld, fin.full)} data-year-end-field={name}>
      <span className={fin.fldLabel}>{label}</span>
      {/* biome-ignore lint/a11y/useSemanticElements: choice buttons, not form fields */}
      <div className={strip.choices} role="group" aria-label={label}>
        {options.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            className={strip.choice}
            aria-pressed={value === o.value}
            data-choice={String(o.value)}
            onClick={() => onChange(value === o.value ? null : o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
      {hint ? <div className={fin.hint}>{hint}</div> : null}
    </div>
  );
}
