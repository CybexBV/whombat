import { describe, expect, it } from 'vitest';
import { AccountCode, AccountRole } from '../domain/finance.js';
import {
  CHART_TEMPLATE_IDS,
  chartTemplate,
  FORM_SPECIFIC_ROLES,
  MULTI_ROLES,
  missingRoles,
  nextFreeCodeAfter,
  planDefaultRoles,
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

  it('has unique, valid codes in order, and every role of its form once, in both charts', () => {
    expect([...CHART_TEMPLATE_IDS]).toEqual(['nl_small_business', 'nl_eenmanszaak']);
    for (const [accounts, form] of [
      [chart, 'bv'],
      [ezChart, 'eenmanszaak'],
    ] as const) {
      const codes = accounts.map((a) => a.code);
      expect(new Set(codes).size, form).toBe(codes.length);
      expect([...codes].sort(), form).toEqual(codes);
      for (const code of codes) expect(AccountCode.safeParse(code).success, code).toBe(true);
      for (const role of rolesFor(form))
        expect(accounts.filter((a) => a.role === role).length, role).toBe(
          ROLES_ON_FIRST_USE.has(role) ? 0 : 1,
        );
      expect(missingRoles(accounts, form)).toEqual([]);
      expect(missingRoles(accounts, null)).toEqual([]);
    }
    expect(chart.find((a) => a.code === '1190')?.role).toBe('transit');
    expect(chart.find((a) => a.code === '1540')?.role).toBe('vat_settlement');
    expect(chart.find((a) => a.code === '1800')?.role).toBe('vpb_payable');
    expect(missingRoles(chart, 'eenmanszaak')).toEqual(['private_withdrawals', 'private_deposits']);
    expect(missingRoles(chart, 'other')).toEqual([]);
    // The reference chart's codes are the owner's to set.
    expect(chart.every((a) => !('rgsCode' in a))).toBe(true);
  });

  it('builds nl_eenmanszaak without BV accounts, with 0550 Eigen vermogen, 0560/0570 private equity and payroll roles kept', () => {
    for (const dropped of ['0500', '0700', '1800', '9000']) {
      expect(
        ezChart.find((a) => a.code === dropped),
        dropped,
      ).toBeUndefined();
    }
    expect(ezChart.find((a) => a.code === '0550')).toMatchObject({
      type: 'equity',
      role: 'retained_earnings',
    });
    expect(ezChart.find((a) => a.code === '0560')).toMatchObject({
      type: 'equity',
      role: 'private_withdrawals',
    });
    expect(ezChart.find((a) => a.code === '0570')).toMatchObject({
      type: 'equity',
      role: 'private_deposits',
    });
    // Payroll roles stay in nl_eenmanszaak for payroll imports.
    expect(ezChart.find((a) => a.code === '1750')?.role).toBe('payroll_payable');
    expect(ezChart.find((a) => a.code === '4000')?.role).toBe('wages');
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

  it('splits the roles by form, strips the form’s own roles, picks a template, fits roles to types and finds free codes', () => {
    expect(rolesFor('other')).toEqual(rolesFor('bv'));
    expect(new Set([...rolesFor('bv'), ...rolesFor('eenmanszaak')])).toEqual(new Set(AccountRole.options));
    for (const r of FORM_SPECIFIC_ROLES) {
      expect(rolesFor(null)).not.toContain(r);
    }
    expect(stripRolesFor('bv')).toEqual(['transit', 'vat_settlement', 'vpb_payable', 'current_account']);
    expect(stripRolesFor('other')).toEqual(['transit', 'vat_settlement']);
    expect(stripRolesFor(null)).toEqual([]);
    expect(templateForForm('eenmanszaak')).toBe('nl_eenmanszaak');
    expect(templateForForm(null)).toBe('nl_small_business');

    expect(roleFitsAccountType('transit', 'asset')).toBe(true);
    expect(roleFitsAccountType('transit', 'liability')).toBe(false);
    expect(roleFitsAccountType('vat_settlement', 'liability')).toBe(true);
    expect(roleFitsAccountType('vat_settlement', 'expense')).toBe(false);
    expect(roleFitsAccountType('current_account', 'asset')).toBe(true);
    expect(roleFitsAccountType('current_account', 'equity')).toBe(false);
    expect(roleFitsAccountType('private_withdrawals', 'equity')).toBe(true);
    expect(roleFitsAccountType('private_withdrawals', 'asset')).toBe(false);

    expect(nextFreeCodeAfter('1190', new Set(['1190']))).toBe('1191');
    expect(nextFreeCodeAfter('0700', new Set(['0700', '0701']))).toBe('0702');
  });

  it('plans standard template defaults for missing roles without overwriting custom, bank-mapped or VAT-blocked accounts', () => {
    const plan = planDefaultRoles({
      formKind: 'bv',
      roles: stripRolesFor('bv'),
      accounts: [
        // Exact unroled template match -> assigned.
        { code: '1190', name: 'Kruisposten', type: 'asset', role: null },
        // Occupied by a custom account -> gets next free code 1541.
        { code: '1540', name: 'Custom tax', type: 'liability', role: null },
        // Already assigned -> skipped.
        { code: '1800', name: 'Te betalen vennootschapsbelasting', type: 'liability', role: 'vpb_payable' },
        // Exact match on 0700 but VAT-blocked asset -> gets next free code 0701.
        { code: '0700', name: 'Rekening-courant directie', type: 'asset', role: null },
      ],
      vatBlockedCodes: new Set(['0700']),
    });
    expect(plan).toEqual([
      expect.objectContaining({ kind: 'assign', code: '1190', role: 'transit' }),
      expect.objectContaining({ kind: 'add', code: '1541', role: 'vat_settlement' }),
      expect.objectContaining({ kind: 'add', code: '0701', role: 'current_account' }),
    ]);

    // Eenmanszaak adds 0560 and 0570 from nl_eenmanszaak while keeping existing BV accounts untouched.
    const ezPlan = planDefaultRoles({
      formKind: 'eenmanszaak',
      roles: stripRolesFor('eenmanszaak'),
      accounts: chart.map((a) => ({ code: a.code, name: a.name, type: a.type, role: a.role })),
    });
    expect(ezPlan).toEqual([
      expect.objectContaining({ kind: 'add', code: '0560', role: 'private_withdrawals', type: 'equity' }),
      expect.objectContaining({ kind: 'add', code: '0570', role: 'private_deposits', type: 'equity' }),
    ]);

    // Bank-mapped account at template code -> falls back to next free code.
    const bankPlan = planDefaultRoles({
      formKind: 'other',
      roles: ['transit'],
      accounts: [{ code: '1190', name: 'Kruisposten', type: 'asset', role: null }],
      bankMappedCodes: new Set(['1190']),
    });
    expect(bankPlan).toEqual([expect.objectContaining({ kind: 'add', code: '1191', role: 'transit' })]);
  });
});
