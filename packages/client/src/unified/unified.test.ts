import { describe, expect, it } from 'vitest';
import { purposeCards, splitNudgeFor, whyMultipleWhombats } from './purpose';

describe('purpose cards, motivation, and split nudges', () => {
  it('provides all 6 purpose cards and 4 why-multiple reasons in EN and NL', () => {
    expect(purposeCards('en')).toHaveLength(6);
    expect(purposeCards('nl')).toHaveLength(6);
    expect(purposeCards('nl').find((c) => c.purpose === 'finance')?.label).toBe('Financiën');
    expect(whyMultipleWhombats('en').points).toHaveLength(4);
    expect(whyMultipleWhombats('nl').points).toHaveLength(4);
  });

  it('produces a localized split nudge when adding Helpdesk, Finance, Software, or Home onto another purpose', () => {
    const nudge = splitNudgeFor('home', { catalogId: 'freshdesk' }, 'Home', 'en');
    expect(nudge?.recommendedPurpose).toBe('helpdesk');
    expect(nudge?.recommendedAccent).toBe('amber');
    expect(nudge?.body).toContain('Home');
    expect(splitNudgeFor('helpdesk', { catalogId: 'freshdesk' }, 'Helpdesk', 'en')).toBeNull();
    expect(splitNudgeFor('homelab', { feature: 'finance' }, 'Homelab', 'en')?.recommendedPurpose).toBe(
      'finance',
    );
    const homeEn = splitNudgeFor('helpdesk', { catalogId: 'homeassistant' }, 'Helpdesk', 'en');
    expect(homeEn?.recommendedPurpose).toBe('home');
    expect(homeEn?.recommendedAccent).toBe('green');
    expect(homeEn?.body).toContain('Helpdesk');
    const homeNl = splitNudgeFor('helpdesk', { catalogId: 'homeassistant' }, 'Helpdesk', 'nl');
    expect(homeNl?.recommendedPurpose).toBe('home');
    expect(homeNl?.body).toContain('Helpdesk');
  });
});
