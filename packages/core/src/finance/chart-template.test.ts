import { describe, expect, it } from 'vitest';
import { AccountCode, AccountRole } from '../domain/finance.js';
import {
  CHART_TEMPLATE_IDS,
  chartTemplate,
  FORM_SPECIFIC_ROLES,
  MULTI_ROLES,
  missingRoles,
  nextFreeCodeAfter,
  ROLES_ON_FIRST_USE,
  roleFitsAccountType,
  rolesFor,
  stripRolesFor,
  templateAccountsToAdd,
  templateForForm,
} from './chart-template.js';

describe('the Dutch chart templates (BV and eenmanszaak)', () => {
  const chart = chartTemplate('nl_small_business');
  const ezChart = chartTemplate('nl_eenmanszaak');

  it('has unique, valid codes in order, and every BV role once (including 1190 transit, 1540 vat_settlement, 1800 vpb_payable)', () => {
    expect([...CHART_TEMPLATE_IDS]).toEqual(['nl_small_business', 'nl_eenmanszaak']);
    const codes = chart.map((a) => a.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect([...codes].sort()).toEqual(codes);
    for (const code of codes) expect(AccountCode.safeParse(code).success, code).toBe(true);
    for (const role of rolesFor('bv'))
      expect(chart.filter((a) => a.role === role).length, role).toBe(ROLES_ON_FIRST_USE.has(role) ? 0 : 1);
    expect(chart.find((a) => a.code === '1190')?.role).toBe('transit');
    expect(chart.find((a) => a.code === '1540')?.role).toBe('vat_settlement');
    expect(chart.find((a) => a.code === '1800')?.role).toBe('vpb_payable');
    expect(missingRoles(chart, 'bv')).toEqual([]);
    expect(missingRoles(chart, 'eenmanszaak')).toEqual(['private_withdrawals', 'private_deposits']);
    expect(missingRoles(chart, 'other')).toEqual([]);
    expect(missingRoles(chart, null)).toEqual([]);
    // The reference chart's codes are the owner's to set.
    expect(chart.every((a) => !('rgsCode' in a))).toBe(true);
  });

  it('builds nl_eenmanszaak without BV accounts, with 0550 Eigen vermogen, 0560/0570 private equity and payroll roles kept', () => {
    const codes = ezChart.map((a) => a.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect([...codes].sort()).toEqual(codes);
    for (const code of codes) expect(AccountCode.safeParse(code).success, code).toBe(true);
    for (const dropped of ['0500', '0700', '1800', '9000']) {
      expect(
        ezChart.find((a) => a.code === dropped),
        dropped,
      ).toBeUndefined();
    }
    expect(ezChart.find((a) => a.code === '0550')).toEqual({
      code: '0550',
      name: 'Eigen vermogen',
      type: 'equity',
      role: 'retained_earnings',
      defaultVatCode: null,
    });
    expect(ezChart.find((a) => a.code === '0560')).toEqual({
      code: '0560',
      name: 'Privé-opnamen',
      type: 'equity',
      role: 'private_withdrawals',
      defaultVatCode: null,
    });
    expect(ezChart.find((a) => a.code === '0570')).toEqual({
      code: '0570',
      name: 'Privé-stortingen',
      type: 'equity',
      role: 'private_deposits',
      defaultVatCode: null,
    });
    // Payroll roles stay in nl_eenmanszaak for payroll imports.
    expect(ezChart.find((a) => a.code === '1750')?.role).toBe('payroll_payable');
    expect(ezChart.find((a) => a.code === '1760')?.role).toBe('wage_tax_payable');
    expect(ezChart.find((a) => a.code === '1770')?.role).toBe('pension_payable');
    expect(ezChart.find((a) => a.code === '4000')?.role).toBe('wages');
    expect(ezChart.find((a) => a.code === '4010')?.role).toBe('employer_charges');
    expect(ezChart.find((a) => a.code === '4020')?.role).toBe('pension_costs');
    for (const role of rolesFor('eenmanszaak')) {
      expect(ezChart.filter((a) => a.role === role).length, role).toBe(ROLES_ON_FIRST_USE.has(role) ? 0 : 1);
    }
    expect(missingRoles(ezChart, 'eenmanszaak')).toEqual([]);
    expect(missingRoles(ezChart, null)).toEqual([]);
    // Applying nl_eenmanszaak onto a BV chart adds only 0560 and 0570 (codes free in the BV chart).
    const addedOntoBv = templateAccountsToAdd(chart, ezChart, new Set(rolesFor('eenmanszaak')));
    expect(addedOntoBv.map((a) => a.code)).toEqual(['0560', '0570']);
    expect(addedOntoBv.map((a) => a.role)).toEqual(['private_withdrawals', 'private_deposits']);
  });

  it('adds only what a chart doesn’t have, keeps roles with their accounts, filters disallowed roles, and adds nothing twice', () => {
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

    // Stripping roles outside an eenmanszaak's rolesFor keeps the accounts but drops vpb_payable and current_account.
    const ezAdded = templateAccountsToAdd([], chart, new Set(rolesFor('eenmanszaak')));
    expect(ezAdded.find((a) => a.code === '1190')?.role).toBe('transit');
    expect(ezAdded.find((a) => a.code === '1540')?.role).toBe('vat_settlement');
    expect(ezAdded.find((a) => a.code === '1800')?.role).toBeNull();
    expect(ezAdded.find((a) => a.code === '0700')?.role).toBeNull();
  });

  it('names the roles a chart lacks per legal form', () => {
    expect(missingRoles([{ role: 'bank' }, { role: null }], 'bv')).toContain('payables');
    expect(missingRoles([{ role: 'bank' }], 'bv')).toContain('vpb_payable');
    expect(missingRoles([{ role: 'bank' }], 'bv')).toContain('current_account');
    expect(missingRoles([{ role: 'bank' }], 'bv')).not.toContain('private_withdrawals');
    expect(missingRoles([{ role: 'bank' }], 'bv')).not.toContain('private_deposits');
    expect(missingRoles([{ role: 'bank' }], 'eenmanszaak')).not.toContain('vpb_payable');
    expect(missingRoles([{ role: 'bank' }], 'eenmanszaak')).not.toContain('current_account');
    expect(missingRoles([{ role: 'bank' }], 'eenmanszaak')).toContain('private_withdrawals');
    expect(missingRoles([{ role: 'bank' }], 'eenmanszaak')).toContain('private_deposits');
    expect(missingRoles([{ role: 'bank' }], 'eenmanszaak')).toContain('transit');
    expect(missingRoles([{ role: 'bank' }], null)).not.toContain('vpb_payable');
    expect(missingRoles([{ role: 'bank' }], null)).not.toContain('current_account');
    expect(missingRoles([{ role: 'bank' }], null)).not.toContain('private_withdrawals');
    expect(missingRoles([{ role: 'bank' }], null)).not.toContain('private_deposits');
    expect(missingRoles([{ role: 'bank' }], 'bv')).not.toContain('bank');
  });

  it('defines rolesFor, stripRolesFor, form-specific roles, account types, templateForForm and nextFreeCodeAfter', () => {
    expect(rolesFor('bv')).toContain('vpb_payable');
    expect(rolesFor('bv')).toContain('current_account');
    expect(rolesFor('bv')).not.toContain('private_withdrawals');
    expect(rolesFor('bv')).not.toContain('private_deposits');
    expect(rolesFor('other')).toEqual(rolesFor('bv'));
    expect(rolesFor('eenmanszaak')).toContain('private_withdrawals');
    expect(rolesFor('eenmanszaak')).toContain('private_deposits');
    expect(rolesFor('eenmanszaak')).not.toContain('vpb_payable');
    expect(rolesFor('eenmanszaak')).not.toContain('current_account');
    expect(new Set([...rolesFor('bv'), ...rolesFor('eenmanszaak')])).toEqual(new Set(AccountRole.options));
    for (const r of FORM_SPECIFIC_ROLES) {
      expect(rolesFor(null)).not.toContain(r);
    }
    expect(stripRolesFor('bv')).toEqual(['transit', 'vat_settlement', 'vpb_payable', 'current_account']);
    expect(stripRolesFor('eenmanszaak')).toEqual([
      'transit',
      'vat_settlement',
      'private_withdrawals',
      'private_deposits',
    ]);
    expect(stripRolesFor('other')).toEqual(['transit', 'vat_settlement']);
    expect(stripRolesFor(null)).toEqual([]);
    expect(templateForForm('bv')).toBe('nl_small_business');
    expect(templateForForm('eenmanszaak')).toBe('nl_eenmanszaak');
    expect(templateForForm('other')).toBe('nl_small_business');
    expect(templateForForm(null)).toBe('nl_small_business');

    expect(roleFitsAccountType('transit', 'asset')).toBe(true);
    expect(roleFitsAccountType('transit', 'liability')).toBe(false);
    expect(roleFitsAccountType('vat_settlement', 'asset')).toBe(true);
    expect(roleFitsAccountType('vat_settlement', 'liability')).toBe(true);
    expect(roleFitsAccountType('vat_settlement', 'expense')).toBe(false);
    expect(roleFitsAccountType('vpb_payable', 'liability')).toBe(true);
    expect(roleFitsAccountType('vpb_payable', 'asset')).toBe(false);
    expect(roleFitsAccountType('current_account', 'asset')).toBe(true);
    expect(roleFitsAccountType('current_account', 'liability')).toBe(true);
    expect(roleFitsAccountType('current_account', 'equity')).toBe(false);
    expect(roleFitsAccountType('private_withdrawals', 'equity')).toBe(true);
    expect(roleFitsAccountType('private_withdrawals', 'asset')).toBe(false);
    expect(roleFitsAccountType('private_withdrawals', 'liability')).toBe(false);
    expect(roleFitsAccountType('private_withdrawals', 'expense')).toBe(false);
    expect(roleFitsAccountType('private_deposits', 'equity')).toBe(true);
    expect(roleFitsAccountType('private_deposits', 'revenue')).toBe(false);

    expect(nextFreeCodeAfter('1190', new Set(['1190']))).toBe('1191');
    expect(nextFreeCodeAfter('0700', new Set(['0700', '0701']))).toBe('0702');
    expect(nextFreeCodeAfter('0560', new Set(['0560']))).toBe('0561');
  });
});
