import { api } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { ROUTES } from '../../routes/index';
import { financeRoutes } from './index';

describe('Finance’s routes', () => {
  it('handle every Finance endpoint once, and none outside Finance', () => {
    const ids = financeRoutes.map((r) => r.endpoint.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(
      Object.values(api.finance)
        .map((e) => e.id)
        .sort(),
    );
    // None is a stub: each checks the owner and the switch before it says anything.
    expect(financeRoutes.filter((r) => r.stub !== undefined)).toEqual([]);
    expect(ROUTES.filter((r) => r.endpoint.id.startsWith('finance.'))).toHaveLength(ids.length);
  });
});
