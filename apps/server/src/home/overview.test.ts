import { describe, expect, it } from 'vitest';
import { inboxBody } from './overview';

describe('an approval’s Inbox words', () => {
  it('puts a connection call’s warning first, where Yes is offered', () => {
    const r = { explainer: 'Victron Energy always asks you before this.', summary: '' };
    expect(
      inboxBody({
        ...r,
        call_lines: ['Turn the inverter/charger off (unit 227)', 'Whatever it powers loses power.'],
      }),
    ).toBe('Whatever it powers loses power. Victron Energy always asks you before this.');
    // No warning, or not a connection call: the explainer alone.
    expect(inboxBody({ ...r, call_lines: ['Set ESS to optimized'] })).toBe(r.explainer);
    expect(inboxBody({ ...r, call_lines: null })).toBe(r.explainer);
    expect(inboxBody({ explainer: '', summary: 'Deploy to staging.', call_lines: null })).toBe(
      'Deploy to staging.',
    );
  });
});
