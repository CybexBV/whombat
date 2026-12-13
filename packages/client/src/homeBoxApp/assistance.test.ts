/**
 * What the optional help pages say: the original decision stays unknown when it is missing, private or unrecognised,
 * a suggestion's reason gives the reported days and the quarter hour, the permission's end is in Home's clock, and a
 * report with a part the apps don't know is never drawn.
 */
import { describe, expect, it } from 'vitest';
import {
  type AssistanceDecision,
  assistanceAccessEnded,
  assistanceDecisionView,
  assistanceManager,
  assistancePlanSummary,
  assistanceReason,
  assistanceScope,
  assistanceUntil,
  assistanceWhy,
  homeAssistanceWords,
  parseAssistanceReport,
} from './assistance';
import { FAKE_ASSISTANCE_LIGHT, FAKE_ASSISTANCE_PLAN } from './fakeAssistance';

const w = homeAssistanceWords('en');
const nl = homeAssistanceWords('nl');
const decided: AssistanceDecision = {
  trigger: 'time',
  hold: null,
  wanted: true,
  confirmed: true,
  outcome: 'confirmed',
};

describe('assistanceDecisionView', () => {
  it('shows the original trigger, hold, request and result', () => {
    const v = assistanceDecisionView(w, decided);
    expect(v.kind).toBe('facts');
    if (v.kind !== 'facts') return;
    expect(v.facts.map((f) => f.value)).toEqual([
      w.decision.triggers.time,
      w.decision.holds.none,
      w.decision.on,
      w.decision.results.confirmedOn,
    ]);
    expect(v.waiting).toBe(false);
  });

  it('says a request that has no reply yet is waiting, and a manual hold skipped it', () => {
    const waiting = assistanceDecisionView(w, { ...decided, confirmed: null, outcome: 'sent' });
    expect(waiting.kind === 'facts' && waiting.waiting).toBe(true);
    expect(waiting.kind === 'facts' && waiting.facts[3]?.value).toBe(w.decision.results.waiting);
    const held = assistanceDecisionView(w, {
      ...decided,
      hold: 'backed_off',
      confirmed: null,
      outcome: 'skipped',
    });
    expect(held.kind === 'facts' && held.facts[1]?.value).toBe(w.decision.holds.manual);
    expect(held.kind === 'facts' && held.facts[3]?.value).toBe(w.decision.results.skipped);
  });

  it('keeps a missing, private or unrecognised explanation unknown', () => {
    expect(assistanceDecisionView(w, null).kind).toBe('unknown');
    expect(assistanceDecisionView(w, { ...decided, trigger: 'flag_change' }).kind).toBe('unknown');
    expect(assistanceDecisionView(w, { ...decided, hold: 'cooldown' }).kind).toBe('unknown');
  });

  it('never reads a reply that confirmed a different state as the one asked for', () => {
    const v = assistanceDecisionView(w, { ...decided, confirmed: false });
    expect(v.kind === 'facts' && v.facts[3]?.value).toBe(w.decision.results.confirmedOff);
  });
});

describe('the suggestion and the permission', () => {
  it('gives the reported days and the quarter hour, never single moments', () => {
    const two = assistanceWhy(w, {
      review: 'r',
      expires: '2026-12-12T19:45:30.000Z',
      daysObserved: 2,
      plan: FAKE_ASSISTANCE_PLAN,
    });
    expect(two.title).toContain('21:00');
    expect(two.detail).toContain('21:00');
    expect(two.detail).toContain('21:15');
    expect(two.days).toContain('2');
    const three = assistanceWhy(nl, {
      review: 'r',
      expires: '2026-12-12T19:45:30.000Z',
      daysObserved: 3,
      plan: { at: '23:45', days: 'every', on: true },
    });
    expect(three.detail).toContain('00:00');
    expect(three.detail).toContain(nl.proposal.turnedOn);
  });

  it('ends the permission in Home’s clock', () => {
    const until = assistanceUntil(w, '2026-12-19T19:45:00.000Z', {
      locale: 'en',
      timeZone: 'Europe/Amsterdam',
    });
    expect(until).toContain('19 Dec');
    expect(until).toContain('20:45');
  });

  it('names the light with its room, and the schedule with its days and action', () => {
    expect(assistanceScope(w, FAKE_ASSISTANCE_LIGHT)).toContain('Reading lamp');
    expect(assistancePlanSummary(w, FAKE_ASSISTANCE_PLAN)).toContain(w.plan.every);
    expect(assistancePlanSummary(w, FAKE_ASSISTANCE_PLAN)).toContain(w.act.turnOff);
  });

  it('gives a member the explanation only, and names a conflict first', () => {
    const report = { light: FAKE_ASSISTANCE_LIGHT, conflict: null, decision: null, proposal: null };
    expect(assistanceReason(w, report, false)).toBe(w.report.member);
    expect(assistanceReason(w, report, true)).toBe(w.report.none);
    expect(assistanceReason(w, { ...report, conflict: 'another_routine' }, false)).toBe(w.report.conflict);
    expect(assistanceManager('admin')).toBe(true);
    expect(assistanceManager('member')).toBe(false);
    expect(assistanceManager(null)).toBe(false);
  });
});

describe('parseAssistanceReport', () => {
  const good = {
    light: FAKE_ASSISTANCE_LIGHT,
    conflict: null,
    decision: decided,
    proposal: {
      review: 'r1',
      expires: '2026-12-12T19:45:30.000Z',
      daysObserved: 2,
      plan: FAKE_ASSISTANCE_PLAN,
    },
  };

  it('takes a whole report', () => {
    expect(parseAssistanceReport(good)).not.toBeNull();
  });

  it('draws nothing of a report with a part it doesn’t know', () => {
    expect(parseAssistanceReport({ ...good, conflict: 'maybe' })).toBeNull();
    expect(parseAssistanceReport({ ...good, decision: { ...decided, outcome: 'done' } })).toBeNull();
    expect(parseAssistanceReport({ ...good, proposal: { ...good.proposal, daysObserved: 1 } })).toBeNull();
    expect(
      parseAssistanceReport({
        ...good,
        proposal: { ...good.proposal, plan: { ...FAKE_ASSISTANCE_PLAN, at: '24:00' } },
      }),
    ).toBeNull();
    expect(parseAssistanceReport({ ...good, light: { value: 'x', room: '', name: 'Lamp' } })).toBeNull();
  });
});

describe('assistanceAccessEnded', () => {
  it('ends on a refusal, a removal or a new role, not on a dropped connection', () => {
    expect(assistanceAccessEnded({ phase: 'refused', refusal: { reason: 'unknown_device' } } as never)).toBe(
      true,
    );
    expect(
      assistanceAccessEnded({ phase: 'closed', why: 'role_changed', since: '', retryAt: null } as never),
    ).toBe(true);
    expect(
      assistanceAccessEnded({ phase: 'closed', why: 'dropped', since: '', retryAt: null } as never),
    ).toBe(false);
    expect(assistanceAccessEnded({ phase: 'connecting' })).toBe(false);
    expect(assistanceAccessEnded(null)).toBe(false);
  });
});
