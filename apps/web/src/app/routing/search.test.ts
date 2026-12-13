import { describe, expect, it } from 'vitest';
import { paneFor } from '../shell/shellState';
import {
  currentSettingsPage,
  isUsageAddress,
  type SettingsSearch,
  settingsRedirect,
  validateBranchSearch,
  validateConversationSearch,
  validateRoomSearch,
  validateSettingsSearch,
} from './search';

describe('search param validators', () => {
  it('only keeps ?tab=files (conversation is the default)', () => {
    expect(validateBranchSearch({ tab: 'files' })).toEqual({ tab: 'files' });
    expect(validateBranchSearch({ tab: 'conversation' })).toEqual({});
    expect(validateBranchSearch({ tab: 'nope', thread: 'm' })).toEqual({ thread: 'm' });
  });

  it('keeps ?file= only on Files changed, as a plain path (AP-664)', () => {
    expect(validateBranchSearch({ tab: 'files', file: 'billing/pdf/format.ts' })).toEqual({
      tab: 'files',
      file: 'billing/pdf/format.ts',
    });
    expect(validateBranchSearch({ file: 'billing/pdf/format.ts' })).toEqual({});
    expect(validateBranchSearch({ tab: 'files', file: 'a\nb' })).toEqual({ tab: 'files' });
    expect(validateBranchSearch({ tab: 'files', file: 'x'.repeat(4097) })).toEqual({ tab: 'files' });
    expect(validateBranchSearch({ tab: 'files', file: 42 })).toEqual({ tab: 'files' });
  });

  it('opens one pane: a plan (and its step) wins over a thread; bad ids are dropped', () => {
    expect(validateConversationSearch({ plan: 'pln_1', step: 'stp_2', thread: 'msg_1' })).toEqual({
      plan: 'pln_1',
      step: 'stp_2',
    });
    expect(validateConversationSearch({ step: 'stp_2', thread: 'msg_1' })).toEqual({ thread: 'msg_1' });
    expect(validateConversationSearch({ plan: 'javascript:x' })).toEqual({});
    expect(validateConversationSearch({ plans: '1', thread: 'msg_1' })).toEqual({ plans: true });
    expect(paneFor({ kind: 'room', room: 'chat' }, { plan: 'pln_1', step: 'stp_2' })).toEqual({
      kind: 'plan',
      planId: 'pln_1',
      stepId: 'stp_2',
    });
    expect(paneFor({ kind: 'run', number: 1 }, { plan: 'pln_1' })).toBeNull();
  });

  it('keeps a room’s thread open under its plan', () => {
    expect(validateRoomSearch({ plan: 'pln_1', thread: 'msg_1' })).toEqual({
      plan: 'pln_1',
      thread: 'msg_1',
    });
    expect(validateRoomSearch({ plan: 'pln_1', thread: 'msg_1', new: '1' })).toEqual({
      plan: 'pln_1',
      thread: 'msg_1',
    });
  });

  it('opens the pins pane with ?pins=1, one pane at a time (essentials-messages.md AP-445)', () => {
    expect(validateConversationSearch({ pins: 'true', thread: 'msg_1', focus: 1 })).toEqual({ pins: 1 });
    expect(validateConversationSearch({ pins: '1', plans: '1' })).toEqual({ plans: true });
    expect(validateConversationSearch({ pins: '1', plan: 'pln_1' })).toEqual({ plan: 'pln_1' });
    expect(validateConversationSearch({ pins: 'no', thread: 'msg_1' })).toEqual({ thread: 'msg_1' });
    expect(paneFor({ kind: 'room', room: 'chat' }, { pins: 1 })).toEqual({ kind: 'pins' });
    expect(paneFor({ kind: 'pr', number: 12 }, { pins: '1' })).toEqual({ kind: 'pins' });
    expect(paneFor({ kind: 'settings' }, { pins: 1 })).toBeNull();
  });
});

describe('settings search', () => {
  it('takes the Vault tab and an open entry only with it (AP-111)', () => {
    expect(validateSettingsSearch({ tab: 'vault', entry: 'vlt_homeassistant' })).toEqual({
      tab: 'vault',
      entry: 'vlt_homeassistant',
    });
    expect(validateSettingsSearch({ tab: 'vault', entry: 'evt_1' })).toEqual({ tab: 'vault' });
    expect(validateSettingsSearch({ tab: 'packs', entry: 'vlt_homeassistant' })).toEqual({ tab: 'packs' });
  });
});

