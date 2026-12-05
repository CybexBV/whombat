import { SUBSCRIPTION_TERMS_VERSION } from '@whombat/control-contracts';
import { LINK_PRICE_TEXT, LINK_PRICE_YEAR_TEXT, LINK_TRIAL_BOXES_MAX } from '@whombat/protocol';
import { describe, expect, it } from 'vitest';
import { LEGAL_PAGES } from './LegalPage';
import text from './subscription-terms.md?raw';

// What every legal page shares (version line, links, seller, no owner or member words) is checked once over all
// pages in terms-of-service.test.ts.
describe('the Whombat Subscription Terms (BL-24, AP-128, ENV-13)', () => {
  it('are served and name the version the app sends', () => {
    expect(LEGAL_PAGES['/legal/subscription-terms']).toBe(text);
    expect(SUBSCRIPTION_TERMS_VERSION).toBe('2026-11-22');
    expect(text).toContain(`Version \`${SUBSCRIPTION_TERMS_VERSION}\``);
  });

  it('sell Whombat Link in the EU at the contracts’ prices with VAT, to people and businesses', () => {
    expect(text).toContain(
      `**${LINK_PRICE_TEXT} or ${LINK_PRICE_YEAR_TEXT} for each Whombat**, VAT included`,
    );
    expect(text).toContain('**first month is free');
    expect(text).toContain(`${['one', 'two', 'three'][LINK_TRIAL_BOXES_MAX - 1]} Whombats`);
    expect(text).toContain('**cancel at any time**');
    expect(text).toContain('14 days of your first payment');
    expect(text).toContain('countries of the European Union');
    expect(text).toMatch(/consumer\s+law/);
    expect(text).toContain('AGPL-3.0');
    expect(text).toContain('Tailscale or Headscale');
    // The business plan went with Whombat Link.
    for (const gone of [/€49/, /businesses only/i, /excluding VAT/i, /\borganization\b/i])
      expect(text).not.toMatch(gone);
  });

  it('change the price only from the next payment when a Whombat is added or removed: no prorating', () => {
    const flat = text.replace(/\s+/g, ' ');
    expect(flat).toContain('the new price applies from your next payment');
    expect(flat).toContain('nothing is paid back');
    expect(flat).not.toMatch(/prorat|the difference|comes off your next payment/i);
  });
});
