/**
 * Quick answer modal for a bank line (`finance.bankAnswers` + `finance.bankAnswer`, release C1):
 * shows the server-ordered quick answers, payment reference (when present), period/year/payroll pickers,
 * balance preview + statutory confirmation for the BV's current account, the cost answers' account (`CostAnswerPick`)
 * and missing/skipped role hints. From the payment rules minor: the money-in answers (`MoneyInPick`, and a supplier's
 * refund through the cost pick), the party's rule's or last answer first, “Also for new payments from {party}”, and a
 * party's group answered at once (`group`, `finance.bankAnswerGroup`).
 */
import { financeRefusal } from '@whombat/client/finance';
import { suggestedFirst } from '@whombat/client/finance/payments';
import { useFinanceBankAnswers, useFinanceChange } from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  BankAnswerChoice,
  FinanceBankAnswerBody,
  FinanceBankAnswerGroupDone,
  FinanceBankLine,
  FinanceSameWay,
  PayrollPart,
  PayrollPartOption,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  bankLineName,
  formatFiscalYearLabel,
  ruleAnswerAllowed,
  sameWayAnswerOf,
} from '@whombat/core/finance';
import {
  FINANCE_EENMANSZAAK_MINOR,
  FINANCE_PAYMENT_RULES_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { useAccountLabel } from './accountNames';
import css from './BankAnswerModal.module.css';
import { CostAnswerPick } from './CostAnswerPick';
import type { FinanceFormat } from './format';
import { lookReasonText, lookWordFormat, readyNoteText } from './lookWords';
import { CustomerPaidPick } from './MoneyInPick';
import { FinanceModal, fin, Notice, PlainSelect, Refusal, useRefusalWords } from './parts';
import { RememberRule } from './RememberRule';

type ExpandableAnswer =
  | 'vat'
  | 'vpb'
  | 'payroll'
  | 'current_account'
  | 'receipt_lost'
  | 'no_receipt_kind'
  | 'customer_paid'
  | 'supplier_refund';

/** Answers a rule never takes: a customer's payment needs its invoice's VAT, a refund the accountant's check. */
const NEVER_KEPT: ReadonlySet<string> = new Set(['customer_paid', 'supplier_refund']);
export function BankAnswerModal({
  burrow,
  bankLine,
  fmt,
  onClose,
  onAnswered,
  group,
  suggested,
  rememberAtFirst = false,
}: {
  burrow: string;
  bankLine: FinanceBankLine;
  fmt: FinanceFormat;
  onClose: () => void;
  /** After the answer went through, with its reply (which may offer the party's other payments the same answer). */
  onAnswered?: ((reply: { sameWay?: FinanceSameWay | undefined }) => void) | undefined;
  /**
   * The party's group (from the payment rules minor): the answer goes to this payment first, then to the others the
   * owner kept ticked, and `onDone` hears what was answered and what wasn't.
   */
  group?: { bankLineIds: readonly string[]; onDone: (done: FinanceBankAnswerGroupDone) => void } | undefined;
  /** The answer offered first: the party's rule's or last, or *No receipt for this kind* when an invoice is missing. */
  suggested?: { answer: BankAnswerChoice['answer'] } | null | undefined;
  /** “Also for new payments from {party}” as the screen that opened the menu had it (off by default). */
  rememberAtFirst?: boolean | undefined;
}) {
  const { t } = fmt;
  const tr = (key: string, values?: Record<string, string | number>) => t(key as never, values);
  const label = useAccountLabel();
  const wordFmt = lookWordFormat(fmt);
  const protocol = useSessionProtocol();
  const eenmanszaakOn = protocolAtLeast(protocol, FINANCE_EENMANSZAAK_MINOR);
  const rulesOn = protocolAtLeast(protocol, FINANCE_PAYMENT_RULES_MINOR);
  const read = useFinanceBankAnswers({ params: { burrow, bankLineId: bankLine.id } });
  const answer = useFinanceChange(burrow, api.finance.bankAnswer);
  const answerGroup = useFinanceChange(burrow, api.finance.bankAnswerGroup);
  const ruleAdd = useFinanceChange(burrow, api.finance.bankRuleAdd);
  const toast = useToast();
  const refusalWords = useRefusalWords();
  const [remember, setRemember] = useState(rememberAtFirst);
  const pending = answer.isPending || answerGroup.isPending || ruleAdd.isPending;
  const data = read.data;

  const [selected, setSelected] = useState<ExpandableAnswer | null>(null);
  const [vatPeriod, setVatPeriod] = useState<string | null>(null);
  const [vpbChoice, setVpbChoice] = useState<string | null>(null);
  const [vpbFrom, setVpbFrom] = useState('');
  const [vpbTo, setVpbTo] = useState('');
  const [payrollPart, setPayrollPart] = useState<PayrollPart | null>(null);
  const [payrollPeriod, setPayrollPeriod] = useState<string | null>(null);

  const party = bankLineName(bankLine) ?? t('fin.bank.unknownWho');
  const currency = data?.currency ?? bankLine.currency;
  const suspenseName = data?.officialFiler === 'accountant' ? 'for_accountant' : 'decide_later';

  // A party Whombat can tell apart (a name or an account) can have a rule; the box refuses one for a payment naming none.
  const canRemember = rulesOn && (bankLineName(bankLine) !== null || bankLine.counterpartyIban !== null);
  // Money in that needs its invoice or the accountant's check is never kept as a rule, so its open panel hides the tick.
  const rememberShown = canRemember && !(selected !== null && NEVER_KEPT.has(selected));
  const partyNamed = bankLineName(bankLine);
  const onRefused = (err: Error) => {
    if (financeRefusal(err)?.code === 'stale') void read.refetch();
  };

  const submit = (body: FinanceBankAnswerBody) => {
    if (pending) return;
    // Ticked, the answer is kept as the owner's rule when it can be one (not Decide later, not money in).
    const kept = remember && rememberShown ? sameWayAnswerOf(body) : null;
    const keeps = kept !== null && ruleAnswerAllowed(kept);
    const saidNo = () => {
      if (remember && rememberShown && !keeps) toast.show(t('fin.pr.notRemembered'));
    };
    const saved = () =>
      toast.show(partyNamed ? t('fin.pr.ruleSaved', { name: partyNamed }) : t('fin.pr.ruleSavedNoName'));
    if (group) {
      answerGroup.mutate(
        {
          params: { bankLineId: bankLine.id },
          body: { body, bankLineIds: [...group.bankLineIds], ...(keeps ? { remember: true } : {}) },
        },
        {
          onSuccess: (done) => {
            if (done.rule) saved();
            else saidNo();
            group.onDone(done);
            onClose();
          },
          onError: onRefused,
        },
      );
      return;
    }
    answer.mutate(
      { params: { bankLineId: bankLine.id }, body },
      {
        onSuccess: async (reply) => {
          if (keeps && kept) {
            try {
              await ruleAdd.mutateAsync({ body: { bankLineId: bankLine.id, answer: kept } });
              saved();
            } catch (err) {
              // The answer went through; only the rule wasn't kept.
              toast.show(refusalWords(err));
            }
          } else saidNo();
          onAnswered?.(reply);
          onClose();
        },
        onError: onRefused,
      },
    );
  };

  const missingRoleHint = (
    choice: Exclude<
      BankAnswerChoice,
      { answer: 'payroll' | 'receipt_lost' | 'no_receipt_kind' | 'customer_paid' | 'supplier_refund' }
    >,
  ): string | null => {
    if (choice.available || !choice.missingRole) return null;
    const role = tr(`fin.acc.role.${choice.missingRole}`);
    return tr(choice.skippedRole ? 'fin.ans.skippedRole' : 'fin.ans.missingRole', { role });
  };

  const payrollPartDisabledText = (part: PayrollPartOption): string | null => {
    if (part.canTap) return null;
    switch (part.disabledReason) {
      case 'no_account':
        return t('fin.ans.payroll.noAccount');
      case 'run_draft':
        return part.draftRunPeriod
          ? t('fin.ans.payroll.bookRunFirstPeriod', { period: fmt.period(part.draftRunPeriod) })
          : t('fin.ans.payroll.bookRunFirst');
      case 'no_run':
        return t('fin.ans.payroll.bookRunFirst');
      case 'exceeds_room': {
        const base =
          part.room > 0
            ? t('fin.ans.payroll.exceedsRoom', { room: fmt.money(part.room, currency) })
            : t('fin.ans.payroll.exceedsRoomOpening');
        const alt =
          suspenseName === 'for_accountant'
            ? t('fin.ans.payroll.useAccountant')
            : t('fin.ans.payroll.useDecideLater');
        return `${base} ${alt}`;
      }
      default:
        return t('fin.ans.payroll.bookRunFirst');
    }
  };

  const renderChoice = (choice: BankAnswerChoice) => {
    const expectedDraft = data?.currentDraft ?? null;
    const isExpanded = selected === choice.answer;

    if (
      choice.answer === 'own_transfer' ||
      choice.answer === 'money_to_you' ||
      choice.answer === 'money_from_you' ||
      choice.answer === 'for_accountant' ||
      choice.answer === 'decide_later'
    ) {
      const roleHint = missingRoleHint(choice);
      const hint = roleHint ?? tr(`fin.ans.${choice.answer}.hint`);
      const accountLabel =
        choice.available && choice.accountCode && choice.accountName
          ? label({ code: choice.accountCode, name: choice.accountName })
          : null;
      return (
        <div key={choice.answer} className={css.item} data-answer-choice={choice.answer}>
          <button
            type="button"
            className={css.itemBtn}
            disabled={!choice.available || pending}
            data-answer-pick={choice.answer}
            onClick={() => submit({ answer: choice.answer, expectedDraft })}
          >
            <span className={css.itemHead}>
              <b>{tr(`fin.ans.${choice.answer}`)}</b>
              {accountLabel ? <span className={css.badge}>{accountLabel}</span> : null}
            </span>
            <span className={roleHint ? css.warn : css.sub}>{hint}</span>
          </button>
        </div>
      );
    }

    if (choice.answer === 'customer_paid') {
      return (
        <CustomerPaidPick
          key="customer_paid"
          choice={choice}
          expanded={isExpanded}
          pending={pending}
          fmt={fmt}
          onToggle={() => setSelected(isExpanded ? null : 'customer_paid')}
          onSubmit={(vatRate) => submit({ answer: 'customer_paid', vatRate, expectedDraft })}
        />
      );
    }

    if (
      choice.answer === 'receipt_lost' ||
      choice.answer === 'no_receipt_kind' ||
      choice.answer === 'supplier_refund'
    ) {
      const costAnswer = choice.answer;
      return (
        <CostAnswerPick
          key={costAnswer}
          choice={choice}
          expanded={isExpanded}
          pending={pending}
          fmt={fmt}
          onToggle={() => setSelected(isExpanded ? null : costAnswer)}
          onSubmit={(accountCode) => submit({ answer: costAnswer, accountCode, expectedDraft })}
        />
      );
    }

    if (choice.answer === 'vat') {
      const roleHint = missingRoleHint(choice);
      const picked = vatPeriod ?? choice.defaultPeriod;
      const options = choice.periods.map((p) => ({ value: p, label: fmt.period(p) }));
      return (
        <div key="vat" className={cx(css.item, isExpanded && css.itemActive)} data-answer-choice="vat">
          <button
            type="button"
            className={css.itemBtn}
            disabled={!choice.available || pending}
            aria-expanded={isExpanded}
            data-answer-pick="vat"
            onClick={() => {
              setSelected(isExpanded ? null : 'vat');
              if (!vatPeriod) setVatPeriod(choice.defaultPeriod);
            }}
          >
            <span className={css.itemHead}>
              <b>{t('fin.ans.vat')}</b>
              {choice.matched5g ? <span className={css.badge}>{t('fin.ans.vat.matches5g')}</span> : null}
            </span>
            <span className={roleHint ? css.warn : css.sub}>{roleHint ?? t('fin.ans.taxWarning')}</span>
          </button>
          {isExpanded && choice.available ? (
            <div className={css.panel} data-answer-panel="vat">
              <div className={fin.fld}>
                <label htmlFor="fin-ans-vat-period">{t('fin.ans.vat.period')}</label>
                <PlainSelect
                  label={t('fin.ans.vat.period')}
                  value={picked}
                  onChange={setVatPeriod}
                  options={options}
                />
              </div>
              <div className={css.panelFoot}>
                <button
                  type="button"
                  className={cx(fin.btn, fin.small, fin.primary)}
                  disabled={pending || !picked}
                  data-answer-submit="vat"
                  onClick={() => submit({ answer: 'vat', vatPeriod: picked, expectedDraft })}
                >
                  {t('fin.ans.submit')}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      );
    }

    if (choice.answer === 'vpb') {
      const roleHint = missingRoleHint(choice);
      const pick = vpbYearPick(choice, vpbChoice);
      const pickedKey = pick.pickedKey;
      const isCustom = pickedKey === 'custom';
      const options = [
        ...pick.options.map((o) => ({ value: o.value, label: formatFiscalYearLabel(o.year) })),
        { value: 'custom', label: t('fin.ans.vpb.custom') },
      ];
      const chosenFy = isCustom
        ? vpbFrom && vpbTo && vpbFrom <= vpbTo
          ? { from: vpbFrom, to: vpbTo }
          : null
        : pick.chosen;
      return (
        <div key="vpb" className={cx(css.item, isExpanded && css.itemActive)} data-answer-choice="vpb">
          <button
            type="button"
            className={css.itemBtn}
            disabled={!choice.available || pending}
            aria-expanded={isExpanded}
            data-answer-pick="vpb"
            onClick={() => {
              setSelected(isExpanded ? null : 'vpb');
              if (!vpbChoice) {
                setVpbChoice(fiscalYearKey(choice.defaultFiscalYear));
                setVpbFrom(choice.defaultFiscalYear.from);
                setVpbTo(choice.defaultFiscalYear.to);
              }
            }}
          >
            <span className={css.itemHead}>
              <b>{t('fin.ans.vpb')}</b>
            </span>
            <span className={roleHint ? css.warn : css.sub}>{roleHint ?? t('fin.ans.taxWarning')}</span>
          </button>
          {isExpanded && choice.available ? (
            <div className={css.panel} data-answer-panel="vpb">
              <p className={css.confirmText}>{t('fin.ans.vpbWarning')}</p>
              {data?.isTaxOffice ? (
                <p className={css.confirmText}>{t('fin.ans.taxOfficeAssessmentHint')}</p>
              ) : null}
              <div className={fin.fld}>
                <label htmlFor="fin-ans-vpb-year">{t('fin.ans.vpb.year')}</label>
                <PlainSelect
                  label={t('fin.ans.vpb.year')}
                  value={pickedKey}
                  onChange={setVpbChoice}
                  options={options}
                />
              </div>
              {isCustom ? (
                <div className={css.dateRow}>
                  <div className={fin.fld}>
                    <label htmlFor="fin-ans-vpb-from">{t('fin.ans.vpb.from')}</label>
                    <input
                      id="fin-ans-vpb-from"
                      type="date"
                      className={fin.inp}
                      value={vpbFrom}
                      onChange={(e) => setVpbFrom(e.target.value)}
                    />
                  </div>
                  <div className={fin.fld}>
                    <label htmlFor="fin-ans-vpb-to">{t('fin.ans.vpb.to')}</label>
                    <input
                      id="fin-ans-vpb-to"
                      type="date"
                      className={fin.inp}
                      value={vpbTo}
                      onChange={(e) => setVpbTo(e.target.value)}
                    />
                  </div>
                </div>
              ) : null}
              <div className={css.panelFoot}>
                <button
                  type="button"
                  className={cx(fin.btn, fin.small, fin.primary)}
                  disabled={pending || !chosenFy}
                  data-answer-submit="vpb"
                  onClick={() => chosenFy && submit({ answer: 'vpb', fiscalYear: chosenFy, expectedDraft })}
                >
                  {t('fin.ans.submit')}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      );
    }

    if (choice.answer === 'payroll') {
      const activePartKey = payrollPart ?? choice.defaultPart;
      const activePart = choice.parts.find((p) => p.part === activePartKey) ?? choice.parts[0];
      const activePeriod =
        payrollPeriod && activePart?.periods.includes(payrollPeriod)
          ? payrollPeriod
          : (activePart?.defaultPeriod ?? '');
      const hasMatched = choice.parts.some((p) => p.matched);
      const summarySub = !choice.available && activePart ? payrollPartDisabledText(activePart) : null;
      return (
        <div
          key="payroll"
          className={cx(css.item, isExpanded && css.itemActive)}
          data-answer-choice="payroll"
        >
          <button
            type="button"
            className={css.itemBtn}
            disabled={pending}
            aria-expanded={isExpanded}
            data-answer-pick="payroll"
            onClick={() => {
              setSelected(isExpanded ? null : 'payroll');
              if (!payrollPart) {
                setPayrollPart(choice.defaultPart);
                const def = choice.parts.find((p) => p.part === choice.defaultPart);
                if (def) setPayrollPeriod(def.defaultPeriod);
              }
            }}
          >
            <span className={css.itemHead}>
              <b>{t('fin.ans.payroll')}</b>
              {hasMatched ? <span className={css.badge}>{t('fin.ans.payroll.matchesRoom')}</span> : null}
            </span>
            {eenmanszaakOn && data?.formKind === 'eenmanszaak' ? (
              <span className={css.sub} data-payroll-eenmanszaak-note="">
                {t('fin.ans.payroll.eenmanszaakNote')}
              </span>
            ) : !summarySub ? (
              <span className={css.sub}>{t('fin.ans.payroll.part')}</span>
            ) : null}
            {summarySub ? <span className={css.warn}>{summarySub}</span> : null}
          </button>
          {isExpanded ? (
            <div className={css.panel} data-answer-panel="payroll">
              {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not form fields */}
              <div className={css.parts} role="group" aria-label={t('fin.ans.payroll.part')}>
                {choice.parts.map((part) => {
                  const disabledMsg = payrollPartDisabledText(part);
                  const chosen = activePart?.part === part.part;
                  return (
                    <button
                      key={part.part}
                      type="button"
                      className={css.partBtn}
                      aria-pressed={chosen && part.canTap}
                      disabled={!part.canTap || pending}
                      data-payroll-part={part.part}
                      onClick={() => {
                        setPayrollPart(part.part);
                        setPayrollPeriod(part.defaultPeriod);
                      }}
                    >
                      <span className={css.itemHead}>
                        <b>{tr(`fin.ans.payroll.${part.part}`)}</b>
                        {part.matched ? (
                          <span className={css.badge}>{t('fin.ans.payroll.matchesRoom')}</span>
                        ) : part.accountCode && part.accountName ? (
                          <span className={css.badge}>
                            {label({ code: part.accountCode, name: part.accountName })}
                          </span>
                        ) : null}
                      </span>
                      {disabledMsg ? <span className={css.warn}>{disabledMsg}</span> : null}
                    </button>
                  );
                })}
              </div>
              {activePart?.canTap ? (
                <>
                  <div className={fin.fld}>
                    <label htmlFor="fin-ans-payroll-period">{t('fin.ans.payroll.period')}</label>
                    <PlainSelect
                      label={t('fin.ans.payroll.period')}
                      value={activePeriod}
                      onChange={setPayrollPeriod}
                      options={activePart.periods.map((p) => ({ value: p, label: fmt.period(p) }))}
                    />
                  </div>
                  <div className={css.panelFoot}>
                    <button
                      type="button"
                      className={cx(fin.btn, fin.small, fin.primary)}
                      disabled={pending || !activePeriod}
                      data-answer-submit="payroll"
                      onClick={() =>
                        submit({
                          answer: 'payroll',
                          part: activePart.part,
                          period: activePeriod,
                          expectedDraft,
                        })
                      }
                    >
                      {t('fin.ans.submit')}
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      );
    }

    // `current_account`
    const roleHint = missingRoleHint(choice);
    const balanceLine =
      choice.balanceBefore !== null && choice.balanceAfter !== null
        ? readyNoteText(
            {
              code: 'current_account_balance',
              before: choice.balanceBefore,
              after: choice.balanceAfter,
              currency,
              interestNote: choice.interestNote,
            },
            tr,
            wordFmt,
          )
        : null;
    return (
      <div
        key="current_account"
        className={cx(css.item, isExpanded && css.itemActive)}
        data-answer-choice="current_account"
      >
        <button
          type="button"
          className={css.itemBtn}
          disabled={!choice.available || pending}
          aria-expanded={isExpanded}
          data-answer-pick="current_account"
          onClick={() => setSelected(isExpanded ? null : 'current_account')}
        >
          <span className={css.itemHead}>
            <b>
              {t('fin.ans.current_account', {
                business: data?.administrationName ?? t('fin.ans.myBusiness'),
              })}
            </b>
          </span>
          <span className={roleHint ? css.warn : css.sub}>
            {roleHint ??
              (data?.isTaxOffice
                ? t('fin.ans.current_account.taxHint')
                : (balanceLine ?? t('fin.ans.current_account.balanceLabel')))}
          </span>
        </button>
        {isExpanded && choice.available ? (
          <div className={css.panel} data-answer-panel="current_account">
            {balanceLine ? (
              <div className={css.balanceBox} data-current-account-preview="">
                <b>{t('fin.ans.current_account.balanceLabel')}</b>
                <span className={css.sub}>{balanceLine}</span>
              </div>
            ) : null}
            {choice.limitWarning !== null ? (
              <p className={css.warn} data-current-account-limit="">
                {lookReasonText(
                  {
                    code: 'current_account_limit',
                    limit: choice.limitWarning,
                    balanceAfter: choice.balanceAfter ?? 0,
                    currency,
                  },
                  tr,
                  wordFmt,
                )}
              </p>
            ) : null}
            {data?.isTaxOffice ? (
              <p className={css.confirmText}>{t('fin.ans.taxOfficeAssessmentHint')}</p>
            ) : null}
            <p className={css.confirmText} data-current-account-confirm="">
              {t('fin.ans.current_account.confirm')}
            </p>
            <div className={css.panelFoot}>
              <button
                type="button"
                className={cx(fin.btn, fin.small, fin.primary)}
                disabled={pending}
                data-answer-submit="current_account"
                onClick={() => submit({ answer: 'current_account', expectedDraft })}
              >
                {t('fin.ans.confirmCurrentAccount')}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  const choices = data ? suggestedFirst(data.choices, suggested ?? null) : [];

  const otherBusinessOmittedOwnTransfer =
    data !== undefined &&
    !data.isOwnAccount &&
    !data.paidByOtherQuestionId &&
    !data.choices.some((c) => c.answer === 'own_transfer');

  return (
    <FinanceModal title={t('fin.ans.title')} onClose={onClose} width="md">
      <div className={fin.paysSummary} data-answer-summary="">
        <div className={fin.paysSummaryMain}>
          <b>{`${fmt.dayShort(bankLine.bookingDate)} · ${party}`}</b>
          {bankLine.description ? <small>{bankLine.description.slice(0, 120)}</small> : null}
          {data?.paymentReference ? (
            <div className={css.ref} data-answer-ref={data.paymentReference}>
              {t('fin.ans.refLabel', { ref: data.paymentReference })}
            </div>
          ) : null}
          {data?.reference ? (
            <div className={css.ref} data-answer-ref-reads={data.reference.tax}>
              {t('fin.ans.refReads', {
                what: [
                  t(`fin.ans.refTax.${data.reference.tax}`),
                  data.reference.period ? fmt.period(data.reference.period) : data.reference.year,
                ]
                  .filter((w) => w !== null && w !== '')
                  .join(' · '),
              })}
            </div>
          ) : null}
        </div>
        <span className={fin.paysSummaryAmt}>{fmt.money(bankLine.amount, bankLine.currency)}</span>
      </div>

      {data && (data.hasUnbookedDocument || data.formKind === null || otherBusinessOmittedOwnTransfer) ? (
        <div className={css.notes}>
          {data.hasUnbookedDocument ? (
            <Notice warn>
              <span data-answer-unbooked-doc="">{t('fin.ans.unbookedDocNote')}</span>
            </Notice>
          ) : null}
          {data.formKind === null ? (
            <Notice>
              <span data-answer-unconfirmed-form="">{t('fin.ans.unconfirmedFormNote')}</span>
            </Notice>
          ) : null}
          {otherBusinessOmittedOwnTransfer ? (
            <Notice>
              <span data-answer-other-biz="">
                {t(
                  suspenseName === 'for_accountant'
                    ? 'fin.ans.otherBusinessNote'
                    : 'fin.ans.otherBusinessNoteDecide',
                )}
              </span>
            </Notice>
          ) : null}
        </div>
      ) : null}

      <Refusal error={answer.error ?? answerGroup.error ?? read.error} />

      {read.isPending && !data ? (
        <p className={fin.paysEmpty} role="status">
          {t('fin.ans.loading')}
        </p>
      ) : data && choices.length === 0 ? (
        <p className={fin.paysEmpty} role="status" data-answer-empty="">
          {t('fin.ans.empty')}
        </p>
      ) : data ? (
        <div className={css.list} data-answer-list="">
          {choices.map(renderChoice)}
        </div>
      ) : null}

      {rememberShown && choices.length > 0 ? (
        <RememberRule
          name={partyNamed}
          checked={remember}
          disabled={pending}
          inModal
          fmt={fmt}
          onChange={setRemember}
        />
      ) : null}

      <div className={fin.modalActions}>
        <button type="button" className={fin.btn} onClick={onClose}>
          {t('fin.close')}
        </button>
      </div>
    </FinanceModal>
  );
}

type FiscalYear = { from: string; to: string };
const fiscalYearKey = (fy: FiscalYear) => `${fy.from}|${fy.to}`;

/**
 * The corporate tax years the picker offers and the one it shows and sends: the year a payment reference names is
 * always among them (an older box can leave it out), so the picker never shows one year while sending another.
 * `picked` is the owner's choice (null: the default, `custom`: their own dates).
 */
export function vpbYearPick(
  choice: { defaultFiscalYear: FiscalYear; fiscalYears: readonly FiscalYear[] },
  picked: string | null,
): { options: { value: string; year: FiscalYear }[]; pickedKey: string; chosen: FiscalYear | null } {
  const fallback = choice.defaultFiscalYear;
  const years = choice.fiscalYears.some((fy) => fiscalYearKey(fy) === fiscalYearKey(fallback))
    ? [...choice.fiscalYears]
    : [fallback, ...choice.fiscalYears].sort((a, b) => (a.from < b.from ? 1 : a.from > b.from ? -1 : 0));
  const options = years.map((year) => ({ value: fiscalYearKey(year), year }));
  const pickedKey =
    picked === 'custom' || options.some((o) => o.value === picked)
      ? (picked as string)
      : fiscalYearKey(fallback);
  const chosen =
    pickedKey === 'custom' ? null : (years.find((y) => fiscalYearKey(y) === pickedKey) ?? fallback);
  return { options, pickedKey, chosen };
}
