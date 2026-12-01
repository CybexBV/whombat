import { describe, expect, it } from 'vitest';
import { AccountCode, AccountRole } from '../domain/finance.js';
import { chartTemplate, MULTI_ROLES, missingRoles, templateAccountsToAdd } from './chart-template.js';

describe('the Dutch small-business chart', () => {
  const chart = chartTemplate('nl_small_business');

  it('has unique, valid codes in order, and every role once', () => {
    const codes = chart.map((a) => a.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect([...codes].sort()).toEqual(codes);
    for (const code of codes) expect(AccountCode.safeParse(code).success, code).toBe(true);
    for (const role of AccountRole.options) expect(chart.filter((a) => a.role === role).length, role).toBe(1);
    expect(missingRoles(chart)).toEqual([]);
    // The reference chart's codes are the owner's to set.
    expect(chart.every((a) => !('rgsCode' in a))).toBe(true);
  });

  it('adds only what a chart doesn’t have, keeps roles with their accounts, and adds nothing twice', () => {
    const existing = [
      { code: '1100', role: 'bank' as const },
      { code: '1610', role: 'payables' as const },
    ];
    const added = templateAccountsToAdd(existing, chart);
    expect(added.find((a) => a.code === '1100')).toBeUndefined();
    // The template's payables account comes in without the role another account plays.
    expect(added.find((a) => a.code === '1600')?.role).toBeNull();
    expect(added.find((a) => a.code === '1300')?.role).toBe('receivables');
    const all = [...existing, ...added];
    expect(templateAccountsToAdd(all, chart)).toEqual([]);
    expect(MULTI_ROLES.has('bank')).toBe(true);
  });

  it('names the roles a chart lacks', () => {
    expect(missingRoles([{ role: 'bank' }, { role: null }])).toContain('payables');
    expect(missingRoles([{ role: 'bank' }])).not.toContain('bank');
  });
});
