/**
 * Reports → For your accountant: the year-end checklist (`finance.yearEnd`, session minor 44; plan item 18). The facts
 * an accountant asks once a year, per legal form, filled in by the owner: hours, the car and its private use, a room at
 * home, larger purchases, and for a BV the salary, a dividend and its return, and the current account with what the
 * books say about its size and the notes that gives. Whombat works out no tax from them. A checklist shows from its
 * fiscal year's last quarter until the owner says it went to the accountant, and with any period that reaches into
 * that quarter afterwards. While its year still runs, it says the owner may start now and when To do asks for it.
 */
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@whombat/client';
import { financeRefusal, yearEndOfRefusal } from '@whombat/client/finance';
import {
  putFinanceYearEnd,
  rereadFinanceYearEnd,
  useFinanceChange,
  useFinanceYearEnd,
} from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceYearEnd,
  YearEndAnswers,
  YearEndCar,
  YearEndCurrentAccountEnd,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  currencyExponent,
  yearEndAsksOn,
  yearEndBeforeBooks,
  yearEndFieldsFor,
  yearEndOpenFor,
  yearEndOpensOn,
  yearEndTopicsOfFields,
  yearEndWindow,
} from '@whombat/core/finance';
import { formatLocaleList, formatLocaleNumber } from '@whombat/core/i18n';
import { FINANCE_SETUP_LATER_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import strip from './BusinessStrip.module.css';
import type { FinanceFormat } from './format';
import { fin, Notice, Refusal, today } from './parts';
import {
  afterYearEndSave,
  badDividendDay,
  editedAnswers,
  leftOutEdits,
  newerYearEnd,
  readNumbers,
  rebaseYearEnd,
  sameYearEndFrame,
  settleYearEnd,
  startYearEnd,
  visibleNumbers,
  YEAR_END_COUNT_MAX,
  type YearEndChecked,
  type YearEndForm,
  type YearEndNumber,
} from './yearEndForm';

const f = api.finance;

const keyOf = (c: Pick<FinanceYearEnd, 'administrationId' | 'fiscalYear'>) =>
  `${c.administrationId}|${c.fiscalYear}`;

/**
 * The checklists for a business and Reports' period, around `children` (the accountant's list): those To do asks for
 * above it, those of a year that still runs below it, so the list comes first until the form is due.
 */
export function YearEndChecklists({
  burrow,
  admin,
  from,
  to,
  fmt,
  children,
}: {
  burrow: string;
  admin: FinanceAdministration;
  from: string;
  to: string;
  fmt: FinanceFormat;
  children?: ReactNode;
}) {
  const asksWhenOver = protocolAtLeast(useSessionProtocol(), FINANCE_SETUP_LATER_MINOR);
  const read = useFinanceYearEnd(
    { params: { burrow }, query: { administrationId: admin.id, from, to } },
    // Another period (a changed fiscal year makes one too) keeps the cards while it is read: a card leaves only when the
    // new list lacks its year, never for the moment the list loads, so what is typed in it stays.
    {
      placeholderData: (previous) =>
        previous?.checklists.every((c) => c.administrationId === admin.id) ? previous : undefined,
    },
  );
  const listed = read.data?.checklists;
  // The cards with unsaved typing (each says so), and those whose checklist left the list while they had it: they stay
  // with their last checklist and say why, until the typing is saved or the page left.
  const typing = useRef(new Set<string>());
  const [kept, setKept] = useState<readonly FinanceYearEnd[]>([]);
  const [seen, setSeen] = useState(listed);
  if (listed !== seen) {
    const now = new Set((listed ?? []).map(keyOf));
    const before = new Map([...(seen ?? []), ...kept].map((c) => [keyOf(c), c]));
    setKept(
      [...before.values()].filter(
        (c) => c.administrationId === admin.id && !now.has(keyOf(c)) && typing.current.has(keyOf(c)),
      ),
    );
    setSeen(listed);
  }
  const onTyping = useCallback((key: string, dirty: boolean) => {
    if (dirty) typing.current.add(key);
    else {
      typing.current.delete(key);
      setKept((k) => (k.some((c) => keyOf(c) === key) ? k.filter((c) => keyOf(c) !== key) : k));
    }
  }, []);
  const cards = [...(listed ?? []), ...kept].sort((a, b) => b.fiscalYear - a.fiscalYear);
  // Placed by the day To do asks for it alone, so a card never jumps over the list as it is handed over.
  const notDue = (c: FinanceYearEnd) => asksWhenOver && today() < yearEndAsksOn(c.fiscalYear, admin);
  const group = (list: readonly FinanceYearEnd[], which: 'due' | 'early') =>
    list.length === 0 ? null : (
      <div data-year-end-list={which}>
        {list.map((c) => (
          <YearEndCard
            key={keyOf(c)}
            burrow={burrow}
            admin={admin}
            checklist={c}
            gone={kept.includes(c)}
            onTyping={onTyping}
            fmt={fmt}
          />
        ))}
      </div>
    );
  return (
    <>
      {group(
        cards.filter((c) => !notDue(c)),
        'due',
      )}
      {children}
      {group(cards.filter(notDue), 'early')}
    </>
  );
}

/** How a fiscal year is named: its calendar year, or both years when it runs across one. */
export function yearEndLabel(c: Pick<FinanceYearEnd, 'from' | 'to'>): string {
  const a = c.from.slice(0, 4);
  const b = c.to.slice(0, 4);
  return a === b ? a : `${a}–${b}`;
}

function YearEndCard({
  burrow,
  admin,
  checklist,
  gone,
  onTyping,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  checklist: FinanceYearEnd;
  /** Its checklist left the list while the owner was typing in it: the card stays with their typing and says why. */
  gone: boolean;
  /** Tells the list whether the card holds unsaved typing. */
  onTyping: (key: string, dirty: boolean) => void;
  fmt: FinanceFormat;
}) {
  const { t, locale } = fmt;
  const qc = useQueryClient();
  // Amounts are typed and shown in the decimals of the currency of the checklist they belong to.
  const expOf = (x: Pick<FinanceYearEnd, 'currency'>) => currencyExponent(x.currency);
  const [form, setForm] = useState<YearEndForm>(() => startYearEnd(checklist, locale, expOf(checklist)));
  const [saved, setSaved] = useState(false);
  const [stale, setStale] = useState(false);
  const [bad, setBad] = useState<ReadonlySet<YearEndChecked>>(new Set());
  // A handover on its way, until the list is read again after it: the inputs are read-only meanwhile, as that read can
  // take the card off the list (a period short of the year's last quarter) with anything typed in it.
  const [handing, setHanding] = useState(false);
  const save = useFinanceChange(burrow, f.yearEndSave);
  const asksWhenOver = protocolAtLeast(useSessionProtocol(), FINANCE_SETUP_LATER_MINOR);
  const { draft, texts } = form;
  const exp = expOf(form.base);
  const dirty = form.edited.size > 0;
  const key = keyOf(checklist);
  useEffect(() => {
    onTyping(key, dirty);
  }, [onTyping, key, dirty]);
  useEffect(() => () => onTyping(key, false), [onTyping, key]);
  // The box's checklist moved on (another device, a legal form changed in Settings): show it, unless the owner is
  // typing; then their save is refused as stale and the form follows it with their edits kept.
  if (!dirty && newerYearEnd(checklist, form.base)) {
    setForm(startYearEnd(checklist, locale, expOf(checklist)));
    if (bad.size > 0) setBad(new Set());
  }
  // What the card shows: the box's checklist while it holds the form's legal form, currency and days and is no older,
  // else the one the form is based on, so the questions never change under the owner's typing.
  const c =
    sameYearEndFrame(checklist, form.base) && checklist.version >= form.base.version ? checklist : form.base;
  const topics = new Set(c.topics);
  // The legal form changed in Settings while the owner is typing: the questions they changed that it doesn't ask stay on
  // screen, named, until a save under it leaves them out.
  const formMoved = checklist.formKind !== form.base.formKind;
  const leftOut = yearEndTopicsOfFields(
    leftOutEdits(form, (newerYearEnd(checklist, form.base) ? checklist : form.base).formKind),
  );
  const shown = new Set([...topics, ...leftOut]);
  const handedOver = c.handedOverAt !== null;
  // Why a card left the list: the year moved or now comes before the books (then it can't be saved to that year), or
  // it went to the accountant elsewhere (a save adds to it).
  const goneWhy = !gone
    ? null
    : yearEndBeforeBooks(c.fiscalYear, admin)
      ? 'before_books'
      : !yearEndOpenFor(c.fiscalYear, today(), admin)
        ? 'not_open'
        : 'handed_over';
  const unsavable = goneWhy === 'before_books' || goneWhy === 'not_open';
  // While the year still runs, the owner may start early: To do asks for it only once the year is over (a box from
  // minor 97; an older one asks from the year's last quarter).
  const asksOn = yearEndAsksOn(c.fiscalYear, admin);
  const early = asksWhenOver && !gone && !handedOver && today() < asksOn;
  const edit = (patch: (x: YearEndForm) => Partial<YearEndForm>, keys: readonly string[]) => {
    setForm((x) => ({
      ...x,
      ...patch(x),
      edited: keys.every((k) => x.edited.has(k)) ? x.edited : new Set([...x.edited, ...keys]),
    }));
    setSaved(false);
  };
  const set = (patch: Partial<YearEndAnswers>) =>
    edit((x) => ({ draft: { ...x.draft, ...patch } }), Object.keys(patch));
  // A marked field is unmarked once it changes.
  const unmark = (key: YearEndChecked) =>
    setBad((b) => (b.has(key) ? new Set([...b].filter((k) => k !== key)) : b));
  // A figure typed again is settled: it no longer waits after a change of currency or year.
  const setText = (key: YearEndNumber, value: string) => {
    edit((x) => ({ ...settleYearEnd(x, [key]), texts: { ...x.texts, [key]: value } }), [key]);
    unmark(key);
  };
  const recheck = form.recheck ?? new Set<YearEndNumber>();
  const keepTyped = () => {
    setForm((x) => settleYearEnd(x));
    setBad((b) => new Set([...b].filter((k) => !recheck.has(k as YearEndNumber))));
  };

  const submit = async (handOver?: boolean) => {
    // The form as it goes: what the owner types while the save is on its way stays theirs.
    const sent = form;
    const shownNumbers = visibleNumbers(c, sent.draft);
    const { values, bad: wrongNumbers } = readNumbers(sent.texts, shownNumbers, locale, exp);
    const wrong = new Set<YearEndChecked>(wrongNumbers);
    // A figure typed under the currency or year before a change in Settings goes only once the owner settled it.
    for (const key of sent.recheck ?? []) if (shownNumbers.has(key)) wrong.add(key);
    if (badDividendDay(c, sent.draft)) wrong.add('dividendDate');
    setBad(wrong);
    if (wrong.size > 0) return;
    const answers = editedAnswers(sent.edited, yearEndFieldsFor(sent.base.formKind), sent.draft, values);
    // Nothing changed: nothing to send (an empty save would only make a row).
    if (handOver === undefined && sent.edited.size === 0) return;
    if (handOver !== undefined) setHanding(true);
    try {
      await send(sent, answers, handOver);
    } finally {
      if (handOver !== undefined) {
        await rereadFinanceYearEnd(qc, burrow, c.administrationId).catch(() => undefined);
        setHanding(false);
      }
    }
  };

  const send = async (
    sent: YearEndForm,
    answers: Record<string, unknown>,
    handOver?: boolean,
    clearOtherForms = false,
  ) => {
    try {
      const res = await save.mutateAsync({
        body: {
          administrationId: c.administrationId,
          fiscalYear: c.fiscalYear,
          answers,
          expectedVersion: sent.base.version,
          expectedFormKind: sent.base.formKind,
          expectedCurrency: sent.base.currency,
          expectedFrom: sent.base.from,
          ...(handOver === undefined ? {} : { handedOver: handOver }),
          ...(clearOtherForms ? { clearOtherForms: true } : {}),
        },
      });
      // The newest the lists hold after it: a read made after the save wins over its late answer, in the form too.
      const newest = putFinanceYearEnd(qc, burrow, res.checklist, 'save');
      setForm((now) => afterYearEndSave(newest, now, sent, locale));
      setStale(false);
      setSaved(true);
    } catch (e) {
      const refusal = financeRefusal(e);
      if (refusal?.code !== 'stale') return;
      // Changed elsewhere first: say so, keep what the owner typed over the checklist as it is now, and let them save
      // again knowingly.
      const current = yearEndOfRefusal(refusal);
      // The newest of the refusal's checklist and the lists': a later read stays when the refusal took long.
      const next = current
        ? putFinanceYearEnd(qc, burrow, current, 'refusal')
        : newerYearEnd(checklist, sent.base)
          ? checklist
          : null;
      setStale(true);
      if (!next) return;
      setForm((now) => (newerYearEnd(next, now.base) ? rebaseYearEnd(next, now, locale, expOf(next)) : now));
    }
  };

  // Clears the answers kept from another legal form by themselves: what the owner is typing stays, still to be saved.
  const clearOtherForms = () => send({ ...form, edited: new Set() }, {}, undefined, true);
  const otherForm = c.otherFormTopics ?? [];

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
      locked={handing}
    />
  );
  const number = (key: YearEndNumber, label: string, hint?: string) => {
    const max = YEAR_END_COUNT_MAX[key];
    return (
      <Field
        label={label}
        hint={hint}
        error={
          recheck.has(key)
            ? t('fin.ye.moved.field')
            : bad.has(key)
              ? max === undefined
                ? t('fin.ye.badAmount')
                : t('fin.ye.badCount', { max: formatLocaleNumber(max, locale) })
              : undefined
        }
        errorKey={key}
      >
        {(id) => (
          <input
            id={id}
            className={cx(fin.inp, fin.inpNum)}
            inputMode={max === undefined ? 'decimal' : 'numeric'}
            data-year-end-field={key}
            aria-invalid={bad.has(key) || recheck.has(key) || undefined}
            readOnly={handing}
            value={texts[key]}
            onChange={(e) => setText(key, e.target.value)}
          />
        )}
      </Field>
    );
  };
  const text = (key: 'assetsList' | 'note', label: string) => (
    <Field label={label} full>
      {(id) => (
        <textarea
          id={id}
          className={fin.inp}
          maxLength={2000}
          data-year-end-field={key}
          readOnly={handing}
          value={draft[key] ?? ''}
          onChange={(e) => set({ [key]: e.target.value === '' ? null : e.target.value })}
        />
      )}
    </Field>
  );

  const ca = c.currentAccount;
  // Null too when 31 December comes before the books start: the owner gives that day's figure, as without an account.
  const caLine = (() => {
    if (!ca || ca.balance === null) return null;
    const amount = fmt.money(Math.abs(ca.balance), c.currency);
    const date = fmt.day(ca.balanceOn);
    // Until 31 December has ended the balance is the one so far, worded so.
    const way = ca.balance > 0 ? 'owe' : ca.balance < 0 ? 'owed' : 'zero';
    return t(ca.final ? `fin.ye.ca.${way}` : `fin.ye.ca.soFar.${way}`, { date, amount });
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
            {handedOver && c.handedOverOn
              ? t('fin.ye.handedOn', { date: fmt.day(c.handedOverOn) })
              : t('fin.ye.progress', { answered: c.answered, total: c.total })}
          </span>
        </span>
      </div>
      <div className={fin.form}>
        {early ? (
          <div className={fin.full} data-year-end-early={asksOn}>
            <Notice>{t('fin.ye.early', { day: fmt.day(asksOn) })}</Notice>
          </div>
        ) : null}
        {goneWhy ? (
          <div className={fin.full} data-year-end-gone={goneWhy}>
            <Notice warn>
              {goneWhy === 'before_books'
                ? t('fin.ye.gone.beforeBooks', { year: yearEndLabel(c), date: fmt.day(admin.startDate) })
                : goneWhy === 'not_open'
                  ? (() => {
                      const w = yearEndWindow(c.fiscalYear, admin.fiscalYearStartMonth);
                      return t('fin.ye.gone.notOpen', {
                        year: yearEndLabel(c),
                        from: fmt.day(w.from),
                        to: fmt.day(w.to),
                        opensOn: fmt.day(yearEndOpensOn(c.fiscalYear, admin)),
                      });
                    })()
                  : t('fin.ye.gone.handedOver', { year: yearEndLabel(c) })}
            </Notice>
          </div>
        ) : null}
        {c.formKind === null ? (
          <div className={fin.full}>
            <Notice>{t('fin.ye.formUnknown')}</Notice>
          </div>
        ) : null}
        {formMoved || leftOut.length > 0 ? (
          // A save under the old form is refused as stale and the form follows; answers the new one doesn't ask are left
          // out by the save after that, and named until then.
          <div
            className={fin.full}
            data-year-end-form-changed={formMoved ? '' : undefined}
            data-year-end-left-out={leftOut.length > 0 ? leftOut.join(' ') : undefined}
          >
            <Notice warn>
              {leftOut.length > 0
                ? t('fin.ye.leftOut', {
                    answers: formatLocaleList(
                      leftOut.map((topic) => t(`fin.ye.topic.${topic}`)),
                      locale,
                    ),
                  })
                : t('fin.ye.formChanged')}
            </Notice>
          </div>
        ) : null}
        {otherForm.length > 0 ? (
          // Answers kept from a legal form the business had before: not for the accountant, but they keep the year's
          // currency and days in Settings, so the owner can see and clear them here.
          <div className={fin.full} data-year-end-other-form={otherForm.join(' ')}>
            <Notice warn>
              {t('fin.ye.otherForm', {
                answers: formatLocaleList(
                  otherForm.map((topic) => t(`fin.ye.topic.${topic}`)),
                  locale,
                ),
              })}
            </Notice>
            <div className={fin.formActions}>
              <button
                type="button"
                className={fin.btn}
                data-year-end-clear-other=""
                disabled={save.isPending || handing || unsavable}
                onClick={() => void clearOtherForms()}
              >
                {t('fin.ye.otherForm.clear')}
              </button>
            </div>
          </div>
        ) : null}
        {form.moved ? (
          // Settings changed the currency or the year while the owner typed: say from what to what, and let the figures
          // typed before it wait until the owner types them again or keeps them.
          <div
            className={fin.full}
            data-year-end-moved={`${form.moved.currency} ${form.moved.from} ${form.moved.to}`}
          >
            <Notice warn>
              {[
                form.moved.currency !== c.currency
                  ? t('fin.ye.moved.currency', { was: form.moved.currency, now: c.currency })
                  : null,
                form.moved.from !== c.from
                  ? t('fin.ye.moved.year', {
                      wasFrom: fmt.day(form.moved.from),
                      wasTo: fmt.day(form.moved.to),
                      from: fmt.day(c.from),
                      to: fmt.day(c.to),
                    })
                  : null,
                recheck.size > 0 ? t('fin.ye.moved.check') : null,
              ]
                .filter(Boolean)
                .join(' ')}
            </Notice>
            {recheck.size > 0 ? (
              <div className={fin.formActions}>
                <button type="button" className={fin.btn} data-year-end-keep="" onClick={keepTyped}>
                  {t('fin.ye.moved.keep')}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
        {shown.has('hours') ? (
          <>
            {number('hours', t('fin.ye.q.hours'), t('fin.ye.q.hours.hint'))}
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
          locked={handing}
        />
        {draft.car === 'business' ? (
          <>
            {number('carPrivateKm', t('fin.ye.q.carPrivateKm'), t('fin.ye.q.carPrivateKm.hint'))}
            {yesNo('carTripLog', t('fin.ye.q.carTripLog'))}
          </>
        ) : null}
        {draft.car === 'own' ? number('carBusinessKm', t('fin.ye.q.carBusinessKm')) : null}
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
        {shown.has('dga_salary')
          ? number('dgaSalary', t('fin.ye.q.dgaSalary'), t('fin.ye.q.dgaSalary.hint'))
          : null}
        {shown.has('dividend') ? (
          <>
            {yesNo('dividend', t('fin.ye.q.dividend'))}
            {draft.dividend ? (
              <>
                <Field
                  label={t('fin.ye.q.dividendDate')}
                  error={
                    bad.has('dividendDate')
                      ? t('fin.ye.badDividendDay', { from: fmt.day(c.from), to: fmt.day(c.to) })
                      : undefined
                  }
                  errorKey="dividendDate"
                >
                  {(id) => (
                    <input
                      id={id}
                      type="date"
                      className={fin.inp}
                      data-year-end-field="dividendDate"
                      // Made available inside this fiscal year, as the box checks too; a typed day past these is
                      // marked on Save.
                      min={c.from}
                      max={c.to}
                      aria-invalid={bad.has('dividendDate') || undefined}
                      readOnly={handing}
                      value={draft.dividendDate ?? ''}
                      onChange={(e) => {
                        set({ dividendDate: e.target.value === '' ? null : e.target.value });
                        unmark('dividendDate');
                      }}
                    />
                  )}
                </Field>
                {number('dividendAmount', t('fin.ye.q.dividendAmount'))}
                {yesNo(
                  'dividendReturnFiled',
                  t('fin.ye.q.dividendReturnFiled'),
                  t('fin.ye.q.dividendReturnFiled.hint'),
                )}
              </>
            ) : null}
          </>
        ) : null}
        {shown.has('current_account') ? (
          <>
            {topics.has('current_account') ? (
              <div className={cx(fin.fld, fin.full)} data-year-end-current-account="">
                <span className={fin.fldLabel}>{t('fin.ye.ca.title')}</span>
                {ca ? (
                  <>
                    {ca.balance === null ? (
                      <div className={fin.hint} data-year-end-balance-unknown="">
                        {t(ca.final ? 'fin.ye.ca.beforeBooks' : 'fin.ye.ca.notStarted')}
                      </div>
                    ) : (
                      <div data-year-end-balance={ca.balance} data-year-end-final={ca.final ? '' : undefined}>
                        {caLine}
                      </div>
                    )}
                    <div className={fin.hint}>
                      {t('fin.ye.ca.largest', {
                        byYou: fmt.money(ca.largestOwedByYou, c.currency),
                        toYou: fmt.money(ca.largestOwedToYou, c.currency),
                      })}
                      {' · '}
                      {t('fin.ye.ca.account', { code: ca.accountCode, name: ca.accountName })}
                    </div>
                    {ca.final || ca.balance === null ? null : (
                      <div className={fin.hint}>{t('fin.ye.ca.soFarHint')}</div>
                    )}
                  </>
                ) : (
                  // The owner's own figure for 31 December, asked once that day has ended.
                  <div className={fin.hint}>
                    {t(c.december31Ended ? 'fin.ye.ca.none' : 'fin.ye.ca.noneLater')}
                  </div>
                )}
              </div>
            ) : null}
            {(ca && ca.balance !== null) || !c.december31Ended ? null : (
              <>
                <Choice<YearEndCurrentAccountEnd>
                  label={t('fin.ye.q.caEnd')}
                  value={draft.currentAccountEnd}
                  options={(['owner_owes', 'bv_owes', 'zero'] as const).map((v) => ({
                    value: v,
                    label: t(`fin.ye.q.caEnd.${v}`),
                  }))}
                  onChange={(v) => set({ currentAccountEnd: v })}
                  name="currentAccountEnd"
                  locked={handing}
                />
                {draft.currentAccountEnd === 'owner_owes' || draft.currentAccountEnd === 'bv_owes'
                  ? number('currentAccountEndAmount', t('fin.ye.q.caEndAmount'))
                  : null}
              </>
            )}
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
          {stale ? (
            <div data-year-end-stale="">
              <Notice warn>{t('fin.err.stale')}</Notice>
            </div>
          ) : null}
          {save.error && financeRefusal(save.error)?.code !== 'stale' ? <Refusal error={save.error} /> : null}
          <div className={fin.formActions}>
            <button
              type="button"
              className={cx(fin.btn, fin.primary)}
              disabled={save.isPending || handing || unsavable || !dirty}
              data-year-end-save=""
              onClick={() => void submit()}
            >
              {saved && !dirty ? t('fin.ye.saved') : t('fin.ye.save')}
            </button>
            <button
              type="button"
              className={fin.btn}
              disabled={save.isPending || handing || unsavable}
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

/**
 * Settings' refusal while year-end answers are saved, with the years it names and whether some came from another legal
 * form; null for any other refusal.
 */
export function yearEndSavedRefusal(error: unknown): { fiscalYears: number[]; otherForm: boolean } | null {
  if (!(error instanceof ApiError)) return null;
  const d = error.details as
    | { reason?: unknown; fiscalYears?: unknown; otherForm?: unknown }
    | null
    | undefined;
  if (d?.reason !== 'year_end_saved' || !Array.isArray(d.fiscalYears)) return null;
  const fiscalYears = d.fiscalYears.filter((y): y is number => Number.isInteger(y));
  return fiscalYears.length > 0 ? { fiscalYears, otherForm: d.otherForm === true } : null;
}

/** Settings' words when saved year-end answers keep the currency or the year: which years, and how to get past it. */
export function YearEndSavedRefusal({
  admin,
  fiscalYears,
  otherForm,
  fmt,
}: {
  admin: Pick<FinanceAdministration, 'fiscalYearStartMonth'>;
  fiscalYears: readonly number[];
  otherForm: boolean;
  fmt: FinanceFormat;
}) {
  const { t, locale } = fmt;
  const years = formatLocaleList(
    fiscalYears.map((y) => yearEndLabel(yearEndWindow(y, admin.fiscalYearStartMonth))),
    locale,
  );
  return (
    <div role="alert" data-refusal="in_use" data-year-end-saved={fiscalYears.join(' ')}>
      <p className={fin.formError}>
        {t(otherForm ? 'fin.ye.settingsSaved.otherForm' : 'fin.ye.settingsSaved', { years })}
      </p>
    </div>
  );
}

/** A labelled field; the control gets the label's id so a click on the label reaches it. */
function Field({
  label,
  hint,
  error,
  errorKey,
  full = false,
  children,
}: {
  label: string;
  hint?: string | undefined;
  /** What is wrong with what was typed, shown under the field until it changes. */
  error?: string | undefined;
  errorKey?: string;
  full?: boolean;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={cx(fin.fld, full && fin.full)}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {error ? (
        <p className={fin.formError} data-year-end-error={errorKey}>
          {error}
        </p>
      ) : null}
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
  locked,
}: {
  label: string;
  hint?: string | undefined;
  value: V | null | undefined;
  options: readonly { value: V; label: string }[];
  onChange: (value: V | null) => void;
  name: string;
  /** Read-only for now, as a handover goes. */
  locked: boolean;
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
            disabled={locked}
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
