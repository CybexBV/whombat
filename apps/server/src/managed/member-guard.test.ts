import { ADMIN_SESSION_OPS, HOUSE_MEMBER_SCENES_MINOR, MEMBER_SESSION_OPS } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { Services } from '../services';
import { ADMIN_GUARD_RULES, guardMemberOp, MEMBER_GUARD_RULES } from './member-guard';

const member = { principalId: 'prn_noor', burrowId: 'bur_burrow-hq', access: 'ask' as const, admin: false };
const admin = { ...member, admin: true };
/** Nothing here reaches the database: a rule that tried would fail the test. */
const services = {} as Services;

describe('the member guard', () => {
  it('has a rule for every op a member may run, and none for anything else', () => {
    expect(Object.keys(MEMBER_GUARD_RULES).sort()).toEqual([...MEMBER_SESSION_OPS].sort());
    expect(Object.keys(ADMIN_GUARD_RULES).sort()).toEqual([...ADMIN_SESSION_OPS].sort());
  });

  it('lets an admin’s ops past only for an admin, and never what only the owner does', async () => {
    await expect(
      guardMemberOp(services, member, { op: 'members.list', channel: 'app' }, {}),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      guardMemberOp(services, admin, { op: 'members.list', channel: 'app' }, {}),
    ).resolves.toBeUndefined();
    for (const op of [
      'members.setRole',
      'members.remove',
      'members.setAccess',
      'house.settings',
      'house.devices',
      'house.setup',
      'house.remove',
      'house.rooms.set',
      'house.devices.set',
      'house.people.set',
      'house.permissions.set',
    ])
      await expect(guardMemberOp(services, admin, { op, channel: 'app' }, {}), op).rejects.toMatchObject({
        code: 'not_found',
      });
  });

  it('runs scenes only from a member’s app that knows them, and never changes one', async () => {
    const input = { params: { burrow: 'burrow-hq' }, body: { sceneId: 'hsc_evening' } };
    for (const op of ['house.scenes', 'house.scene.run'])
      await expect(
        guardMemberOp(services, member, { op, channel: 'app' }, input, HOUSE_MEMBER_SCENES_MINOR - 1),
        op,
      ).rejects.toMatchObject({ code: 'not_found' });
    for (const op of ['house.scene.set', 'house.scene.remove'])
      await expect(
        guardMemberOp(services, admin, { op, channel: 'app' }, input, HOUSE_MEMBER_SCENES_MINOR),
        op,
      ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('refuses an op that isn’t a member’s, whatever its input', async () => {
    for (const op of ['members.list', 'conversations.bootstrap', 'channels.create', 'approvals.decide'])
      await expect(guardMemberOp(services, member, { op, channel: 'app' }, {}), op).rejects.toMatchObject({
        code: 'not_found',
      });
  });

  it('refuses the enrollment channel’s ops but asking again to join', async () => {
    for (const op of [
      'enroll.invite.check',
      'enroll.pair.request',
      'enroll.screen.request',
      'enroll.link.accept',
    ])
      await expect(guardMemberOp(services, member, { op, channel: 'enroll' }, {}), op).rejects.toMatchObject({
        code: 'not_found',
      });
    await expect(
      guardMemberOp(services, member, { op: 'enroll.invite.accept', channel: 'enroll' }, {}),
    ).resolves.toBeUndefined();
  });

  it('has no channel bell for a member: a channel notifies them by its own rules', async () => {
    await expect(
      guardMemberOp(services, member, { op: 'conversations.setNotify', channel: 'app' }, {}),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('shows a member only the live channels, and an admin the archived ones too', async () => {
    await expect(
      guardMemberOp(services, member, { op: 'channels.list', channel: 'app' }, { query: { archived: true } }),
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(
      guardMemberOp(services, admin, { op: 'channels.list', channel: 'app' }, { query: { archived: true } }),
    ).resolves.toBeUndefined();
    await expect(
      guardMemberOp(services, member, { op: 'channels.list', channel: 'app' }, { query: {} }),
    ).resolves.toBeUndefined();
  });
});
