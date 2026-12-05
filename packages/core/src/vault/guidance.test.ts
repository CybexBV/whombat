/**
 * Entries switched off for the agent (Whombat vault.md VT-G01…VT-G05, contracts 0.33.0, CT-208; since 0.125 only the
 * turn person's own, CT-1243).
 */
import { describe, expect, it } from 'vitest';
import { VaultDispatchContext, VaultUnheldEntry } from '../contracts/index.js';
import { VAULT_UNHELD_MAX } from './index.js';

const sshUnheld = {
  id: 'vlt_server',
  name: 'Server Access Key',
  description: 'Root on the Hetzner box.',
  kind: 'ssh',
  site: null,
} as const;

describe('VaultDispatchContext.unheld (VT-G02)', () => {
  it('never carries a secret entry, nor a secret field, nor an owner', () => {
    expect(VaultUnheldEntry.safeParse({ ...sshUnheld, kind: 'secret' }).success).toBe(false);
    const parsed = VaultUnheldEntry.parse({ ...sshUnheld, secret: 'hunter2', ownerFirstName: 'John' });
    expect(parsed).not.toHaveProperty('secret');
    expect(parsed).not.toHaveProperty('ownerFirstName');
  });

  it('holds at most VAULT_UNHELD_MAX', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...sshUnheld, id: `vlt_${i}` }));
    const max = VAULT_UNHELD_MAX;
    expect(VaultDispatchContext.safeParse({ entries: [], unheld: many(max) }).success).toBe(true);
    expect(VaultDispatchContext.safeParse({ entries: [], unheld: many(max + 1) }).success).toBe(false);
  });
});