describe('Settings as one list of pages and its older addresses (settings-pages.md)', () => {
  it('takes every page, the older tabs until they are redirected, and nothing else', () => {
    expect(validateSettingsSearch({ tab: 'network' })).toEqual({ tab: 'network' });
    expect(validateSettingsSearch({ tab: 'help' })).toEqual({ tab: 'help' });
    expect(validateSettingsSearch({ tab: 'you' })).toEqual({ tab: 'you' });
    expect(validateSettingsSearch({ tab: 'agent' })).toEqual({ tab: 'agent' });
    expect(validateSettingsSearch({ tab: 'appliance' })).toEqual({ tab: 'appliance' });
    expect(validateSettingsSearch({ tab: 'advanced' })).toEqual({ tab: 'advanced' });
    expect(validateSettingsSearch({ tab: 'repos' })).toEqual({ tab: 'repos' });
    expect(validateSettingsSearch({ tab: 'nope' })).toEqual({});
    expect(currentSettingsPage(undefined)).toBeNull();
    expect(currentSettingsPage('network')).toBe('network');
    expect(currentSettingsPage('appliance')).toBeNull();
    expect(isUsageAddress({ tab: 'advanced', part: 'spend' })).toBe(true);
    expect(isUsageAddress({ tab: 'advanced' })).toBe(false);
  });

  it('takes a page’s detail only on that page, and Screens’ parts on Screens', () => {
    expect(validateSettingsSearch({ tab: 'assistant', part: 'memory' })).toEqual({
      tab: 'assistant',
      part: 'memory',
    });
    expect(validateSettingsSearch({ tab: 'security', part: 'phone' })).toEqual({
      tab: 'security',
      part: 'phone',
    });
    expect(validateSettingsSearch({ tab: 'security', part: 'memory' })).toEqual({ tab: 'security' });
    expect(validateSettingsSearch({ tab: 'news', part: 'x' })).toEqual({ tab: 'news' });
    expect(validateSettingsSearch({ tab: 'screens', part: 'night', screen: 'scr_abcdefgh' })).toEqual({
      tab: 'screens',
      part: 'night',
      screen: 'scr_abcdefgh',
    });
    expect(validateSettingsSearch({ tab: 'screens', part: 'shows' })).toEqual({ tab: 'screens' });
    expect(validateSettingsSearch({ tab: 'network', screen: 'scr_abcdefgh' })).toEqual({ tab: 'network' });
  });

  it('takes the key row on What it may do and the bring back’s steps on Backups only', () => {
    expect(validateSettingsSearch({ tab: 'may', key: 'deploy' })).toEqual({ tab: 'may', key: 'deploy' });
    expect(validateSettingsSearch({ tab: 'ai', key: 'deploy' })).toEqual({ tab: 'ai' });
    expect(validateSettingsSearch({ tab: 'backups', finish: 'restore' })).toEqual({
      tab: 'backups',
      finish: 'restore',
    });
    expect(validateSettingsSearch({ tab: 'backups', restore: 'again' })).toMatchObject({ restore: 'again' });
    expect(validateSettingsSearch({ tab: 'updates', finish: 'restore' })).toEqual({ tab: 'updates' });
    expect(validateSettingsSearch({ tab: 'backups', finish: 'x' })).not.toHaveProperty('finish');
  });

  it('takes the older parts only on their tab until they are redirected', () => {
    expect(validateSettingsSearch({ part: 'notifications' })).toEqual({ part: 'notifications' });
    expect(validateSettingsSearch({ part: 'may' })).toEqual({});
    expect(validateSettingsSearch({ tab: 'agent', part: 'may', key: 'deploy' })).toEqual({
      tab: 'agent',
      part: 'may',
      key: 'deploy',
    });
    expect(validateSettingsSearch({ tab: 'agent', part: 'profile' })).toEqual({ tab: 'agent' });
    expect(validateSettingsSearch({ tab: 'advanced', part: 'nope' })).toEqual({ tab: 'advanced' });
    expect(validateSettingsSearch({ tab: 'appliance', section: 'backups', finish: 'restore' })).toEqual({
      tab: 'appliance',
      section: 'backups',
      finish: 'restore',
    });
    expect(validateSettingsSearch({ tab: 'appliance', section: 'overview' })).toEqual({ tab: 'appliance' });
    expect(validateSettingsSearch({ tab: 'appliance', section: 'screen', part: 'night' })).toMatchObject({
      part: 'night',
    });
    expect(validateSettingsSearch({ tab: 'screen', part: 'keys' })).toEqual({ tab: 'screen' });
  });

  it('takes a Connections page only with Connections', () => {
    expect(validateSettingsSearch({ tab: 'connections', connection: 'github' })).toEqual({
      tab: 'connections',
      connection: 'github',
    });
    expect(validateSettingsSearch({ tab: 'connections', connection: 'slack' }).connection).toBeUndefined();
    expect(validateSettingsSearch({ tab: 'ai', connection: 'github' })).toEqual({ tab: 'ai' });
  });

  it('opens Add a connection at On your network for found=1, the assistant’s link (DF-05, AP-3801)', () => {
    const atNetwork = { tab: 'connections', connection: 'add', found: true };
    expect(validateSettingsSearch({ tab: 'connections', found: '1' })).toEqual(atNetwork);
    expect(validateSettingsSearch({ tab: 'connections', found: 1, connection: 'add' })).toEqual(atNetwork);
    expect(validateSettingsSearch({ tab: 'connections', found: '1', connection: 'github' })).toEqual({
      tab: 'connections',
      connection: 'github',
    });
    expect(validateSettingsSearch({ tab: 'ai', found: '1' })).toEqual({ tab: 'ai' });
    expect(validateSettingsSearch({ tab: 'connections', found: 'no' })).toEqual({ tab: 'connections' });
  });

  it('preserves access and returnTo through settings validation and redirect', () => {
    const returnTo = '/burrow-hq/chat?thread=msg_root&guide=msg_card';
    const parsed = validateSettingsSearch({
      tab: 'connections',
      connection: 'custom_mcp',
      url: 'https://mcp.example.com/mcp',
      access: 'read',
      returnTo,
    });
    expect(parsed).toEqual({
      tab: 'connections',
      connection: 'custom_mcp',
      url: 'https://mcp.example.com/mcp',
      access: 'read',
      returnTo,
    });
    expect(settingsRedirect(parsed)).toEqual({
      to: '/connections',
      search: { connection: 'custom_mcp', url: 'https://mcp.example.com/mcp', access: 'read', returnTo },
    });
    expect(
      validateSettingsSearch({
        tab: 'connections',
        connection: 'custom_mcp',
        access: 'admin',
        returnTo: 'https://evil.example/x',
      }),
    ).toEqual({ tab: 'connections', connection: 'custom_mcp' });
  });

  const settings = (search: Record<string, string>, hash?: string) => ({
    to: '/settings',
    search,
    ...(hash ? { hash } : {}),
  });
  const page = (tab: string, extra: Record<string, string> = {}, hash?: string) =>
    settings({ tab, ...extra }, hash);
  const connections = (search: Record<string, string | number>) => ({ to: '/connections', search });
  // Usage is a place of its own at Advanced's old Spend address.
  const usage = settings({ tab: 'advanced', part: 'spend' });

  it.each([
    // You's parts and the tabs before them.
    [{ part: 'profile' }, '', page('profile')],
    [{ part: 'profile' }, 'language', page('look', {}, 'language')],
    [{ tab: 'general' }, '', page('profile')],
    [{ part: 'notifications' }, '', page('notifications')],
    [{ part: 'devices' }, '', page('security')],
    [{ part: 'devices' }, 'passkeys', page('security', {}, 'passkeys')],
    [{ tab: 'devices' }, 'passkeys', page('security', {}, 'passkeys')],
    [{ part: 'links' }, '', page('links')],
    [{ part: 'prompts' }, '', page('skills', {}, 'prompts')],
    [{ tab: 'phone' }, '', page('security', { part: 'phone' })],
    // The assistant's parts.
    [{ tab: 'agent' }, '', page('assistant')],
    [{ tab: 'agent', part: 'ai' }, '', page('ai')],
    [{ tab: 'agent', part: 'memory' }, '', page('assistant', { part: 'memory' })],
    [{ tab: 'agent', part: 'notes' }, '', page('assistant', { part: 'memory' })],
    [{ tab: 'agent', part: 'ahead' }, '', page('assistant', { part: 'ahead' })],
    [{ tab: 'agent', part: 'council' }, '', page('assistant', { part: 'council' })],
    [{ tab: 'agent', part: 'may' }, '', page('may')],
    [{ tab: 'agent', part: 'may', key: 'deploy' }, '', page('may', { key: 'deploy' })],
    [{ tab: 'agent', part: 'may' }, 'local-network', page('may', {}, 'local-network')],
    [{ tab: 'agent', part: 'keys', key: 'deploy' }, '', page('may', { key: 'deploy' })],
    [{ tab: 'agent', part: 'model' }, '', page('ai', {}, 'model')],
    [{ tab: 'agent', part: 'services' }, '', page('status', { part: 'running' })],
    [{ tab: 'agent', part: 'skills' }, '', page('skills')],
    [{ tab: 'agent', part: 'schedules' }, '', { to: '/automations', search: {} }],
    [{ tab: 'agent', part: 'spend' }, '', usage],
    [{ tab: 'about' }, '', page('assistant', { part: 'memory' })],
    [{ tab: 'profile' }, 'about-you', page('assistant', { part: 'memory' })],
    [{}, 'about-you', page('assistant', { part: 'memory' })],
    [{}, 'ai-provider', page('ai')],
    [{ tab: 'usage' }, '', page('ai')],
    [{ tab: 'ai' }, 'clients', page('ai', { part: 'machine' }, 'clients')],
    [{ tab: 'ai' }, 'spend', usage],
    [{ tab: 'spend' }, '', usage],
    [{ tab: 'packs' }, 'skills-installed', page('skills', {}, 'skills-installed')],
    // Advanced's pages and the ones that had moved out of it.
    [{ tab: 'advanced' }, '', settings({})],
    [{ tab: 'advanced', part: 'model' }, '', page('ai', {}, 'model')],
    [{ tab: 'advanced', part: 'ai' }, '', page('ai', { part: 'machine' })],
    [{ tab: 'advanced', part: 'ai' }, 'clients', page('ai', { part: 'machine' }, 'clients')],
    [{ tab: 'advanced', part: 'running' }, '', page('status', { part: 'running' })],
    [{ tab: 'advanced', part: 'skills' }, '', page('skills')],
    [{ tab: 'advanced', part: 'audit' }, '', page('security', { part: 'audit' })],
    [{ tab: 'advanced', part: 'diagnostics' }, '', page('help', {}, 'diagnostics')],
    [{ tab: 'advanced', part: 'keys', key: 'deploy' }, '', page('may', { key: 'deploy' })],
    [{ tab: 'advanced', part: 'network' }, '', page('may', {}, 'local-network')],
    [
      { tab: 'advanced', part: 'accounts' },
      'connections-needs',
      page('connections', {}, 'connections-needs'),
    ],
    [{ tab: 'advanced', part: 'schedules' }, '', { to: '/automations', search: {} }],
    [{ tab: 'advanced', part: 'github' }, '', connections({ connection: 'github' })],
    [{ tab: 'advanced', part: 'feedback' }, '', connections({ connection: 'feedback' })],
    // This Whombat's parts, and the places in them: the page that holds each one now.
    [{ tab: 'appliance' }, '', page('status')],
    [{ tab: 'appliance' }, 'tailscale', page('network', {}, 'tailscale')],
    [{ tab: 'appliance' }, 'wifi', page('network', {}, 'wifi')],
    [{ tab: 'appliance' }, 'voice', page('hardware', {}, 'voice')],
    [{ tab: 'appliance' }, 'devices', page('security')],
    [{ tab: 'appliance', section: 'devices' }, '', page('security')],
    [{ tab: 'appliance', section: 'access' }, '', page('may')],
    [{ tab: 'appliance', section: 'backups' }, 'set-up', page('backups', {}, 'set-up')],
    [{ tab: 'appliance', section: 'backups', finish: 'restore' }, '', page('backups', { finish: 'restore' })],
    [{ tab: 'appliance', section: 'backups', restore: 'again' }, '', page('backups', { restore: 'again' })],
    [{ tab: 'appliance', section: 'about' }, '', page('updates')],
    [{ tab: 'appliance', section: 'about' }, 'hardware', page('hardware', {}, 'hardware')],
    [{ tab: 'appliance', section: 'about' }, 'reach', page('network', {}, 'reach')],
    [{ tab: 'appliance', section: 'about' }, 'remote-help', page('help', {}, 'remote-help')],
    [{ tab: 'appliance', section: 'about' }, 'place', page('news', {}, 'place')],
    [{ tab: 'appliance' }, 'news', page('news', {}, 'news')],
    [{ tab: 'appliance', section: 'screen' }, '', page('screens')],
    [{ tab: 'appliance', section: 'screen', part: 'lock' }, '', page('screens', { part: 'lock' })],
    [{ tab: 'appliance' }, 'screen', page('screens')],
    [{ tab: 'screen', part: 'lock' }, '', page('screens', { part: 'lock' })],
    [{ tab: 'screen', screen: 'scr_abcdefgh' }, '', page('screens', { screen: 'scr_abcdefgh' })],
    // GitHub and Website feedback are connections, with their own pages.
    [{ tab: 'repos' }, '', connections({ connection: 'github' })],
    [{ tab: 'dev' }, '', connections({ connection: 'github' })],
    [{ tab: 'feedback' }, '', connections({ connection: 'feedback' })],
    // The Connections page's own pages, and a sign-in coming back.
    [{ tab: 'connections', connection: 'add' }, '', connections({ connection: 'add' })],
    [
      { tab: 'connections', connection: 'add', found: true },
      '',
      connections({ connection: 'add', found: 1 }),
    ],
    [{ tab: 'connections', connection: 'google' }, '', connections({ connection: 'google' })],
    [
      { tab: 'connections', connection: 'homeassistant', id: 'con_1' },
      '',
      connections({ connection: 'homeassistant', id: 'con_1' }),
    ],
    [
      { tab: 'connections', connected: 'google' },
      '',
      connections({ connection: 'google', connected: 'google' }),
    ],
    [
      { tab: 'connections', connect_error: 'access_denied' },
      '',
      connections({ connection: 'google', connect_error: 'access_denied' }),
    ],
    [{ tab: 'general', connected: 'google' }, '', connections({ connection: 'google', connected: 'google' })],
    [{ tab: 'profile', connected: 'google' }, '', connections({ connection: 'google', connected: 'google' })],
    // The Vault is its own page.
    [{ tab: 'vault', entry: 'vlt_x' }, '', { to: '/vault', search: { entry: 'vlt_x' } }],
  ] as const)('sends %o#%s to its page', (search, hash, expected) => {
    expect(settingsRedirect(search as SettingsSearch, hash)).toEqual(expected);
    // It lands in one step: the new address is current.
    if (expected.to === '/settings')
      expect(
        settingsRedirect(validateSettingsSearch(expected.search), 'hash' in expected ? expected.hash : ''),
      ).toBeNull();
  });

  it('leaves the current addresses where they are, Usage among them', () => {
    expect(settingsRedirect({})).toBeNull();
    expect(settingsRedirect({}, 'passkeys')).toBeNull();
    expect(settingsRedirect({ tab: 'profile' })).toBeNull();
    expect(settingsRedirect({ tab: 'security' }, 'passkeys')).toBeNull();
    expect(settingsRedirect({ tab: 'assistant', part: 'council' })).toBeNull();
    expect(settingsRedirect({ tab: 'ai' })).toBeNull();
    expect(settingsRedirect({ tab: 'ai', part: 'machine' }, 'clients')).toBeNull();
    expect(settingsRedirect({ tab: 'may', key: 'deploy' })).toBeNull();
    expect(settingsRedirect({ tab: 'skills' }, 'prompts')).toBeNull();
    expect(settingsRedirect({ tab: 'connections' }, 'connections-needs')).toBeNull();
    expect(settingsRedirect({ tab: 'network' }, 'tailscale')).toBeNull();
    expect(settingsRedirect({ tab: 'backups' }, 'set-up')).toBeNull();
    expect(settingsRedirect({ tab: 'screens', part: 'lock' })).toBeNull();
    expect(settingsRedirect({ tab: 'news' }, 'place')).toBeNull();
    expect(settingsRedirect({ tab: 'advanced', part: 'spend' })).toBeNull();
  });

  it('carries a validated older address to the same page as the route does', () => {
    const go = (raw: Record<string, unknown>, hash = '') =>
      settingsRedirect(validateSettingsSearch(raw), hash);
    expect(go({ tab: 'connections', found: '1' })).toEqual(connections({ connection: 'add', found: 1 }));
    expect(go({ tab: 'agent', part: 'keys', key: 'deploy' })).toEqual(page('may', { key: 'deploy' }));
    expect(go({ tab: 'advanced', part: 'keys', key: 'deploy' })).toEqual(page('may', { key: 'deploy' }));
    expect(go({ tab: 'screen', part: 'lock' })).toEqual(page('screens', { part: 'lock' }));
    expect(go({ tab: 'appliance', section: 'backups', finish: 'restore' })).toEqual(
      page('backups', { finish: 'restore' }),
    );
    expect(go({ tab: 'appliance', section: 'about' }, '#news')).toEqual(page('news', {}, 'news'));
    expect(go({ tab: 'advanced', part: 'nope' })).toEqual(settings({}));
    // Every page's own address stays.
    for (const tab of ['profile', 'look', 'status', 'help', 'updates']) expect(go({ tab })).toBeNull();
  });
});
