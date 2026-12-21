import { SETTINGS_PAGE_IDS } from '@whombat/client';
import { describe, expect, it } from 'vitest';
import {
  assistantTarget,
  detailTarget,
  movedPartPath,
  PAGE_ROUTES,
  pageAppPath,
  pageOfRoute,
  phonePagesHere,
  type SettingsListFacts,
  settingsListRows,
  settingsListSections,
  settingsMenuSections,
  settingsNeeds,
  settingsSubRows,
} from './pages';

const managed = phonePagesHere({ managed: true, news: false, screens: false });
const base: SettingsListFacts = { pages: managed, agent: 'Dusty' };
const claude = { name: 'Claude Code', tone: 'ok' as const, status: 'Signed in', trouble: false };
const chatgpt = { name: 'ChatGPT', tone: 'mut' as const, status: 'Not signed in', trouble: false };

describe('the pages a phone shows', () => {
  it('has every shared page a screen of its own', () => {
    const phone = SETTINGS_PAGE_IDS;
    expect(Object.keys(PAGE_ROUTES).sort()).toEqual([...phone].sort());
    expect(new Set(Object.values(PAGE_ROUTES)).size).toBe(phone.length);
  });

  it('opens Finance for its owner even before it is enabled', () => {
    const here = { managed: true, news: false, screens: false, owner: true, finance: true };
    expect(phonePagesHere(here)).toContain('finance');
    expect(phonePagesHere({ ...here, owner: false })).not.toContain('finance');
    expect(phonePagesHere({ ...here, managed: false })).not.toContain('finance');
    expect(pageOfRoute(PAGE_ROUTES.finance)).toBe('finance');
    expect(pageAppPath('finance')).toBe('settings/finance');
    expect(phonePagesHere({ ...here, finance: false })).not.toContain('finance');
  });

  it('leaves Notifications and Shared links out of the demo world, News and Screens where they apply', () => {
    const demo = phonePagesHere({ managed: false, news: false, screens: false });
    expect(demo).not.toContain('notifications');
    expect(demo).not.toContain('links');
    expect(managed).toContain('notifications');
    expect(managed).toContain('links');
    expect(managed).not.toContain('news');
    expect(managed).not.toContain('screens');
    const all = phonePagesHere({ managed: true, news: true, screens: true });
    expect(all).toContain('news');
    expect(all).toContain('screens');
  });
});

describe('the list’s rows', () => {
  it('a row per page, under the four headings, in the shared order', () => {
    const rows = settingsListRows(base);
    expect(rows.map((r) => r.page)).toEqual(managed);
    const sections = settingsListSections(rows, 'Dusty');
    expect(sections.map((s) => s.heading)).toEqual(['you', 'assistant', 'connected', 'whombat']);
    expect(sections[1]?.title).toContain('Dusty');
    expect(rows.find((r) => r.page === 'assistant')?.title).toBe('Personalization');
    // A search that leaves a heading empty leaves the heading out.
    expect(
      settingsListSections(
        rows.filter((r) => r.page === 'network'),
        'Dusty',
      ).map((s) => s.heading),
    ).toEqual(['whombat']);
  });

  it('shows the menu’s pages under their headings, and a search finds the pages inside them as shortcuts', () => {
    const rows = settingsListRows(base);
    const menu = settingsMenuSections(rows, 'Dusty', '');
    const ids = menu.flatMap((s) => s.rows.map((r) => r.page));
    expect(ids).toEqual([
      'profile',
      'notifications',
      'security',
      'assistant',
      'ai',
      'may',
      'network',
      'backups',
      'updates',
      'help',
    ]);
    expect(menu.map((s) => s.heading)).toEqual(['you', 'assistant', 'whombat']);
    const found = settingsMenuSections(rows, 'Dusty', 'shared links');
    expect(found[0]).toMatchObject({ heading: 'shortcuts', title: 'Shortcuts' });
    expect(found[0]?.rows.map((r) => r.page)).toContain('links');
    expect(settingsMenuSections(rows, 'Dusty', 'memory')[0]?.rows[0]).toMatchObject({
      page: 'assistant',
      target: 'memory',
    });
    expect(settingsMenuSections(rows, 'Dusty', 'zzzz')).toEqual([]);
  });

  it('lists the pages inside a page of the menu, only those here', () => {
    const rows = settingsListRows({
      ...base,
      pages: phonePagesHere({ managed: true, news: true, screens: true }),
    });
    expect(settingsSubRows(rows, 'network').map((r) => r.page)).toEqual([
      'connections',
      'screens',
      'hardware',
      'news',
    ]);
    expect(settingsSubRows(rows, 'security').map((r) => r.page)).toEqual(['links']);
    expect(settingsSubRows(rows, 'help').map((r) => r.page)).toEqual(['status']);
    expect(
      settingsSubRows(
        settingsListRows({ ...base, pages: phonePagesHere({ managed: false, news: false, screens: false }) }),
        'security',
      ),
    ).toEqual([]);
  });

  it('says how the AI sign-in, the connections, the update, the backups and the screens stand', () => {
    const rows = settingsListRows({
      ...base,
      pages: phonePagesHere({ managed: true, news: false, screens: true }),
      ai: [claude, chatgpt],
      connections: { value: 'Hetzner Cloud needs you', tone: 'warn' },
      overview: {
        needsYou: [],
        glance: [
          { key: 'update', part: 'about', dot: 'ok', title: 'About', state: 'Up to date' },
          { key: 'backups', part: 'backups', dot: 'ok', title: 'Backed up' },
        ],
      },
      screens: '3 screens',
    });
    const row = (page: string) => rows.find((r) => r.page === page);
    expect(row('ai')).toMatchObject({ line: 'Claude Code signed in', tone: null });
    expect(row('connections')).toMatchObject({ tone: 'warn', label: 'Connections, Hetzner Cloud needs you' });
    expect(row('updates')).toMatchObject({ line: 'Up to date', tone: null });
    expect(row('backups')).toMatchObject({ line: 'Backed up', tone: null });
    expect(row('screens')?.line).toBe('3 screens');
    // A page without news says what it holds.
    expect(row('network')?.line).toBe(settingsListRows(base).find((r) => r.page === 'network')?.line);
  });

  it('says “Update ready” on Updates while an update waits for a yes, and the demo on How it’s doing', () => {
    const rows = settingsListRows({ ...base, overview: { needsYou: [], glance: [] }, ready: '0.312.0' });
    expect(rows.find((r) => r.page === 'updates')).toMatchObject({ line: 'Update ready', tone: 'warn' });
    const demo = settingsListRows({ ...base, demo: true });
    expect(demo.find((r) => r.page === 'status')?.line).toBeTruthy();
    expect(demo.find((r) => r.page === 'status')?.line).not.toBe(
      settingsListRows(base).find((r) => r.page === 'status')?.line,
    );
  });
});

