import { ProtectedView, RestoreTestServer } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { createFakeProtected } from './protectedFake';

// The demo worlds and visual fixtures answer from this fake; it has to keep to the contract the apps parse.
describe('the fake What’s protected', () => {
  it('answers in the contract’s shapes, calm and tested', () => {
    for (const fake of [createFakeProtected(), createFakeProtected({ kind: 'tested' })])
      expect(() => ProtectedView.parse(fake.call('protected.get', { params: {} })?.body)).not.toThrow();
    const fake = createFakeProtected();
    const on = fake.call('restoreTests.set', { params: { serverId: 'pve-02' }, body: { on: true } });
    expect(RestoreTestServer.parse(on?.body).on).toBe(true);
    const run = fake.call('restoreTests.run', { params: { serverId: 'pve-02' }, body: { guest: 'pve:133' } });
    expect(RestoreTestServer.parse(run?.body).last).toMatchObject({ guestId: 'pve:133' });
  });
});
