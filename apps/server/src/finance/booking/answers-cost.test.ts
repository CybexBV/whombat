import { BankAnswerChoice, COST_ANSWER_ACCOUNTS_MAX } from '@whombat/core';
import { type CostAnswerChartAccount, costAnswerAccounts } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { costAnswerChoice } from './answers-cost';

const account = (code: string, type: CostAnswerChartAccount['type'] = 'expense'): CostAnswerChartAccount => ({
  code,
  name: `Costs ${code}`,
  type,
  role: null,
  activeFrom: null,
  activeUntil: null,
});

/** A chart with `costs` cost accounts, numbered from 40000, and a balance account the picker never offers. */
const chartOf = (costs: number) => [
  account('0100', 'asset'),
  ...Array.from({ length: costs }, (_, i) => account(String(40000 + i))),
];

describe('a cost answer’s accounts', () => {
  it('offers every cost account of a large chart, the preferred one past the 300th among them', () => {
    const accounts = costAnswerAccounts(chartOf(320), '2026-09-01');
    const preferred = accounts.find((a) => a.code === '40310') ?? null;
    const choice = BankAnswerChoice.parse(costAnswerChoice('receipt_lost', { accounts, preferred }));
    if (choice.answer !== 'receipt_lost') throw new Error('another answer');
    expect(choice.accounts).toHaveLength(320);
    expect(choice.accountCode).toBe('40310');
    expect(choice.accounts.map((a) => a.code)).toContain('40310');
    expect(choice.accounts.map((a) => a.code)).not.toContain('0100');
  });

  it('keeps the preferred account among the options past the most a choice carries', () => {
    const accounts = costAnswerAccounts(chartOf(COST_ANSWER_ACCOUNTS_MAX + 10), '2026-09-01');
    const preferred = accounts[accounts.length - 1] ?? null;
    const choice = BankAnswerChoice.parse(costAnswerChoice('no_receipt_kind', { accounts, preferred }));
    if (choice.answer !== 'no_receipt_kind') throw new Error('another answer');
    expect(choice.accounts).toHaveLength(COST_ANSWER_ACCOUNTS_MAX);
    expect(choice.accountCode).toBe(preferred?.code);
    expect(choice.accounts.map((a) => a.code)).toContain(preferred?.code);
  });
});
