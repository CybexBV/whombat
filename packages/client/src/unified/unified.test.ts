import { describe, expect, it } from 'vitest';
import { splitNudgeFor } from './purpose';

describe('purpose cards, motivation, and split nudges', () => {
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
