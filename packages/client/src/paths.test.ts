import { describe, expect, it } from 'vitest';
import { appPath, DEPLOYS_PATH, isBurrowRoutePath, splitBurrowPath, withBurrow, workPath } from './paths';

describe('burrow-less paths (AP-360…)', () => {
  it('reads every burrow screen in the new form', () => {
    for (const path of [
      '/',
      '/chat',
      '/feedback',
      '/pr/482',
      '/runs/1907',
      '/work',
      '/work/deploys',
      '/inbox',
      '/deploys',
      '/canvases',
      '/canvases/invoice-pdf-export-plan',
      '/log',
      '/search',
      '/settings',
      '/settings/agent',
      '/settings/feedback/new',
      '/settings/feedback/fbi_1',
      '/automations',
      '/automations/aut_1',
      '/automation-runs/12',
      '/house',
      '/house/setup',
      '/chat/',
    ]) {
      expect(isBurrowRoutePath(path), path).toBe(true);
      expect(splitBurrowPath(path)?.form, path).toBe('new');
    }
  });

  it('reads the old form with its burrow', () => {
    for (const [path, burrow, rest] of [
      ['/burrow-hq', 'burrow-hq', '/'],
      ['/burrow-hq/', 'burrow-hq', '/'],
      ['/burrow-hq/chat', 'burrow-hq', '/chat'],
      ['/burrow-hq/settings/agent', 'burrow-hq', '/settings/agent'],
      ['/burrow-hq/settings/feedback/new', 'burrow-hq', '/settings/feedback/new'],
      ['/burrow-hq/automation-runs/3', 'burrow-hq', '/automation-runs/3'],
      ['/burrow-hq/house', 'burrow-hq', '/house'],
    ])
      expect(splitBurrowPath(path ?? '')).toEqual({ form: 'old', burrow, path: rest });
  });

  it('reads a route name first as the screen, unless only a burrow makes sense of the rest (AP-362)', () => {
    // A burrow called “inbox”: its Inbox is `/inbox` either way; its Chat is the old form.
    expect(splitBurrowPath('/inbox')).toEqual({ form: 'new', path: '/inbox' });
    expect(splitBurrowPath('/inbox/chat')).toEqual({ form: 'old', burrow: 'inbox', path: '/chat' });
    // The Work view's old addresses stay burrow screens, so they reach the redirect (AP-851).
    expect(splitBurrowPath('/work')).toEqual({ form: 'new', path: '/work' });
    expect(splitBurrowPath('/burrow-hq/work/deploys')).toEqual({
      form: 'old',
      burrow: 'burrow-hq',
      path: '/work/deploys',
    });
    expect(splitBurrowPath('/settings/settings')).toEqual({
      form: 'old',
      burrow: 'settings',
      path: '/settings',
    });
    expect(splitBurrowPath('/search/settings/agent')).toEqual({
      form: 'old',
      burrow: 'search',
      path: '/settings/agent',
    });
    // `/settings/agent` is the agent's page, even when a burrow is called “settings”.
    expect(splitBurrowPath('/settings/agent')).toEqual({ form: 'new', path: '/settings/agent' });
    expect(splitBurrowPath('/c')).toEqual({ form: 'old', burrow: 'c', path: '/' });
    // What's new lives under Settings, so a burrow called “whats-new” keeps its old addresses.
    expect(splitBurrowPath('/settings/whats-new')).toEqual({ form: 'new', path: '/settings/whats-new' });
    expect(splitBurrowPath('/whats-new')).toEqual({ form: 'old', burrow: 'whats-new', path: '/' });
    expect(splitBurrowPath('/whats-new/connections')).toEqual({
      form: 'old',
      burrow: 'whats-new',
      path: '/connections',
    });
  });

  it('leaves every path outside the burrow app alone', () => {
    for (const path of [
      '/login/verify',
      '/appliances/dev_1/pair',
      '/auth/verify',
      '/connect/google',
      '/legal/privacy',
      '/burrow-hq/nothing',
      '/burrow-hq/c/general/more',
      '/a/b/c/d',
    ])
      expect(splitBurrowPath(path)).toBeNull();
  });

  it('builds app paths from links without the burrow (appPath)', () => {
    expect(appPath({ type: 'dm' })).toBe('/chat');
    expect(appPath({ type: 'dm', room: 'feedback' })).toBe('/feedback');
    expect(appPath({ type: 'run', number: 1907 })).toBe('/runs/1907');
    expect(appPath({ type: 'agent' })).toBe('/settings/agent');
    expect(appPath({ type: 'search', q: 'invoice pdf' })).toBe('/search?q=invoice%20pdf');
    expect(appPath({ type: 'approval', number: 12 })).toBe('/log?approval=12');
    expect(
      appPath({
        type: 'message',
        in: { type: 'dm', room: 'chat' },
        messageId: 'msg_1',
        threadRootId: 'msg_0',
      }),
    ).toBe('/chat?thread=msg_0');
    expect(appPath({ type: 'external', url: 'https://example.com/x' })).toBe('https://example.com/x');
  });

  it('sends Work links to Deploys or the Inbox, now that there is no Work view (AP-851)', () => {
    expect(appPath({ type: 'work', section: 'deploys' })).toBe(DEPLOYS_PATH);
    expect(appPath({ type: 'work', section: 'needs_you' })).toBe('/inbox');
    expect(appPath({ type: 'work', section: 'running' })).toBe('/inbox');
    expect(appPath({ type: 'work' })).toBe('/inbox');
    expect(workPath(undefined)).toBe('/inbox');
    expect(workPath(['needs_you'])).toBe('/inbox');
  });

  it('adds ?burrow= before the fragment (withBurrow)', () => {
    expect(withBurrow('/settings?tab=ai', 'burrow-hq')).toBe('/settings?tab=ai&burrow=burrow-hq');
    expect(withBurrow('/c/general#msg_1', 'burrow-hq')).toBe('/c/general?burrow=burrow-hq#msg_1');
  });
});
