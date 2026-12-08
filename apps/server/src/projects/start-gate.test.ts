/**
 * Which turns may start a project's interview: the person's own, and the wrap-up of a council the person asked for
 * themselves once it finished; never a member's, a capped turn, an automation's, a project's own wake or a council
 * something else started. And which `t3_thread` wake may draft the roadmap: the one bringing back the look the person's
 * own interview turn handed over.
 */
import { describe, expect, it } from 'vitest';
import {
  type CouncilOrigin,
  type LookOrigin,
  type LookWake,
  mayDraftFromLook,
  mayStartProject,
  type StartTurn,
} from './start-gate';

const person = 'acc_person';
const turn = (trigger: string, extra: Partial<StartTurn> = {}): StartTurn => ({
  trigger,
  askedById: null,
  onBehalfOfAccountId: person,
  capped: false,
  ...extra,
});
/** The turn that started a council, which finished unless `finished` says otherwise. */
const council = (trigger: string, extra: Partial<CouncilOrigin> = {}): CouncilOrigin => ({
  ...turn(trigger),
  finished: true,
  ...extra,
});

describe('mayStartProject', () => {
  it('lets the person’s own turns start one', () => {
    for (const trigger of ['dm', 'mention', 'retry']) expect(mayStartProject(turn(trigger), null)).toBe(true);
  });

  it('refuses a member’s ask and every turn Whombat started by itself', () => {
    expect(mayStartProject(turn('mention', { askedById: 'prn_member' }), null)).toBe(false);
    // A capped turn, even when the served tool list let the tool through.
    expect(mayStartProject(turn('dm', { capped: true }), null)).toBe(false);
    for (const trigger of ['automation', 'project', 'schedule', 't3_thread', 'delegation'])
      expect(mayStartProject(turn(trigger), council('dm'))).toBe(false);
  });

  it('lets a council’s wrap-up start one only when the person started that council themselves', () => {
    expect(mayStartProject(turn('council'), council('dm'))).toBe(true);
    expect(mayStartProject(turn('council'), council('mention'))).toBe(true);
    // A wake before the council finished is not its wrap-up.
    expect(mayStartProject(turn('council'), council('dm', { finished: false }))).toBe(false);
    expect(mayStartProject(turn('council', { capped: true }), council('dm'))).toBe(false);
    expect(mayStartProject(turn('council'), council('dm', { capped: true }))).toBe(false);
    // No council behind the wake, or one a project, an automation or another council's wake started.
    expect(mayStartProject(turn('council'), null)).toBe(false);
    for (const trigger of ['project', 'automation', 'council'])
      expect(mayStartProject(turn('council'), council(trigger))).toBe(false);
    // A member asked for that council, or it was for someone else.
    expect(mayStartProject(turn('council'), council('dm', { askedById: 'prn_member' }))).toBe(false);
    expect(mayStartProject(turn('council', { askedById: 'prn_member' }), council('dm'))).toBe(false);
    expect(mayStartProject(turn('council'), council('dm', { onBehalfOfAccountId: 'acc_other' }))).toBe(false);
    expect(
      mayStartProject(
        turn('council', { onBehalfOfAccountId: null }),
        council('dm', { onBehalfOfAccountId: null }),
      ),
    ).toBe(false);
  });
});

