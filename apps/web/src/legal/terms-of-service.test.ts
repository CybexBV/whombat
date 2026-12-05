import { describe, expect, it } from 'vitest';
import { LEGAL_PAGES, SELLER_LINE } from './LegalPage';
import { parseLegal } from './legal';
import text from './terms-of-service.md?raw';

describe('every legal page', () => {
  it('is final, versioned, names the seller and links only absolutely', () => {
    const pages = Object.values(LEGAL_PAGES);
    expect(pages).toContain(text);
    // Every legal page shows this line under its text, the terms people accepted too.
    for (const fact of ['James Cookstraat 12G', '7825 AN Emmen', 'KvK 77711815', 'NL861104432B01'])
      expect(SELLER_LINE).toContain(fact);
    for (const page of pages) {
      expect(page).not.toMatch(/DRAFT|-draft|lawyer|legal review|John Pals/);
      expect(page).toMatch(/^> Version `\d{4}-\d{2}-\d{2}`\./);
      expect(parseLegal(page).filter((b) => b.type === 'heading' && b.level === 1)).toHaveLength(1);
      // A Whombat is one person's: no page speaks of owners and members.
      expect(page).not.toMatch(/\bowners?\b|\bmembers?\b/i);
      for (const fact of ['James Cookstraat 12G', 'NL861104432B01']) expect(page).toContain(fact);
      // Relative links would fall back to text.
      const links = [...page.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map((m) => m[1]);
      for (const href of links) expect(href).toMatch(/^(https:\/\/|mailto:)/);
    }
  });
});

describe('the Whombat Terms of Service (AP-166)', () => {
  it('are version 2026-11-22, for people and businesses, with Whombat Link the only thing to pay for', () => {
    expect(text).toContain('Version `2026-11-22`');
    expect(text).toContain('**people and businesses**');
    expect(text).toContain('Whombat Link is the only part of the service you pay for.');
    expect(text).toContain('Prices include VAT.');
    expect(text).toMatch(/consumer\s+law/);
    expect(text).toContain('There is no standing vendor login.');
    expect(text).toContain('nothing in these terms limits the rights it gives you');
    for (const gone of [
      /not for consumers/i,
      /exclude VAT/i,
      /your organization/i,
      /\bteam\b/i,
      /licence check|technical protection/,
    ])
      expect(text).not.toMatch(gone);
  });
});