describe('what needs you, above the list', () => {
  it('worst first, each opening the page that fixes it, once each', () => {
    const needs = settingsNeeds({
      ...base,
      ai: [claude, { ...chatgpt, tone: 'warn', trouble: true, status: 'Sign-in expired' }],
      overview: {
        needsYou: [
          {
            key: 'backups',
            part: 'backups',
            dot: 'warn',
            title: 'Backups aren’t set up',
            meta: 'Nothing is copied',
          },
          { key: 'passkey', part: 'devices', dot: 'warn', title: 'Add a passkey' },
        ],
        glance: [
          { key: 'update', part: 'about', dot: 'bad', title: 'About', state: 'The last update didn’t work' },
          { key: 'backups', part: 'backups', dot: 'warn', title: 'Unprotected' },
          { key: 'devices', part: 'devices', dot: 'ok', title: '2 devices' },
        ],
      },
    });
    expect(needs.map((n) => [n.key, n.page, n.dot])).toEqual([
      ['update', 'updates', 'bad'],
      ['backups', 'backups', 'warn'],
      ['passkey', 'security', 'warn'],
      ['ai', 'ai', 'warn'],
    ]);
    expect(needs[0]?.title).toBe('The last update didn’t work');
    // Its line says what it is about, then where it opens.
    expect(needs[1]?.line).toBe('Nothing is copied · Backups');
    expect(needs[1]?.label).toBe('Backups aren’t set up, Nothing is copied · Backups');
  });

  it('“Update ready” while an update waits for a yes, and only pages the phone shows', () => {
    const ready = settingsNeeds({ ...base, overview: { needsYou: [], glance: [] }, ready: '0.312.0' });
    expect(ready.map((n) => [n.key, n.title, n.page])).toEqual([['update', 'Update ready', 'updates']]);
    const elsewhere = settingsNeeds({
      ...base,
      pages: managed.filter((p) => p !== 'connections'),
      connections: { value: 'Hetzner Cloud needs you', tone: 'warn' },
    });
    expect(elsewhere).toEqual([]);
  });
});

