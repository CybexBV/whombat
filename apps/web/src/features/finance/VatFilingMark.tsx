/**
 * Reports → VAT return → *Mark as filed…*: the day it was filed, who filed it, 5g as filed and the boxes filled in by
 * hand (docs/architecture/finance.md, “VAT return: filed, settled, paid”). The form shows and files one reading of the
 * figures: when the books change while it is open, it says so and shows the new figures before the owner confirms
 * again. A bank account without statements up to the period's end is confirmed here as having had no movement, a 5g
 * that differs from the books says what it puts on suspense for the accountant, and the owner ticks which earlier
 * returns' corrections went into this one. A box at session minor 72.
 */
import { useFinanceChange } from '@whombat/client/finance/react';
import type { FinanceAdministration, FinanceVatFilingView, VatFiledBy, VatManualRubric } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { addDays } from '@whombat/core/finance';
import { type FormEvent, useState } from 'react';
import { cx } from '../../components/cx';
import type { FinanceFormat } from './format';
import { ChoiceList, ChoiceOption, FinanceModal, fin, Notice, Refusal, today } from './parts';
import css from './VatFiling.module.css';
import { quietBlock, wholeEurosInput } from './vatFilingInput';

const MANUAL: readonly VatManualRubric[] = ['3c', '5d', '5e', '5f'];

const fiveGText = (view: FinanceVatFilingView) =>
  view.fiveGWhole === null ? '' : String(view.fiveGWhole / 100);

/**
 * What a filed 5g of `typed` cents puts on suspense, signed as the settlement's line: the books' own difference at their
 * 5g, plus how far the typed 5g is from it. Null when the settlement can't be drafted or the books have no 5g.
 */
export function suspenseFor(view: FinanceVatFilingView, typed: number): number | null {
  if (view.fiveGWhole === null || view.preview.kind === 'missing') return null;
  return (view.preview.kind === 'lines' ? view.preview.difference : 0) + (typed - view.fiveGWhole);
}

/** The earlier returns' corrections a return filed on `filedOn` may hold: those found by then. */
export function correctionsBy(
  eligible: NonNullable<FinanceVatFilingView['eligibleCorrections']>,
  filedOn: string,
): NonNullable<FinanceVatFilingView['eligibleCorrections']> {
  return eligible.filter((c) => c.foundOn === null || c.foundOn <= filedOn);
}

