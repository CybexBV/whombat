/**
 * Finance → Bank's account card (Whombat finance.md): a gap after a statement is said between the two days, and after
 * an earlier statement of the same day (the box weighs one by the bank's times) as missing earlier that day.
 */
import { waitFor } from '@testing-library/react';
import type { FinanceBankStatement } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;

pinMockDate();

/** The fixture world's statements, each changed by `change`. */
function statementsAnswer(services: AppServices, change: (s: FinanceBankStatement) => FinanceBankStatement) {
  const call = services.client.session.call.bind(services.client.session);
  vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
    const out = await call(ep, input, options);
    if (ep.id !== f.bankStatements.id || out.status !== 200) return out;
    const body = out.body as { statements: FinanceBankStatement[] };
    return { ...out, body: { ...body, statements: body.statements.map(change) } };
  });
}

async function gapShown(change: (s: FinanceBankStatement) => FinanceBankStatement): Promise<string> {
  const services = fixtureServices({ finance: 'seeded' });
  statementsAnswer(services, change);
  renderApp('/finance/bank', services);
  await waitFor(() => expect(document.querySelector('[data-bank-gap]')).toBeTruthy());
  return document.querySelector('[data-bank-gap]')?.textContent ?? '';
}

describe('a bank account’s card with a gap before its last statement', () => {
  it('says the gap between the two days when the statement before ends on an earlier day', async () => {
    const text = await gapShown((s) => ({
      ...s,
      fromDate: '2026-01-05',
      toDate: '2026-01-05',
      gap: { amount: -10_00, after: '2026-01-04' },
    }));
    expect(text).toContain('10.00');
    expect(text).toContain('4 Jan');
    expect(text).toContain('5 Jan');
  });

  it('says it is missing earlier that day when the statement before is of the same day', async () => {
    const text = await gapShown((s) => ({
      ...s,
      fromDate: '2026-01-05',
      toDate: '2026-01-05',
      gap: { amount: -10_00, after: '2026-01-05' },
    }));
    expect(text).toContain('10.00');
    expect(text).toContain('5 Jan');
    expect(text).toContain('Earlier on');
  });
});
