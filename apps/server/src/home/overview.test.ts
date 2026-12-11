import { describe, expect, it } from 'vitest';
import { inboxApprovalActions, inboxBody } from './overview';

describe('an approval’s Inbox words', () => {
  it('puts a connection call’s warning first, where Yes is offered', () => {
    const r = { explainer: 'Victron Energy always asks you before this.', summary: '' };
    expect(
      inboxBody({
        ...r,
        own_lines: ['Turn the inverter/charger off (unit 227)', 'Whatever it powers loses power.'],
      }),
    ).toBe('Whatever it powers loses power. Victron Energy always asks you before this.');
    // No warning, or not a connection call: the explainer alone.
    expect(inboxBody({ ...r, own_lines: ['Set ESS to optimized'] })).toBe(r.explainer);
    expect(inboxBody({ ...r, own_lines: null })).toBe(r.explainer);
    expect(inboxBody({ explainer: '', summary: 'Deploy to staging.', own_lines: null })).toBe(
      'Deploy to staging.',
    );
  });
});

describe('an approval’s Inbox buttons', () => {
  it('take no yes when the row can’t show all of its lines', () => {
    const later = new Date('2026-12-07T22:00:00.000Z');
    expect(inboxApprovalActions('Short.', later).map((a) => a.kind)).toEqual([
      'approve',
      'approve_later',
      'decline',
    ]);
    expect(inboxApprovalActions('x'.repeat(601), later).map((a) => a.kind)).toEqual(['decline']);
  });

  it('ask a fix card Fix it or Not now, never tonight', () => {
    const later = new Date('2026-12-07T22:00:00.000Z');
    const fix = inboxApprovalActions('Short.', later, 'en', 'fix');
    expect(fix.map((a) => [a.kind, a.label])).toEqual([
      ['approve', 'Fix it'],
      ['decline', 'Not now'],
    ]);
    expect(inboxApprovalActions('Short.', later, 'nl', 'fix').map((a) => a.label)).toEqual([
      'Oplossen',
      'Niet nu',
    ]);
  });
});
