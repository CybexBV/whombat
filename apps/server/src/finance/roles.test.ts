import { AccountRole, type FinanceAccount } from '@whombat/core';
import { FUTURE_NON_PURCHASE_ROLES, NON_PURCHASE_ACCOUNT_ROLES } from '@whombat/core/finance';
import { FINANCE_FORMS_MINOR, FINANCE_MINOR, FINANCE_RECEIPTS_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_ROLE_MINOR,
  maskAccount,
  maskAccountRole,
  NEW_RELEASE_B_ROLES,
  resolveAccountSave,
  roleVisibleTo,
} from './roles';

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
  it('maps pre-B roles to FINANCE_MINOR, release-B roles to FINANCE_FORMS_MINOR, cash to FINANCE_RECEIPTS_MINOR, and private roles to null', () => {
    for (const role of AccountRole.options) {
      expect(ACCOUNT_ROLE_MINOR[role], role).toBe(
        role === 'cash'
          ? FINANCE_RECEIPTS_MINOR
          : NEW_RELEASE_B_ROLES.has(role)
            ? FINANCE_FORMS_MINOR
            : FINANCE_MINOR,
      );
    }
    for (const role of NON_PURCHASE_ACCOUNT_ROLES) {
      expect(ACCOUNT_ROLE_MINOR[role], role).toBe(FINANCE_FORMS_MINOR);
    }
    for (const role of FUTURE_NON_PURCHASE_ROLES) {
      expect(ACCOUNT_ROLE_MINOR[role], role).toBeNull();
    }
  });

  it('hides roles the runtime or the caller’s minor doesn’t know, keyed per role', () => {
    expect(roleVisibleTo('bank', undefined)).toBe(true);
    expect(roleVisibleTo('bank', FINANCE_MINOR)).toBe(true);
    expect(roleVisibleTo('bank', FINANCE_MINOR - 1)).toBe(false);
    expect(roleVisibleTo('transit', undefined)).toBe(true);
    expect(roleVisibleTo('transit', FINANCE_FORMS_MINOR)).toBe(true);
    expect(roleVisibleTo('transit', FINANCE_FORMS_MINOR - 1)).toBe(false);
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

    const releaseB = account({ role: 'transit' });
    expect(maskAccount(releaseB, FINANCE_FORMS_MINOR)).toBe(releaseB);
    expect(maskAccount(releaseB, FINANCE_FORMS_MINOR - 1)).toEqual({ ...releaseB, role: null });

    const future = account({ role: 'private_withdrawals' as never });
    expect(maskAccount(future, undefined)).toEqual({ ...future, role: null });
    expect(maskAccount(future, 999)).toEqual({ ...future, role: null });
  });
});

describe('resolveAccountSave', () => {
  const before = (role: string | null, type = 'asset') => ({ code: '1190', type, role });

  it('keeps a hidden role when the save sends none', () => {
    const res = resolveAccountSave(
      { code: '1190', name: 'Renamed', type: 'asset', role: null },
      before('private_withdrawals'),
      undefined,
    );
    expect(res).toEqual({
      account: { code: '1190', name: 'Renamed', type: 'asset', role: 'private_withdrawals' },
      keptHiddenRole: true,
    });

    // Also when the runtime knows the role, but the saving app's minor doesn't (e.g. minor 38 saving a transit account).
    const olderApp = resolveAccountSave(
      { code: '1190', name: 'Renamed', type: 'asset', role: null },
      before('transit'),
      FINANCE_FORMS_MINOR - 1,
    );
    expect(olderApp).toEqual({
      account: { code: '1190', name: 'Renamed', type: 'asset', role: 'transit' },
      keptHiddenRole: true,
    });
  });

  it('refuses replacing a hidden role with another role, or changing that account’s type', () => {
    expect(() =>
      resolveAccountSave(
        { code: '1190', name: 'Kruisposten', type: 'asset', role: 'suspense' },
        before('private_withdrawals'),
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
        before('private_withdrawals'),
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
        before('transit'),
        FINANCE_FORMS_MINOR - 1,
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
        before('transit'),
        FINANCE_FORMS_MINOR,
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
