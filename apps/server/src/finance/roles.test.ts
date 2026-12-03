import { AccountRole, type FinanceAccount } from '@whombat/core';
import { FUTURE_NON_PURCHASE_ROLES } from '@whombat/core/finance';
import { FINANCE_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_ROLE_MINOR, maskAccount, maskAccountRole, resolveAccountSave, roleVisibleTo } from './roles';

const account = (over: Partial<FinanceAccount> = {}): FinanceAccount => ({
  id: 'fac_1',
  administrationId: 'fad_1',
  code: '1190',
  name: 'Kruisposten',
  type: 'asset',
  rgsCode: null,
  defaultVatCode: null,
  role: null,
  activeFrom: null,
  activeUntil: null,
  ...over,
});

describe('account role visibility and masking', () => {
  it('maps every current role to FINANCE_MINOR and every release-B role to null until release B', () => {
    for (const role of AccountRole.options) {
      expect(ACCOUNT_ROLE_MINOR[role], role).toBe(FINANCE_MINOR);
    }
    for (const role of FUTURE_NON_PURCHASE_ROLES) {
      expect(ACCOUNT_ROLE_MINOR[role], role).toBeNull();
    }
  });

  it('hides roles the runtime or the caller’s minor doesn’t know, keyed per role', () => {
    expect(roleVisibleTo('bank', undefined)).toBe(true);
    expect(roleVisibleTo('bank', FINANCE_MINOR)).toBe(true);
    expect(roleVisibleTo('bank', FINANCE_MINOR - 1)).toBe(false);
    expect(roleVisibleTo(null, undefined)).toBe(false);
    for (const role of FUTURE_NON_PURCHASE_ROLES) {
      expect(roleVisibleTo(role, undefined), role).toBe(false);
      expect(roleVisibleTo(role, 999), role).toBe(false);
      expect(maskAccountRole(role, undefined), role).toBeNull();
      expect(maskAccountRole(role, 999), role).toBeNull();
    }
    expect(maskAccountRole('unknown_future_role', undefined)).toBeNull();
    // Per-role minor: one role can arrive at a later minor than another.
    const perRole = { ...ACCOUNT_ROLE_MINOR, bank_costs: FINANCE_MINOR + 5 };
    expect(maskAccountRole('bank', FINANCE_MINOR, perRole)).toBe('bank');
    expect(maskAccountRole('bank_costs', FINANCE_MINOR, perRole)).toBeNull();
    expect(maskAccountRole('bank_costs', FINANCE_MINOR + 5, perRole)).toBe('bank_costs');
  });

  it('maskAccount sends hidden roles as none and leaves visible accounts as they are', () => {
    const visible = account({ role: 'bank' });
    expect(maskAccount(visible, FINANCE_MINOR)).toBe(visible);
    expect(maskAccount(visible, FINANCE_MINOR - 1)).toEqual({ ...visible, role: null });

    const future = account({ role: 'transit' as never });
    expect(maskAccount(future, undefined)).toEqual({ ...future, role: null });
    expect(maskAccount(future, 999)).toEqual({ ...future, role: null });
  });
});

describe('resolveAccountSave', () => {
  const before = (role: string | null, type = 'asset') => ({ code: '1190', type, role });

  it('keeps a hidden role when the save sends none', () => {
    const res = resolveAccountSave(
      { code: '1190', name: 'Renamed', type: 'asset', role: null },
      before('transit'),
      undefined,
    );
    expect(res).toEqual({
      account: { code: '1190', name: 'Renamed', type: 'asset', role: 'transit' },
      keptHiddenRole: true,
    });

    // Also when the runtime knows the role, but the saving app's minor doesn't.
    const olderApp = resolveAccountSave(
      { code: '1190', name: 'Renamed', type: 'asset', role: null },
      before('suspense'),
      FINANCE_MINOR - 1,
    );
    expect(olderApp).toEqual({
      account: { code: '1190', name: 'Renamed', type: 'asset', role: 'suspense' },
      keptHiddenRole: true,
    });
  });

  it('refuses replacing a hidden role with another role, or changing that account’s type', () => {
    expect(() =>
      resolveAccountSave(
        { code: '1190', name: 'Kruisposten', type: 'asset', role: 'suspense' },
        before('transit'),
        undefined,
      ),
    ).toThrow(
      expect.objectContaining({
        code: 'conflict',
        extra: { details: { code: 'role_hidden', accountCode: '1190', field: 'role' } },
      }),
    );

    expect(() =>
      resolveAccountSave(
        { code: '1190', name: 'Kruisposten', type: 'expense', role: null },
        before('transit'),
        undefined,
      ),
    ).toThrow(
      expect.objectContaining({
        code: 'conflict',
        extra: { details: { code: 'role_hidden', accountCode: '1190', field: 'type' } },
      }),
    );

    expect(() =>
      resolveAccountSave(
        { code: '1190', name: 'Kruisposten', type: 'expense', role: null },
        before('suspense'),
        FINANCE_MINOR - 1,
      ),
    ).toThrow(
      expect.objectContaining({
        code: 'conflict',
        extra: { details: { code: 'role_hidden', accountCode: '1190', field: 'type' } },
      }),
    );
  });

  it('clears a role the caller can see, and leaves new or role-less accounts alone', () => {
    expect(
      resolveAccountSave(
        { code: '1190', name: 'To sort out', type: 'asset', role: null },
        before('suspense'),
        FINANCE_MINOR,
      ),
    ).toEqual({
      account: { code: '1190', name: 'To sort out', type: 'asset', role: null },
      keptHiddenRole: false,
    });
    expect(
      resolveAccountSave({ code: '1195', name: 'New', type: 'asset', role: null }, undefined, FINANCE_MINOR),
    ).toEqual({
      account: { code: '1195', name: 'New', type: 'asset', role: null },
      keptHiddenRole: false,
    });
  });
});
