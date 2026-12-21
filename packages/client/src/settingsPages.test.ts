import { describe, expect, it } from 'vitest';
import {
  matchSettingsPages,
  matchSettingsShortcuts,
  olderSettingsPlace,
  SETTINGS_PAGE_IDS,
  settingsDetailsHere,
  settingsDetailWords,
  settingsHeadingWords,
  settingsMenuPages,
  settingsPagesHere,
  settingsPageWords,
  settingsParentPage,
} from './settingsPages';

describe('Settings as one list of pages', () => {
  it('finds controls directly without offering owner shortcuts to members', () => {
    const find = (text: string, locale = 'en') =>
      matchSettingsShortcuts(SETTINGS_PAGE_IDS, 'Neo', text, locale).map((x) => x.target);
    expect(find('memory')).toEqual(['memory']);
    expect(find('model pref')).toEqual(['model']);
    expect(find('stille uren', 'nl')).toEqual(['quiet']);
    expect(find('audit')).toEqual(['audit']);
    expect(matchSettingsShortcuts(['notifications', 'security'], 'Neo', 'audit')).toEqual([]);
  });

  it('names every page in English and Dutch, the assistant by its name', () => {
    expect(new Set(SETTINGS_PAGE_IDS).size).toBe(SETTINGS_PAGE_IDS.length);
    expect(settingsHeadingWords('neo').assistant).toBe('Neo');
    for (const locale of ['en', 'nl']) {
      const words = settingsPageWords('neo', locale);
      for (const id of SETTINGS_PAGE_IDS) {
        expect(words[id].title).not.toMatch(/settings\.page|\{/);
        expect(words[id].line).not.toBe('');
        expect(words[id].terms).not.toBe('');
      }
      expect(words.assistant.terms).toContain('Neo');
      expect(words.may.terms).toContain('Neo');
      for (const d of Object.values(settingsDetailWords('neo', locale))) expect(d.title).not.toMatch(/\{/);
    }
  });

  it('shows only the main destinations, keeping every eligible page reachable', () => {
    const menu = settingsMenuPages(SETTINGS_PAGE_IDS);
    expect(menu).toEqual([
      'profile',
      'notifications',
      'security',
      'people',
      'assistant',
      'ai',
      'may',
      'network',
      'backups',
      'updates',
      'help',
    ]);
    for (const id of SETTINGS_PAGE_IDS) expect(menu).toContain(settingsParentPage(id));
    const member = settingsPagesHere({ managed: true, screens: true, news: true, member: true });
    expect(settingsMenuPages(member)).toEqual(['profile', 'notifications', 'security']);
    expect(matchSettingsPages(member, settingsPageWords('Dusty'), 'dark')).toEqual(['look']);
    expect(matchSettingsPages(member, settingsPageWords('Dusty'), 'finance')).toEqual([]);
  });

  it('leaves out what a Whombat doesn’t have', () => {
    const all = settingsPagesHere({
      managed: true,
      news: true,
      screens: true,
      people: true,
      finance: true,
    });
    expect(all).toEqual([...SETTINGS_PAGE_IDS]);
    const fewer = settingsPagesHere({ managed: false, news: false, screens: false });
    expect(fewer).not.toContain('links');
    expect(fewer).not.toContain('news');
    expect(fewer).not.toContain('screens');
    expect(fewer).not.toContain('people');
    // Finance only for the owner of a box that speaks it; never a member's.
    expect(fewer).not.toContain('finance');
    expect(
      settingsPagesHere({ managed: true, news: false, screens: false, finance: true, member: true }),
    ).not.toContain('finance');
    expect(settingsDetailsHere('assistant', { looksAhead: false })).toEqual(['memory']);
    expect(settingsDetailsHere('status', { services: false })).toEqual([]);
  });

  it('finds pages by their old names too', () => {
    const words = settingsPageWords('Dusty');
    const find = (q: string) => matchSettingsPages(SETTINGS_PAGE_IDS, words, q);
    expect(find('tailscale')).toEqual(['network']);
    expect(find('wifi')).toEqual(['network']);
    expect(find('passkeys')).toEqual(['security']);
    expect(find('dark')).toEqual(['look']);
    expect(find('advanced')).toEqual(expect.arrayContaining(['ai', 'skills']));
    expect(find('')).toHaveLength(SETTINGS_PAGE_IDS.length);
    expect(find('nothing-like-this')).toEqual([]);
    expect(matchSettingsPages(SETTINGS_PAGE_IDS, settingsPageWords('Dusty', 'nl'), 'stille uren')).toEqual([
      'notifications',
    ]);
  });

  it('sends every older address to its page', () => {
    expect(olderSettingsPlace({ part: 'devices', hash: 'passkeys' })).toEqual({
      page: 'security',
      hash: 'passkeys',
    });
    expect(olderSettingsPlace({ part: 'prompts' })).toEqual({ page: 'skills', hash: 'prompts' });
    expect(olderSettingsPlace({ tab: 'agent', part: 'notes' })).toEqual({
      page: 'assistant',
      part: 'memory',
    });
    expect(olderSettingsPlace({ tab: 'agent', part: 'model' })).toEqual({ page: 'ai', hash: 'model' });
    expect(olderSettingsPlace({ tab: 'appliance' })).toEqual({ page: 'status' });
    expect(olderSettingsPlace({ tab: 'appliance', hash: 'tailscale' })).toEqual({
      page: 'network',
      hash: 'tailscale',
    });
    expect(olderSettingsPlace({ tab: 'appliance', section: 'about' })).toEqual({ page: 'updates' });
    expect(olderSettingsPlace({ tab: 'appliance', section: 'about', hash: 'hardware' })).toEqual({
      page: 'hardware',
      hash: 'hardware',
    });
    expect(olderSettingsPlace({ tab: 'appliance', section: 'backups', hash: 'set-up' })).toEqual({
      page: 'backups',
      hash: 'set-up',
    });
    expect(olderSettingsPlace({ tab: 'appliance', section: 'screen' })).toEqual({ page: 'screens' });
    expect(olderSettingsPlace({ tab: 'advanced' })).toBe('home');
    expect(olderSettingsPlace({ tab: 'advanced', part: 'audit' })).toEqual({
      page: 'security',
      part: 'audit',
    });
    expect(olderSettingsPlace({ tab: 'advanced', part: 'ai' })).toEqual({ page: 'ai', part: 'machine' });
    expect(olderSettingsPlace({ tab: 'advanced', part: 'network' })).toEqual({
      page: 'may',
      hash: 'local-network',
    });
    // Usage, GitHub and the schedules are places of their own: the caller keeps or sends them.
    expect(olderSettingsPlace({ tab: 'advanced', part: 'spend' })).toBeNull();
    expect(olderSettingsPlace({ tab: 'advanced', part: 'github' })).toBeNull();
    expect(olderSettingsPlace({ tab: 'phone' })).toEqual({ page: 'security', part: 'phone' });
    // A current page isn't an older address.
    expect(olderSettingsPlace({ tab: 'network' })).toBeNull();
  });
});
