/**
 * Which turns may start a project's interview: the person's own, and the wrap-up of a council the person asked for
 * themselves; never a member's, an automation's, a project's own wake or a council something else started.
 */
import { describe, expect, it } from 'vitest';
import { mayStartProject, type StartTurn } from './start-gate';

const person = 'acc_person';
const turn = (trigger: string, extra: Partial<StartTurn> = {}): StartTurn => ({
  trigger,
  askedById: null,
  onBehalfOfAccountId: person,
  ...extra,
});

describe('mayStartProject', () => {
  it('lets the person’s own turns start one', () => {
    for (const trigger of ['dm', 'mention', 'retry']) expect(mayStartProject(turn(trigger), null)).toBe(true);
  });

  it('refuses a member’s ask and every turn Whombat started by itself', () => {
    expect(mayStartProject(turn('mention', { askedById: 'prn_member' }), null)).toBe(false);
    for (const trigger of ['automation', 'project', 'schedule', 't3_thread', 'delegation'])
      expect(mayStartProject(turn(trigger), turn('dm'))).toBe(false);
  });

  it('lets a council’s wrap-up start one only when the person started that council themselves', () => {
    expect(mayStartProject(turn('council'), turn('dm'))).toBe(true);
    expect(mayStartProject(turn('council'), turn('mention'))).toBe(true);
    // No council behind the wake, or one a project, an automation or another council's wake started.
    expect(mayStartProject(turn('council'), null)).toBe(false);
    for (const trigger of ['project', 'automation', 'council'])
      expect(mayStartProject(turn('council'), turn(trigger))).toBe(false);
    // A member asked for that council, or it was for someone else.
    expect(mayStartProject(turn('council'), turn('dm', { askedById: 'prn_member' }))).toBe(false);
    expect(mayStartProject(turn('council', { askedById: 'prn_member' }), turn('dm'))).toBe(false);
    expect(mayStartProject(turn('council'), turn('dm', { onBehalfOfAccountId: 'acc_other' }))).toBe(false);
    expect(
      mayStartProject(
        turn('council', { onBehalfOfAccountId: null }),
        turn('dm', { onBehalfOfAccountId: null }),
      ),
    ).toBe(false);
  });
});
