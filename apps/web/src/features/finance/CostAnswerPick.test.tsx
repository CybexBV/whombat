/**
 * The cost answers' account picker (session minor 66): its label names the list, it starts at the account the box
 * preselects and follows a new preselection after a refetch until the owner picks one, and it sends what is shown.
 * Facts (values, ids, calls), not sentences.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BankAnswerChoice } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import { CostAnswerPick } from './CostAnswerPick';
import { useFinanceFormat } from './format';

type CostChoice = Extract<BankAnswerChoice, { answer: 'receipt_lost' | 'no_receipt_kind' }>;

const ACCOUNTS = [
  { code: '4200', name: 'Kantoorbenodigdheden' },
  { code: '4310', name: 'Brandstof' },
];

function Pick({ choice, onSubmit }: { choice: CostChoice; onSubmit: (code: string) => void }) {
  const fmt = useFinanceFormat();
  return (
    <CostAnswerPick
      choice={choice}
      expanded
      pending={false}
      fmt={fmt}
      onToggle={() => {}}
      onSubmit={onSubmit}
    />
  );
}

const shown = (choice: CostChoice, onSubmit: (code: string) => void) => (
  <WebI18nProvider>
    <Pick choice={choice} onSubmit={onSubmit} />
  </WebI18nProvider>
);

const select = () => screen.getByRole('combobox') as HTMLSelectElement;
const submit = () => document.querySelector('[data-answer-submit]') as HTMLButtonElement;

describe('the cost answers’ account picker', () => {
  it('labels the list itself, and takes the box’s new preselection after a refetch', async () => {
    const onSubmit = vi.fn();
    const first: CostChoice = {
      answer: 'receipt_lost',
      available: true,
      accountCode: '4200',
      accountName: 'Kantoorbenodigdheden',
      accounts: ACCOUNTS,
    };
    const { rerender } = render(shown(first, onSubmit));
    expect(select().id).not.toBe('');
    expect(document.querySelector(`label[for="${select().id}"]`)).not.toBeNull();
    expect(select().value).toBe('4200');

    rerender(shown({ ...first, accountCode: '4310', accountName: 'Brandstof' }, onSubmit));
    expect(select().value).toBe('4310');
    await userEvent.click(submit());
    expect(onSubmit).toHaveBeenCalledWith('4310');
  });

  it('waits for a pick without a preselection, and keeps the owner’s pick through a refetch', async () => {
    const onSubmit = vi.fn();
    const none: CostChoice = {
      answer: 'no_receipt_kind',
      available: true,
      accountCode: null,
      accountName: null,
      accounts: ACCOUNTS,
    };
    const { rerender } = render(shown(none, onSubmit));
    expect(select().value).toBe('');
    expect(submit().disabled).toBe(true);

    await userEvent.selectOptions(select(), '4310');
    rerender(shown({ ...none, accountCode: '4200', accountName: 'Kantoorbenodigdheden' }, onSubmit));
    expect(select().value).toBe('4310');
    await userEvent.click(submit());
    expect(onSubmit).toHaveBeenCalledWith('4310');
  });
});
