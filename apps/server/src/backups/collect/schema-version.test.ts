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
const person = (member: { access: 'ask'; removedAt: string | null; role: 'member' | 'admin' } | null) => ({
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
    all.directory.set(
      'prn_noor',
      person({ access: 'ask', removedAt: '2026-11-20T10:00:00.000Z', role: 'member' }),
    );
    expect(all.schemaVersion()).toBe(7);
  });

  it('is 8 with a picked channel or an admin, so a release that would open the channel to everyone refuses it', async () => {
    const all = new CollectOut(services, () => {});
    await new CategoryOut('messages', spool, all).record({
      ...conversation('channel'),
      visibility: 'picked',
      memberIds: ['prn_noor'],
    });
    expect(all.schemaVersion()).toBe(8);
    const admins = new CollectOut(services, () => {});
    admins.directory.set('prn_noor', person({ access: 'ask', removedAt: null, role: 'admin' }));
    expect(admins.schemaVersion()).toBe(8);
  });

  it('is 9 with a Finance answer or a Finance Hermes home, so a release that would drop the mark refuses it', async () => {
    const all = new CollectOut(services, () => {});
    const messages = new CategoryOut('messages', spool, all);
    await messages.record({
      type: 'message',
      id: 'msg_plain',
      conversation: 'cnv_dm',
      author: 'prn_noor',
      authorName: 'Noor',
      createdAt: '2026-11-01T10:00:00.000Z',
      text: 'Hello',
    });
    expect(all.schemaVersion()).toBe(6);
    await messages.record({
      type: 'message',
      id: 'msg_books',
      conversation: 'cnv_dm',
      author: 'prn_noor',
      authorName: 'Noor',
      createdAt: '2026-11-01T10:00:00.000Z',
      text: 'The books',
      finance: true,
    });
    expect(all.schemaVersion()).toBe(9);
    const homes = new CollectOut(services, () => {});
    await new CategoryOut('memories', spool, homes).record({
      type: 'hermes_home',
      home: 'person',
      archive: { sha256: 'a'.repeat(64), size: 1, files: 1 },
      finance: true,
    });
    expect(homes.schemaVersion()).toBe(9);
  });

  it('is 10 only when the file holds a house, leaving files without a house at 9 or below', async () => {
    const all = new CollectOut(services, () => {});
    await new CategoryOut('messages', spool, all).record({
      type: 'message',
      id: 'msg_books',
      conversation: 'cnv_dm',
      author: 'prn_noor',
      authorName: 'Noor',
      createdAt: '2026-11-01T10:00:00.000Z',
      text: 'The books',
      finance: true,
    });
    expect(all.schemaVersion()).toBe(9);
    await new CategoryOut('house', spool, all).record({
      type: 'house',
      id: 'hse_home',
      name: 'Home',
      temperatureUnit: 'C',
      insideSensorIds: [],
      climateLimits: null,
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-01T10:00:00.000Z',
    });
    expect(all.schemaVersion()).toBe(10);
  });

  it('counts only the channels a category kept (a backup look brings back what was picked)', async () => {
    const all = new CollectOut(services, () => {});
    await new CategoryOut('messages', spool, all, () => false).record(conversation('channel'));
    expect(all.schemaVersion()).toBe(6);
  });
});
