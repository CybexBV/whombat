/** Joining by an invitation on the phone (members-channels.md): reading the link, the name, what a refusal says. */
import { membersErrorText, membersWords } from '@whombat/client';
import { readLocalLink } from '@whombat/client/managed';
import { OperationError } from '@whombat/client/session';
import { DEVICE_LINK } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { isInviteLink, joinName } from './invite';

const refused = (code: string) => new OperationError('enroll.invite.check', 400, code, code);

describe('invite links', () => {
  it('reads a /join link as an invitation and an /add-device link as a device link', () => {
    const device = readLocalLink(DEVICE_LINK.link);
    const invite = readLocalLink(DEVICE_LINK.link.replace('/add-device#', '/join#'));
    expect(device && isInviteLink(device)).toBe(false);
    expect(invite && isInviteLink(invite)).toBe(true);
  });
});

describe('joinName', () => {
  it('takes a name a person can have', () => {
    expect(joinName('  Sam  ')).toBe('Sam');
    expect(joinName('   ')).toBeNull();
    expect(joinName('x'.repeat(200))).toBeNull();
  });
});

describe('what a refused invitation says', () => {
  it('says an invitation was used, expired or doesn’t work, in the members’ words', () => {
    const w = membersWords('en').errors;
    expect(membersErrorText(refused('invite_used'))).toBe(w.invite_used);
    expect(membersErrorText(refused('invite_expired'))).toBe(w.invite_expired);
    expect(membersErrorText({ code: 'invite_invalid' })).toBe(w.invite_invalid);
    expect(membersErrorText(new Error('boom'))).toBe(w.failed);
    expect(membersErrorText(refused('invite_used'), 'nl')).toBe(membersWords('nl').errors.invite_used);
  });

  it('says what any link says for the refusals every link has', () => {
    expect(membersErrorText(refused('rate_limited'))).not.toBe(membersWords('en').errors.failed);
  });
});
