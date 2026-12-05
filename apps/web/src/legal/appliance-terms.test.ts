import { APPLIANCE_TERMS_VERSION } from '@whombat/control-contracts';
import { describe, expect, it } from 'vitest';
import text from './appliance-terms.md?raw';
import { LEGAL_PAGES } from './LegalPage';

// What every legal page shares (version line, links, seller, no owner or member words) is checked once over all
// pages in terms-of-service.test.ts.
describe('the Whombat Appliance Terms (LC-17, LC-20)', () => {
  it('are served and name the version a claim sends', () => {
    expect(LEGAL_PAGES['/legal/appliance-terms']).toBe(text);
    expect(APPLIANCE_TERMS_VERSION).toBe('2026-11-22');
    expect(text).toContain(`Version \`${APPLIANCE_TERMS_VERSION}\``);
  });

  it('leave the AGPL-3.0 whole and work without Whombat Link', () => {
    expect(text).toContain('**Cybex BV**');
    expect(text).toContain('GNU Affero General Public License');
    expect(text).toContain('limits the rights the AGPL-3.0 gives you');
    expect(text).toContain('**works fully without Whombat Link**');
    expect(text).toContain('Tailscale or Headscale');
    for (const channel of ['**Production**', '**Beta**', '**Ask before updating**'])
      expect(text).toContain(channel);
    expect(text).toMatch(/consumer\s+law/);
    for (const gone of [
      /reverse engineer/i,
      /decompile/i,
      /licensed, not sold/i,
      /copy the appliance software/i,
      /organization's/i,
      /licence\b.*14 days/i,
      /features .* pause/i,
      /can't postpone/i,
      /\bteam\b/i,
    ])
      expect(text).not.toMatch(gone);
  });

  it('keep remote help off unless you turn it on, and list only the keys a Whombat has', () => {
    expect(text).toContain('## 7. Remote help');
    expect(text).not.toContain('no remote access');
    expect(text).toContain('**no standing vendor login**');
    expect(text).toContain('**stop remote help at');
    expect(text).toContain("**one person's device**");
    expect(text).toContain('straight from Anthropic');
    expect(text).toContain('**passkey**');
    expect(text).toContain('**recovery kit**');
    expect(text).not.toContain('disk recovery key');
    expect(text).toContain('## Attachment A.');
    expect(text).toContain('Open RAIL-M');
  });
});