describe('mayDraftFromLook', () => {
  const started = new Date('2026-12-07T11:00:00Z');
  const project = {
    state: 'interview' as const,
    brief: {
      goal: 'g',
      audience: 'a',
      outOfScope: 'o',
      constraints: 'c',
      design: 'd',
      success: 's',
    },
    t3ProjectId: 'mcp:project-1',
    repo: 'example/app',
    connectionId: 'con_t3',
    conversationId: 'cnv_one',
    threadRootId: 'msg_root',
    createdAt: started,
  };
  const wake = (extra: Partial<LookWake> = {}): LookWake => ({
    ...turn('t3_thread'),
    conversationId: 'cnv_one',
    threadRootId: 'msg_root',
    ...extra,
  });
  const look = (extra: Partial<LookOrigin> = {}): LookOrigin => ({
    ...turn('dm'),
    conversationId: 'cnv_one',
    threadRootId: 'msg_root',
    messageId: 'msg_answer',
    handedAt: new Date('2026-12-07T11:40:00Z'),
    told: {
      event: 'finished',
      answer: 'The export lives in Finance.',
      plan: false,
      at: '2026-12-07T11:47:00Z',
    },
    job: false,
    connectionId: 'con_t3',
    repo: 'Example/App',
    ...extra,
  });

  it('lets the wake of the look the person’s interview turn handed over draft it', () => {
    expect(mayDraftFromLook(wake(), project, [look()])).toBe(true);
    // The look handed over from the message that opened the project's thread.
    expect(
      mayDraftFromLook(wake({ threadRootId: null }), project, [
        look({ threadRootId: null, messageId: 'msg_root' }),
      ]),
    ).toBe(true);
  });

  it('refuses any other wake, project or look', () => {
    expect(mayDraftFromLook(wake({ trigger: 'project' }), project, [look()])).toBe(false);
    expect(mayDraftFromLook(wake({ askedById: 'prn_member' }), project, [look()])).toBe(false);
    expect(mayDraftFromLook(wake({ capped: true }), project, [look()])).toBe(false);
    expect(mayDraftFromLook(wake({ threadRootId: 'msg_other' }), project, [look()])).toBe(false);
    expect(mayDraftFromLook(wake(), { ...project, state: 'roadmap' }, [look()])).toBe(false);
    expect(mayDraftFromLook(wake(), { ...project, brief: { ...project.brief, goal: '' } }, [look()])).toBe(
      false,
    );
    expect(mayDraftFromLook(wake(), project, [])).toBe(false);
    for (const trigger of ['automation', 'project', 'council', 't3_thread'])
      expect(mayDraftFromLook(wake(), project, [look({ trigger })])).toBe(false);
    expect(mayDraftFromLook(wake(), project, [look({ askedById: 'prn_member' })])).toBe(false);
    expect(mayDraftFromLook(wake(), project, [look({ onBehalfOfAccountId: 'acc_other' })])).toBe(false);
    expect(mayDraftFromLook(wake(), project, [look({ threadRootId: 'msg_other' })])).toBe(false);
    // Handed over before the project started: not the interview's look.
    expect(mayDraftFromLook(wake(), project, [look({ handedAt: new Date('2026-12-07T10:00:00Z') })])).toBe(
      false,
    );
    // A look at another repository, through another T3 Code, or whose repository isn't known.
    expect(mayDraftFromLook(wake(), project, [look({ repo: 'example/other' })])).toBe(false);
    expect(mayDraftFromLook(wake(), project, [look({ connectionId: 'con_other' })])).toBe(false);
    expect(mayDraftFromLook(wake(), project, [look({ repo: null })])).toBe(false);
    expect(mayDraftFromLook(wake(), project, [look({ repo: '' })])).toBe(false);
  });

  it('refuses a wake that doesn’t bring the look’s answer back', () => {
    const told = look().told as NonNullable<LookOrigin['told']>;
    // The look asks a question or for a permission: the person answers it first.
    for (const event of ['asks', 'approval', 'finish'] as const)
      expect(mayDraftFromLook(wake(), project, [look({ told: { ...told, event } })])).toBe(false);
    expect(mayDraftFromLook(wake(), project, [look({ told: { ...told, answer: null } })])).toBe(false);
    expect(mayDraftFromLook(wake(), project, [look({ told: { ...told, plan: true } })])).toBe(false);
    expect(mayDraftFromLook(wake(), project, [look({ told: null })])).toBe(false);
    // An end from before this hand-over was handed.
    expect(mayDraftFromLook(wake(), project, [look({ told: { ...told, at: '2026-12-07T11:30:00Z' } })])).toBe(
      false,
    );
    // Another hand-over of the interview: a job with a finish line, a council's or a checklist's thread.
    expect(mayDraftFromLook(wake(), project, [look({ job: true })])).toBe(false);
  });
});