export function MarkFiled({
  burrow,
  admin,
  view: live,
  fmt,
  onClose,
}: {
  burrow: string;
  admin: FinanceAdministration;
  view: FinanceVatFilingView;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t } = fmt;
  const day = today();
  const file = useFinanceChange(burrow, api.finance.vatFile);
  // The figures the form shows and files; the live reading only says when they changed.
  const [shown, setShown] = useState(live);
  const changed = live.figuresKey !== shown.figuresKey;
  const [filedOn, setFiledOn] = useState(day > shown.to ? day : addDays(shown.to, 1));
  const [filedBy, setFiledBy] = useState<VatFiledBy>(
    admin.officialFiler === 'accountant' ? 'accountant' : 'owner',
  );
  const [fiveG, setFiveG] = useState(fiveGText(shown));
  const [typedOwn, setTypedOwn] = useState(false);
  const [manual, setManual] = useState<Partial<Record<VatManualRubric, string>>>({});
  const [quiet, setQuiet] = useState<string[]>([]);
  // The earlier returns' corrections the owner says went into this one: none until they tick them.
  const [taken, setTaken] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const quietBlocks = shown.blocks.filter(quietBlock);
  const five = wholeEurosInput(fiveG, fmt.locale);
  const suspense = typeof five === 'number' ? suspenseFor(shown, five) : null;
  // Only with a 5g, and only a correction found by the day it was filed, can be in this return.
  const corrections = typeof five === 'number' ? correctionsBy(shown.eligibleCorrections ?? [], filedOn) : [];

  const showNew = () => {
    setShown(live);
    if (!typedOwn) setFiveG(fiveGText(live));
    setQuiet((ids) => ids.filter((id) => live.blocks.some((b) => quietBlock(b) && b.bankAccountId === id)));
    setTaken((periods) => periods.filter((p) => live.eligibleCorrections?.some((c) => c.period === p)));
    setProblem(null);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (changed) return showNew();
    if (filedOn <= shown.to || filedOn > day) return setProblem(t('fin.vf.filedOnRange'));
    const figures = MANUAL.flatMap((rubric) => {
      const v = wholeEurosInput(manual[rubric] ?? '', fmt.locale);
      return v === null ? [] : [{ rubric, amount: v }];
    });
    if (five === 'invalid' || figures.some((f) => f.amount === 'invalid'))
      return setProblem(t('fin.vf.wholeEuros'));
    if (quietBlocks.some((b) => !quiet.includes(b.bankAccountId)))
      return setProblem(t('fin.vf.quietMissing'));
    setProblem(null);
    file.mutate(
      {
        body: {
          administrationId: admin.id,
          period: shown.period,
          filedOn,
          filedBy,
          fiveG: five,
          manual: figures as { rubric: VatManualRubric; amount: number }[],
          figuresKey: shown.figuresKey,
          ...(quiet.length > 0 ? { quietAccounts: quiet } : {}),
          // Said whenever there were some to tick, also when none was: the box then takes in only those.
          ...(corrections.length > 0
            ? { includedCorrectionPeriods: taken.filter((p) => corrections.some((c) => c.period === p)) }
            : {}),
        },
      },
      { onSuccess: onClose },
    );
  };
  return (
    <FinanceModal
      title={t('fin.vf.modalTitle', { period: fmt.period(shown.period) })}
      onClose={onClose}
      width="md"
    >
      <form
        onSubmit={submit}
        className={fin.modalBody}
        data-vat-mark-form=""
        data-vat-figures={shown.figuresKey}
        data-vat-changed={changed ? '' : undefined}
      >
        {changed ? (
          <Notice warn>
            <span data-vat-figures-changed="">{t('fin.vf.changed')}</span>
          </Notice>
        ) : null}
        <div className={cx(fin.form, fin.flush)}>
          <div className={fin.fld}>
            <label htmlFor="fin-vf-on">{t('fin.vf.filedOn')}</label>
            <input
              id="fin-vf-on"
              className={fin.inp}
              type="date"
              min={addDays(shown.to, 1)}
              max={day}
              value={filedOn}
              onChange={(e) => setFiledOn(e.target.value)}
            />
          </div>
          <div className={fin.fld}>
            <label htmlFor="fin-vf-5g">{t('fin.vf.fiveG')}</label>
            <input
              id="fin-vf-5g"
              className={cx(fin.inp, fin.inpNum)}
              inputMode="decimal"
              value={fiveG}
              onChange={(e) => {
                setFiveG(e.target.value);
                setTypedOwn(true);
              }}
            />
            {shown.fiveGWhole !== null ? (
              <div className={fin.hint} data-vat-five-g-books={shown.fiveGWhole}>
                {t('fin.vf.fiveGHint', { amount: fmt.whole(shown.fiveGWhole / 100) })}
              </div>
            ) : null}
            {suspense ? (
              <div className={fin.hint} data-vat-suspense={suspense}>
                {t('fin.vf.suspense', { amount: fmt.money(Math.abs(suspense), admin.baseCurrency) })}
              </div>
            ) : null}
          </div>
          {/* Not a field: a field's label style would undo the choice cards' own. */}
          <div className={fin.full}>
            <span className={fin.fldLabel}>{t('fin.vf.who')}</span>
            <ChoiceList label={t('fin.vf.who')} flush>
              {(['owner', 'accountant'] as const).map((who) => (
                <ChoiceOption
                  key={who}
                  name="fin-vf-who"
                  checked={filedBy === who}
                  onChoose={() => setFiledBy(who)}
                >
                  {t(who === 'owner' ? 'fin.vf.byOwner' : 'fin.vf.byAccountant')}
                </ChoiceOption>
              ))}
            </ChoiceList>
          </div>
          <div className={cx(fin.fld, fin.full)}>
            <span className={fin.fldLabel}>{t('fin.vf.manual')}</span>
            <div className={css.manual}>
              {MANUAL.map((rubric) => (
                <label key={rubric} className={css.manualBox}>
                  <span className={cx(fin.code, fin.codeInk)}>{rubric}</span>
                  <input
                    className={cx(fin.inp, fin.inpNum)}
                    inputMode="decimal"
                    aria-label={rubric}
                    value={manual[rubric] ?? ''}
                    onChange={(e) => setManual((m) => ({ ...m, [rubric]: e.target.value }))}
                  />
                </label>
              ))}
            </div>
            <div className={fin.hint}>{t('fin.vf.manualHint')}</div>
          </div>
          {quietBlocks.length > 0 ? (
            <fieldset className={cx(fin.fld, fin.full, fin.plainSet)} data-vat-quiet="">
              <legend className={fin.fldLabel}>{t('fin.vf.quietTitle')}</legend>
              {quietBlocks.map((b) => (
                <label key={b.bankAccountId} className={fin.checkLine}>
                  <input
                    type="checkbox"
                    data-vat-quiet-account={b.bankAccountId}
                    checked={quiet.includes(b.bankAccountId)}
                    onChange={(e) =>
                      setQuiet((ids) =>
                        e.target.checked
                          ? [...ids, b.bankAccountId]
                          : ids.filter((id) => id !== b.bankAccountId),
                      )
                    }
                  />
                  {b.gap === 'after' && b.after
                    ? t('fin.vf.quiet', { account: b.bankAccountName, day: fmt.dayShort(b.after) })
                    : t('fin.vf.quietNone', { account: b.bankAccountName })}
                </label>
              ))}
              <div className={fin.hint}>{t('fin.vf.quietHint')}</div>
            </fieldset>
          ) : null}
          {corrections.length > 0 ? (
            <fieldset className={cx(fin.fld, fin.full, fin.plainSet)} data-vat-take-in="">
              <legend className={fin.fldLabel}>{t('fin.vf.takeInTitle')}</legend>
              {corrections.map((c) => (
                <label key={c.period} className={fin.checkLine}>
                  <input
                    type="checkbox"
                    data-vat-take-in-period={c.period}
                    checked={taken.includes(c.period)}
                    onChange={(e) =>
                      setTaken((periods) =>
                        e.target.checked ? [...periods, c.period] : periods.filter((p) => p !== c.period),
                      )
                    }
                  />
                  {t(c.vat > 0 ? 'fin.vf.takeInMore' : 'fin.vf.takeInLess', {
                    period: fmt.period(c.period),
                    amount: fmt.money(Math.abs(c.vat), admin.baseCurrency),
                  })}
                </label>
              ))}
              <div className={fin.hint}>{t('fin.vf.takeInHint')}</div>
            </fieldset>
          ) : null}
        </div>
        <Notice>
          <span>{t('fin.vf.note')}</span>
        </Notice>
        {problem ? (
          <p className={fin.formError} data-vat-problem="">
            {problem}
          </p>
        ) : null}
        <Refusal error={file.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button
            type="submit"
            className={cx(fin.btn, fin.primary)}
            data-vat-confirm={changed ? 'new' : ''}
            disabled={file.isPending}
          >
            {changed ? t('fin.vf.showNew') : t('fin.vf.confirm')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}
