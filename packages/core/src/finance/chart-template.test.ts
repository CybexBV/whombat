import { describe, expect, it } from 'vitest';
import { AccountCode, AccountRole } from '../domain/finance.js';
import {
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

describe('the Dutch small-business chart', () => {
  const chart = chartTemplate('nl_small_business');

  it('has unique, valid codes in order, and every BV role once (including 1190 transit, 1540 vat_settlement, 1800 vpb_payable)', () => {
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
    expect(missingRoles(chart, 'eenmanszaak')).toEqual([]);
    expect(missingRoles(chart, 'other')).toEqual([]);
    expect(missingRoles(chart, null)).toEqual([]);
    // The reference chart's codes are the owner's to set.
    expect(chart.every((a) => !('rgsCode' in a))).toBe(true);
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
    expect(missingRoles([{ role: 'bank' }], 'eenmanszaak')).not.toContain('vpb_payable');
    expect(missingRoles([{ role: 'bank' }], 'eenmanszaak')).not.toContain('current_account');
    expect(missingRoles([{ role: 'bank' }], 'eenmanszaak')).toContain('transit');
    expect(missingRoles([{ role: 'bank' }], null)).not.toContain('vpb_payable');
    expect(missingRoles([{ role: 'bank' }], null)).not.toContain('current_account');
    expect(missingRoles([{ role: 'bank' }], 'bv')).not.toContain('bank');
  });

  it('defines rolesFor, stripRolesFor, form-specific roles, account types, templateForForm and nextFreeCodeAfter', () => {
    expect(new Set(rolesFor('bv'))).toEqual(new Set(AccountRole.options));
    expect(new Set(rolesFor('other'))).toEqual(new Set(AccountRole.options));
    for (const r of FORM_SPECIFIC_ROLES) {
      expect(rolesFor('eenmanszaak')).not.toContain(r);
      expect(rolesFor(null)).not.toContain(r);
    }
    expect(stripRolesFor('bv')).toEqual(['transit', 'vat_settlement', 'vpb_payable', 'current_account']);
    expect(stripRolesFor('eenmanszaak')).toEqual(['transit', 'vat_settlement']);
    expect(stripRolesFor('other')).toEqual(['transit', 'vat_settlement']);
    expect(stripRolesFor(null)).toEqual([]);
    expect(templateForForm('bv')).toBe('nl_small_business');
    expect(templateForForm('eenmanszaak')).toBe('nl_small_business');
    expect(templateForForm('other')).toBe('nl_small_business');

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

    expect(nextFreeCodeAfter('1190', new Set(['1190']))).toBe('1191');
    expect(nextFreeCodeAfter('0700', new Set(['0700', '0701']))).toBe('0702');
  });
});
