import { describe, expect, it } from 'vitest';
import type { Services } from '../../services';
import type { Spool } from '../spool';
import { CategoryOut, CollectOut } from './scope';

/** Records go nowhere: only what the file holds matters here. */
const spool = { write: async () => {} } as unknown as Spool;
const services = { config: { NODE_ENV: 'production' } } as unknown as Services;

const conversation = (kind: string) => ({
  type: 'conversation',
  id: `cnv_${kind}`,
  kind,
  slug: kind,
  title: kind,
  createdAt: '2026-11-01T10:00:00.000Z',
});
const person = (member: { access: 'ask'; removedAt: string | null } | null) => ({
  type: 'person' as const,
  id: 'prn_noor',
  accountId: null,
  email: 'noor@example.com',
  name: 'Noor',
  handle: 'noor',
  member,
});

describe('the schema version a new backup file is written as', () => {
  it('stays 6 without a channel or a member, so the release before them reads it', async () => {
    const all = new CollectOut(services, () => {});
    const out = new CategoryOut('messages', spool, all);
    await out.record(conversation('dm'));
    await out.record(conversation('branch'));
    all.directory.set('prn_noor', person(null));
    expect(all.schemaVersion()).toBe(6);
  });

  it('is 7 with a channel in it', async () => {
    const all = new CollectOut(services, () => {});
    await new CategoryOut('messages', spool, all).record(conversation('channel'));
    expect(all.schemaVersion()).toBe(7);
  });

  it('is 7 with a channel only in its directory, as a backup of files alone names it', () => {
    const all = new CollectOut(services, () => {});
    all.directory.set('cnv_channel', conversation('channel') as never);
    expect(all.schemaVersion()).toBe(7);
  });

  it('is 7 with a member in its directory, also one the owner removed', () => {
    const all = new CollectOut(services, () => {});
    all.directory.set('prn_noor', person({ access: 'ask', removedAt: '2026-11-20T10:00:00.000Z' }));
    expect(all.schemaVersion()).toBe(7);
  });

  it('counts only the channels a category kept (a backup look brings back what was picked)', async () => {
    const all = new CollectOut(services, () => {});
    await new CategoryOut('messages', spool, all, () => false).record(conversation('channel'));
    expect(all.schemaVersion()).toBe(6);
  });
});
