/**
 * Settings → Finance → “What Whombat does by itself” (from the payment rules minor; Whombat finance.md, “Payment groups
 * and rules”): each of the owner's rules, the party and the answer it gives, how many payments it booked and when last,
 * and *Stop*. Stopping only stops: what the rule booked stays booked, and the party's new payments ask again. A rule is
 * made only by the owner's own tick on an answer; the list says how, and *See what they booked* opens the bookings with
 * *Undo* per payment.
 */
import { useFinanceBankRules, useFinanceChange } from '@whombat/client/finance/react';
import type { FinanceAdministration, FinanceBankRule } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { useAccountLabel } from './accountNames';
import type { FinanceFormat } from './format';
import { RuleBookedModal, usePaymentRulesOn } from './PaymentGroups';
import css from './PaymentGroups.module.css';
import { fin, Refusal } from './parts';
import { answerName, partyName, paymentWords } from './paymentRulesModel';

const f = api.finance;

/** How far back *See what they booked* looks: the box's own default for the quiet line on To do. */
const BOOKED_DAYS = 30;

export function BankRulesSection({
  burrow,
  admins,
  fmt,
}: {
  burrow: string;
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const on = usePaymentRulesOn();
  if (!on) return null;
  return <Rules burrow={burrow} admins={admins} fmt={fmt} />;
}

function Rules({
  burrow,
  admins,
  fmt,
}: {
  burrow: string;
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const w = paymentWords(fmt, useAccountLabel());
  const toast = useToast();
  const read = useFinanceBankRules({ params: { burrow }, query: {} });
  const stop = useFinanceChange(burrow, f.bankRuleStop);
  const [booked, setBooked] = useState(false);
  // Active first, then the stopped ones, each newest first.
  const rules = [...(read.data?.rules ?? [])].sort(
    (a, b) => Number(a.stoppedAt !== null) - Number(b.stoppedAt !== null) || b.madeAt.localeCompare(a.madeAt),
  );
  const used = rules.some((r) => r.uses > 0);
  const business = (r: FinanceBankRule) =>
    admins.length > 1 ? (admins.find((a) => a.id === r.administrationId)?.name ?? null) : null;
  const stopIt = (r: FinanceBankRule) =>
    stop.mutate(
      { params: { ruleId: r.id } },
      { onSuccess: () => toast.show(t('fin.pr.stopDone', { name: partyName(r.name, w.t) })) },
    );
  return (
    <div className={fin.sgroup} data-bank-rules="">
      <h2>{t('fin.pr.setTitle')}</h2>
      <p>{t('fin.pr.setLine')}</p>
      <section className={fin.card}>
        {rules.length === 0 ? (
          <div className={cx(fin.row, fin.first)}>
            <span className={fin.tx}>
              <small data-bank-rules-empty="">{t('fin.pr.setEmpty')}</small>
            </span>
          </div>
        ) : (
          rules.map((r, i) => (
            <div
              key={r.id}
              className={cx(fin.row, i === 0 && fin.first, r.stoppedAt && css.stopped)}
              data-bank-rule={r.id}
              data-rule-state={r.stoppedAt ? 'stopped' : 'on'}
            >
              <span className={fin.tx}>
                <b>{`${partyName(r.name, w.t)} · ${answerName(
                  r.answer,
                  r.accountName,
                  w.t,
                  w.accountName,
                  admins.find((a) => a.id === r.administrationId)?.name,
                )}`}</b>
                <small>
                  {[
                    business(r),
                    t(r.direction === 'out' ? 'fin.pr.out' : 'fin.pr.in'),
                    r.stoppedAt
                      ? t('fin.pr.stopped', { day: fmt.dayShort(r.stoppedAt) })
                      : r.uses > 0 && r.lastUsedAt
                        ? tp('fin.pr.uses', r.uses, { day: fmt.dayShort(r.lastUsedAt) })
                        : t('fin.pr.unused'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              {r.stoppedAt ? null : (
                <span className={fin.fg}>
                  <button
                    type="button"
                    className={cx(fin.btn, fin.small)}
                    disabled={stop.isPending}
                    data-rule-stop={r.id}
                    onClick={() => stopIt(r)}
                  >
                    {t('fin.pr.stop')}
                  </button>
                </span>
              )}
            </div>
          ))
        )}
        {used ? (
          <div className={fin.row}>
            <button
              type="button"
              className={fin.linkish}
              data-rule-booked-open=""
              onClick={() => setBooked(true)}
            >
              {t('fin.pr.seeBooked')}
            </button>
          </div>
        ) : null}
      </section>
      <Refusal error={stop.error ?? read.error} />
      {booked ? (
        <RuleBookedModal
          burrow={burrow}
          since={daysAgo(BOOKED_DAYS)}
          fmt={fmt}
          onClose={() => setBooked(false)}
        />
      ) : null}
    </div>
  );
}

/** The browser's day `n` days ago, `YYYY-MM-DD`. */
function daysAgo(n: number, now = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
