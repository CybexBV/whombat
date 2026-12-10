import { describe, expect, it } from 'vitest';
import { LEGAL_PAGES } from './LegalPage';
import text from './privacy-policy.md?raw';

// What every legal page shares (version line, links, seller, no owner or member words) is checked once over all
// pages in terms-of-service.test.ts.
describe('the Whombat Privacy Policy (AP-165)', () => {
  it('is served as version 2026-12-09', () => {
    expect(LEGAL_PAGES['/legal/privacy']).toBe(text);
    expect(text).toContain('Version `2026-12-09`');
    expect(text).not.toMatch(/\broles?\b/i);
  });

  it('says what is kept and for how long', () => {
    // The Feedback widget, with both of its storage keys.
    expect(text).toContain('at most 10');
    expect(text).toContain('sign-ins after 30 days');
    expect(text).toContain('`whombat-feedback:trail`');
    expect(text).toContain('`whombat-feedback:` followed by the site');
    // Reports to the Whombat Team, read with OpenAI.
    expect(text).toContain('**Reports to the Whombat Team.**');
    expect(text).toContain('**OpenAI**');
    expect(text).toContain('until 90 days after the report is closed');
    // Whombat Link and where addresses are still seen.
    expect(text).toContain('`<name>.whombat.app`');
    expect(text).toContain('16 February 2027');
    expect(text).toContain('**Cloudflare, Inc.**');
    expect(text).toContain('**Rate-limit counters:** 2 days');
    expect(text).toContain('up to 35 days');
  });

  it('says what Link Backup keeps, where, and when it is deleted', () => {
    expect(text).toContain('**Link Backup.**');
    expect(text).toContain('Object Storage');
    expect(text).toContain('Germany');
    expect(text).toContain('**Link Backup:**');
    expect(text).toContain('30 days');
  });

  it('says a notification’s preview passes through unstored, and where to turn it off', () => {
    expect(text).toContain('without storing or logging it');
    expect(text).toContain('“Show message text in notifications”');
    expect(text).toContain('Apple Push Notification service');
    expect(text).not.toContain('never contains your content');
  });

  it('says remote help is there only while you allow it', () => {
    expect(text).not.toContain('no remote access');
    expect(text).toContain('no standing vendor login');
    expect(text).toContain('**Look and fix**');
    expect(text).toContain('stop it at any time');
  });

  it('names the services a Whombat talks to itself', () => {
    for (const party of [
      '**GitHub**',
      '**Anthropic**',
      "**Let's Encrypt**",
      '**Certificate Transparency logs**',
      '**Cert Spotter**',
      '**Hugging Face**',
      // The weather, the place search and the news (weather-news.md).
      '**MET Norway**',
      '**Nominatim**',
      '**The news sites you choose**',
      '**Apple**',
    ])
      expect(text).toContain(party);
  });
});
