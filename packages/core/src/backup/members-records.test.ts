import { describe, expect, it } from 'vitest';
import {
  BACKUP_SCHEMA_BEFORE_MEMBERS,
  BACKUP_SCHEMA_VERSION,
  BackupConversationRecord,
  BackupDirectoryEntry,
  backupSchemaVersionFor,
} from './records.js';

const person = {
  type: 'person',
  id: 'prn_mara',
  email: 'mara@example.com',
  name: 'Mara',
  handle: 'mara',
};

const conversation = {
  type: 'conversation',
  id: 'cnv_general',
  kind: 'branch',
  slug: 'general',
  title: 'general',
  createdAt: '2026-11-01T10:00:00.000Z',
};

describe('backup records with members and channels', () => {
  it('reads a person and a conversation from before members as the owner and no channel', () => {
    const p = BackupDirectoryEntry.parse(person);
    expect(p.type === 'person' && p.member).toBeNull();
    expect(BackupConversationRecord.parse(conversation).assistantListens).toBeNull();
  });

  it('keeps a member’s access and when they were removed, and a channel’s listening', () => {
    const member = { access: 'ask', removedAt: '2026-11-20T10:00:00.000Z' };
    const p = BackupDirectoryEntry.parse({ ...person, member });
    expect(p.type === 'person' && p.member).toEqual(member);
    const c = BackupConversationRecord.parse({ ...conversation, kind: 'channel', assistantListens: 'all' });
    expect([c.kind, c.assistantListens]).toEqual(['channel', 'all']);
    expect(BackupDirectoryEntry.safeParse({ ...person, member: { access: 'admin' } }).success).toBe(false);
  });

  it('is written as 7 only when it holds a channel or a member, so older releases keep reading the rest', () => {
    expect(BACKUP_SCHEMA_BEFORE_MEMBERS).toBe(6);
    expect(backupSchemaVersionFor({ channels: false, members: false })).toBe(6);
    expect(backupSchemaVersionFor({ channels: true, members: false })).toBe(BACKUP_SCHEMA_VERSION);
    expect(backupSchemaVersionFor({ channels: false, members: true })).toBe(BACKUP_SCHEMA_VERSION);
    expect(backupSchemaVersionFor({ channels: true, members: true })).toBe(7);
  });
});