describe('which page a screen is', () => {
  it('a page, a screen under one, an older name, or none', () => {
    expect(pageOfRoute('SettingsNetwork')).toBe('network');
    expect(pageOfRoute('Devices')).toBe('security');
    expect(pageOfRoute('AuditLog')).toBe('security');
    expect(pageOfRoute('Whombat')).toBe('status');
    expect(pageOfRoute('WhombatHardware')).toBe('hardware');
    expect(pageOfRoute('Spend')).toBe('ai');
    expect(pageOfRoute('SettingsAdvancedPart', { part: 'running' })).toBe('status');
    expect(pageOfRoute('SettingsAdvancedPart', { part: 'keys' })).toBe('may');
    expect(pageOfRoute('SettingsAdvancedPart', { part: 'ai' })).toBe('ai');
    expect(pageOfRoute('Conversation')).toBeNull();
  });
});

describe('older places', () => {
  it('a page’s address on the phone, and a detail page on it', () => {
    expect(pageAppPath('network')).toBe('settings/network');
    expect(pageAppPath('assistant', 'memory')).toBe('settings/agent?part=memory');
    // Council's old part is gone: the assistant's page itself.
    expect(pageAppPath('assistant', 'council')).toBe('settings/agent');
    expect(pageAppPath('assistant', 'nope')).toBe('settings/agent');
    expect(pageAppPath('ai', 'machine')).toBe('settings/advanced/ai');
    expect(pageAppPath('security', 'audit')).toBe('log');
    expect(pageAppPath('status', 'running')).toBe('settings/advanced/running');
    expect(pageAppPath('skills', undefined, 'prompts')).toBe('settings/prompts');
    expect(pageAppPath('backups')).toBe('settings/whombat/backups');
    expect(pageAppPath('screens')).toBe('settings/screen');
  });

  it('parts that left Settings open where they are now', () => {
    expect(movedPartPath('advanced', 'spend')).toBe('spend');
    expect(movedPartPath('advanced', 'network')).toBe('vault');
    expect(movedPartPath('advanced', 'schedules')).toBe('automations');
    expect(movedPartPath('advanced', 'feedback')).toBe('settings/connections/account/feedback');
    expect(movedPartPath('agent', 'keys', 'deploy')).toBe('settings/advanced/keys?key=deploy');
    // A key that doesn't look like one is left out of the address.
    expect(movedPartPath('agent', 'keys', 'Keys <b>')).toBe('settings/advanced/keys');
    expect(movedPartPath('may', undefined, 'deploy')).toBe('settings/advanced/keys?key=deploy');
    expect(movedPartPath('spend', undefined)).toBe('spend');
    expect(movedPartPath('agent', 'memory')).toBeNull();
    expect(movedPartPath('network', undefined)).toBeNull();
  });

  it('an older part of the assistant’s page opens its place now', () => {
    expect(assistantTarget('notes', { looksAhead: true })).toEqual({ kind: 'detail', part: 'memory' });
    expect(assistantTarget('ahead', { looksAhead: true })).toEqual({ kind: 'detail', part: 'ahead' });
    expect(assistantTarget('ahead', { looksAhead: false })).toEqual({ kind: 'page' });
    expect(assistantTarget('name', { looksAhead: false })).toEqual({ kind: 'detail', part: 'name' });
    expect(assistantTarget('talk', { looksAhead: false })).toEqual({ kind: 'detail', part: 'talk' });
    expect(pageAppPath('assistant', 'talk')).toBe('settings/agent?part=talk');
    expect(assistantTarget('model', { looksAhead: true })).toEqual({
      kind: 'elsewhere',
      route: { name: 'SettingsAi' },
    });
    expect(assistantTarget('may', { looksAhead: true })).toEqual({
      kind: 'elsewhere',
      route: { name: 'SettingsMay' },
    });
    expect(assistantTarget('may', { looksAhead: true }, 'deploy')).toMatchObject({
      route: { name: 'SettingsAdvancedPart', params: { part: 'keys', key: 'deploy' } },
    });
    expect(assistantTarget('services', { looksAhead: true })).toMatchObject({
      route: { params: { part: 'running' } },
    });
    expect(assistantTarget('schedules', { looksAhead: true })).toMatchObject({
      route: { name: 'Tabs', params: { screen: 'Automations' } },
    });
    expect(assistantTarget(undefined, { looksAhead: true })).toEqual({ kind: 'page' });
    expect(assistantTarget('council', { looksAhead: true })).toEqual({ kind: 'page' });
  });

  it('a detail page’s old address: its page, or where it is now', () => {
    expect(detailTarget('ai')).toEqual({ kind: 'machine' });
    expect(detailTarget('running')).toEqual({ kind: 'running' });
    expect(detailTarget('keys')).toEqual({ kind: 'keys' });
    expect(detailTarget('model')).toMatchObject({ route: { name: 'SettingsAi' } });
    expect(detailTarget('audit')).toMatchObject({ route: { name: 'AuditLog' } });
    expect(detailTarget('nope')).toMatchObject({ route: { name: 'Tabs', params: { screen: 'Settings' } } });
  });
});
