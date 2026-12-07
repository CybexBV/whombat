import { describe, expect, it } from 'vitest';
import { assistantSetting, peopleOnlyOp } from './assistant-settings/index.js';
import { MEMBER_SESSION_OPS, memberSessionOp } from './members.js';
import { OPERATION_SAFETY } from './operation-safety.js';
import { API_OPERATIONS, createOperationAllowlist, SESSION_OPERATIONS } from './operations.js';

const member = { enrolled: true, member: true } as const;

describe('a member’s session (minor 24)', () => {
  it('names only ops that exist, each once', () => {
    expect(new Set(MEMBER_SESSION_OPS).size).toBe(MEMBER_SESSION_OPS.length);
    for (const op of MEMBER_SESSION_OPS)
      expect(API_OPERATIONS.has(op) || SESSION_OPERATIONS.has(op), op).toBe(true);
  });

  it('resolves its list, and nothing else', () => {
    const allow = createOperationAllowlist();
    for (const op of MEMBER_SESSION_OPS) expect(allow.resolve(op, member).ok, op).toBe(true);
    // Of the enrollment channel only asking again to join (a lost answer).
    expect(allow.resolve('enroll.invite.accept', member).ok).toBe(true);
    for (const op of [
      'enroll.invite.check',
      'enroll.link.accept',
      'enroll.pair.request',
      'enroll.claim.begin',
      'enroll.screen.request',
      'enroll.passkey',
      'recovery.enroll',
      'conversations.setNotify',
      'conversations.bootstrap',
      'chats.threads',
      'approvals.decide',
      'members.list',
      'members.invite',
      'channels.create',
      'channels.update',
      'vault.list',
      'appliance.status',
      'screen.state',
    ])
      expect(allow.resolve(op, member), op).toEqual({ ok: false, code: 'unknown_op' });
    // An owner's session is as before.
    expect(allow.resolve('members.list', { enrolled: true }).ok).toBe(true);
    expect(allow.resolve('channels.create', { enrolled: true }).ok).toBe(true);
  });

  it('keeps the owner’s ops and approvals off its list', () => {
    for (const op of MEMBER_SESSION_OPS) {
      expect(op.startsWith('approvals.'), op).toBe(false);
      expect(op.startsWith('members.'), op).toBe(false);
    }
    expect(memberSessionOp('channels.threads')).toBe(true);
    expect(memberSessionOp('chats.threads')).toBe(false);
  });
});

describe('members and invitations', () => {
  it('ask on the enrollment channel only to join; inviting stays the person’s, the rest on their yes', () => {
    expect(SESSION_OPERATIONS.get('enroll.invite.check')).toMatchObject({
      channel: 'enroll',
      mutating: false,
      ephemeral: true,
      secret: true,
    });
    expect(SESSION_OPERATIONS.get('enroll.invite.accept')).toMatchObject({ channel: 'enroll', secret: true });
    expect(SESSION_OPERATIONS.get('members.invite')).toMatchObject({ channel: 'app', secret: true });
    expect(OPERATION_SAFETY['members.remove'].destructive).toBe(true);
    expect(peopleOnlyOp('members.invite')).toBe(true);
    expect(assistantSetting('members.invite').access).toBe('never');
    expect(assistantSetting('members.list').access).toBe('read');
    for (const op of ['members.remove', 'members.setAccess']) {
      expect(peopleOnlyOp(op), op).toBe(false);
      expect(assistantSetting(op).access, op).toBe('ask');
    }
  });
});
