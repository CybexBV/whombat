/**
 * Settings as one list of pages (docs/decisions/settings-pages.md): Look's device choices, every older address landing
 * on its page in place of the old entry, Help and about with its VERSION on every Whombat, and the account menu's
 * version line.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FACE_MOTION_KEY } from '@whombat/avatars/live';
import { settingsDetailWords, settingsListWords, settingsPageWords } from '@whombat/client';
import type { AgentSetupStatus } from '@whombat/core/domain';
import { burrow } from '@whombat/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { ASSISTANT_NAME } from '../../app/oneFixtures';
import { mockedServices, renderApp } from '../../test/renderApp';
import { appVersions, menuVersion, shortVersion, updateState, versionLine } from './version';

const SETUP: AgentSetupStatus = {
  hermes: { ready: true, version: '0.22.5', problem: null, detail: null },
  runner: { connected: true, seenAt: '2026-09-23T09:20:00.000Z' },
  providers: [
    {
      provider: 'claude',
      state: 'ready',
      version: '2.1.278',
      detail: null,
      sandboxProblem: null,
    },
    { provider: 'codex', state: 'ready', version: 'Hermes 0.22.5', detail: null, sandboxProblem: null },
  ],
  defaultProvider: 'claude',
  checkedAt: '2026-09-23T09:20:00.000Z',
  recheckPending: false,
};

/** The fixture world, with the host's AI readiness (`host.agents`) and, when given, the server's version. */
function world(options: { version?: string } = {}) {
  const base = createWebFixtureFetch({ ai: { installed: { claude: '2.1.278' } } });
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = new Request(url, input instanceof Request ? input : init);
    if (url.pathname === `/api/v1/burrows/${burrow.slug}/host/agents`) return Response.json(SETUP);
    if (url.pathname === '/api/v1/health' && options.version)
      return Response.json({ ok: true, service: 'whombat-server', db: 'up', version: options.version });
    return base(req);
  };
  return mockedServices(fetch as typeof globalThis.fetch);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const PAGE = settingsPageWords(ASSISTANT_NAME);
const DETAIL = settingsDetailWords(ASSISTANT_NAME);
/** The open page's section labels, in order. */
const labels = () => [...document.querySelectorAll('[data-settings-pane] h2')].map((h) => h.textContent);

describe('Settings → Look', () => {
  it('switches this device’s moving faces', async () => {
    const user = userEvent.setup();
    renderApp('/settings?tab=look', world());
    const faces = await screen.findByRole('switch', { name: 'Moving faces' });
    expect(faces.getAttribute('aria-checked')).toBe('true');
    await user.click(faces);
    expect(faces.getAttribute('aria-checked')).toBe('false');
    expect(localStorage.getItem(FACE_MOTION_KEY)).toBe('off');
    await user.click(faces);
    expect(localStorage.getItem(FACE_MOTION_KEY)).toBeNull();
  });

  it('keeps the list working when your saved settings can’t be read', async () => {
    const base = createWebFixtureFetch();
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
      if (url.pathname === '/api/v1/me/preferences')
        return Response.json({ error: { code: 'internal', message: 'down' } }, { status: 500 });
      return base(new Request(url, input instanceof Request ? input : init));
    }) as typeof globalThis.fetch;
    renderApp('/settings?tab=look', mockedServices(fetch));
    expect(await screen.findByRole('heading', { level: 1, name: PAGE.look.title })).toBeTruthy();
    const list = screen.getByRole('navigation', { name: settingsListWords().pagesLabel });
    expect(list.querySelector('[data-settings-row="network"]')?.getAttribute('href')).toBe(
      '/settings?tab=network',
    );
  });
});

describe('older Settings addresses', () => {
  it.each([
    ['/settings?tab=usage', '/settings?tab=ai', '', PAGE.ai.title],
    ['/settings?tab=ai#clients', '/settings?tab=ai&part=machine', '#clients', DETAIL.machine.title],
    ['/settings?tab=general', '/settings?tab=profile', '', PAGE.profile.title],
    ['/settings?part=profile', '/settings?tab=profile', '', PAGE.profile.title],
    ['/settings?part=notifications', '/settings?tab=notifications', '', PAGE.notifications.title],
    ['/settings?tab=phone', '/settings?tab=security&part=phone', '', DETAIL.phone.title],
    ['/settings?tab=about', '/settings?tab=assistant&part=memory', '', DETAIL.memory.title],
    ['/settings?tab=devices', '/settings?tab=security', '', PAGE.security.title],
    ['/settings?tab=appliance#devices', '/settings?tab=security', '', PAGE.security.title],
    ['/settings?tab=appliance&section=access', '/settings?tab=may', '', PAGE.may.title],
    ['/settings?tab=appliance&section=about', '/settings?tab=updates', '', PAGE.updates.title],
    ['/settings?tab=appliance', '/settings?tab=status', '', PAGE.status.title],
    ['/settings#ai-provider', '/settings?tab=ai', '', PAGE.ai.title],
    ['/settings?tab=agent', '/settings?tab=assistant', '', PAGE.assistant.title],
    ['/settings?tab=agent&part=may', '/settings?tab=may', '', PAGE.may.title],
    ['/settings?tab=advanced', '/settings', '', PAGE.profile.title],
    ['/settings?tab=advanced&part=audit', '/settings?tab=security&part=audit', '', DETAIL.audit.title],
    ['/settings?tab=advanced&part=running', '/settings?tab=status&part=running', '', DETAIL.running.title],
    ['/settings?tab=advanced&part=keys&key=deploy', '/settings?tab=may&key=deploy', '', PAGE.may.title],
    ['/settings?tab=advanced&part=network', '/settings?tab=may', '#local-network', PAGE.may.title],
    ['/settings?tab=packs', '/settings?tab=skills', '', PAGE.skills.title],
    ['/settings?tab=agent&part=skills', '/settings?tab=skills', '', PAGE.skills.title],
    ['/settings?tab=appliance&section=about#place', '/settings?tab=news', '#place', PAGE.news.title],
    ['/settings?tab=appliance&section=about#news', '/settings?tab=news', '#news', PAGE.news.title],
  ])('opens %s as %s%s, in place of the old entry', async (from, to, hash, title) => {
    const app = renderApp(from, world());
    expect(await screen.findByRole('heading', { name: title, level: 1 })).toBeTruthy();
    await waitFor(() => expect(app.location()).toBe(to));
    expect(app.history.location.hash).toBe(hash);
    expect(app.history.length).toBe(1);
  });

  // GitHub isn't connected in this world: its Settings page. Website feedback has a site: its own page's Connection tab.
  it.each([
    ['/settings?tab=repos', '/connections?connection=github', 'GitHub', 2],
    [
      '/settings?tab=feedback',
      `/things/${encodeURIComponent('connection:feedback')}?tab=settings`,
      'Website feedback',
      1,
    ],
  ])('opens %s as %s, in place of the old entry', async (from, to, name, level) => {
    const app = renderApp(from, world());
    expect(await screen.findByRole('heading', { name, level })).toBeTruthy();
    await waitFor(() => expect(app.location()).toBe(to));
    expect(app.history.length).toBe(1);
  });

  it.each([
    ['/settings?tab=advanced&part=schedules', '/automations'],
    ['/settings?tab=advanced&part=accounts', '/settings?tab=connections'],
  ])('sends %s to %s', async (from, to) => {
    const app = renderApp(from, world());
    await waitFor(() => expect(app.location()).toBe(to));
  });

  it('keeps Usage at its address, a place of its own', async () => {
    const app = renderApp('/settings?tab=spend', world());
    expect(await screen.findByRole('heading', { level: 1, name: 'Usage' })).toBeTruthy();
    await waitFor(() => expect(app.location()).toBe('/settings?tab=advanced&part=spend'));
    expect(screen.queryByRole('navigation', { name: settingsListWords().pagesLabel })).toBeNull();
    expect(app.history.length).toBe(1);
  });

  it('opens the list with Profile for a page this Whombat doesn’t have, and a page for a detail it doesn’t have', async () => {
    const first = renderApp('/settings?tab=nope', world());
    expect(await screen.findByRole('heading', { level: 1, name: PAGE.profile.title })).toBeTruthy();
    first.unmount();
    renderApp('/settings?tab=security&part=nope', world());
    expect(await screen.findByRole('heading', { level: 1, name: PAGE.security.title })).toBeTruthy();
  });
});

describe('Settings → How it’s doing and Help and about, on every Whombat', () => {
  it('How it’s doing: how it’s doing first, then the rest at a glance, the version a way to Help and about', async () => {
    vi.stubEnv('VITE_WHOMBAT_VERSION', '0.36.0');
    const user = userEvent.setup();
    const app = renderApp('/settings?tab=status', world({ version: '0.41.1' }));
    const glance = await screen.findByRole('region', { name: 'AT A GLANCE' });
    expect(labels()[0]).toBe('How it’s doing');
    const version = await within(glance).findByRole('link', { name: /^About/ });
    expect(version.textContent).toContain('App 0.36.0 · Whombat 0.41.1');
    await user.click(version);
    await waitFor(() => expect(app.location()).toBe('/settings?tab=help'));
    expect(await screen.findByRole('region', { name: 'VERSION' })).toBeTruthy();
  });

  it('Help and about: VERSION with every version under Technical details', async () => {
    vi.stubEnv('VITE_WHOMBAT_VERSION', '0.36.0');
    vi.stubEnv('VITE_WHOMBAT_BUILD', '0.36.0+1a2b3c4');
    vi.stubEnv('VITE_WHOMBAT_CONTRACTS', '0.45.2');
    const user = userEvent.setup();
    renderApp('/settings?tab=help', world({ version: '0.41.1' }));
    const version = await screen.findByRole('region', { name: 'VERSION' });
    expect(await within(version).findByText('Whombat 0.41.1')).toBeTruthy();
    // The versions wait behind Technical details.
    expect(within(version).queryByText('App')).toBeNull();
    await user.click(within(version).getByRole('button', { name: 'Technical details' }));
    expect(within(version).getByText('App').closest('div')?.textContent).toBe(
      'AppBuild 0.36.0+1a2b3c40.36.0',
    );
    expect(within(version).getByText('0.41.1')).toBeTruthy();
    expect(within(version).getByText('0.45.2')).toBeTruthy();
    await user.click(within(version).getByRole('button', { name: 'Hide technical details' }));
    expect(within(version).queryByText('App')).toBeNull();
    // The audit log and the hardware have pages of their own.
    expect(labels()).not.toContain('AUDIT LOG');
    expect(labels()).not.toContain('HARDWARE');
  });

  it('shows the app’s version alone when the server doesn’t say its own', async () => {
    vi.stubEnv('VITE_WHOMBAT_VERSION', '0.36.0');
    const user = userEvent.setup();
    renderApp('/settings?tab=help', world());
    const version = await screen.findByRole('region', { name: 'VERSION' });
    expect(within(version).getByText('Whombat 0.36.0')).toBeTruthy();
    await user.click(within(version).getByRole('button', { name: 'Technical details' }));
    expect(within(version).getByText('0.36.0')).toBeTruthy();
    expect(within(version).queryByText('Whombat')).toBeNull();
  });

  it('the audit log and the signing keys are Sign-in and security’s detail page', async () => {
    renderApp('/settings?tab=security&part=audit', world());
    expect(await screen.findByRole('region', { name: 'AUDIT LOG' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'SIGNING KEYS' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the audit log' }).getAttribute('href')).toBe('/log');
  });

  it('What the assistant may do has no working directory and no web browser of the Whombat’s own', async () => {
    renderApp('/settings?tab=may', world());
    await screen.findByRole('region', { name: 'SERVERS' });
    expect(labels()).not.toContain('WEB BROWSER');
    expect(labels()).not.toContain('WORKING DIRECTORY');
    expect(labels()).not.toContain('VERSION');
  });
});

describe('the account menu’s version line', () => {
  it('shows the Whombat’s version without its build, says the whole line and copies it', async () => {
    vi.stubEnv('VITE_WHOMBAT_VERSION', '0.36.0');
    const user = userEvent.setup();
    renderApp('/chat', world({ version: '0.41.1-20261126200100.abcdef1' }));
    await user.click(await screen.findByRole('button', { name: /^Account,/ }));
    const full = 'Whombat 0.41.1-20261126200100.abcdef1 · app 0.36.0';
    const line = await screen.findByRole('button', { name: full });
    expect(line.textContent).toBe('Whombat 0.41.1');
    expect(line.getAttribute('title')).toBe(full);
    await user.click(line);
    expect(await navigator.clipboard.readText()).toBe(full);
    expect(await screen.findByText('Version copied.')).toBeTruthy();
    // A self-hosted server doesn't say whether it is up to date: the version alone.
    const footer = line.closest('[data-account-version]') as HTMLElement;
    expect(footer.querySelector('[data-account-update]')).toBeNull();
  });

  it('reads the versions from the build', () => {
    expect(versionLine({ app: '0.36.0', runtime: null })).toBe('app 0.36.0');
    expect(versionLine({ app: '0.36.0', runtime: '0.41.1' })).toBe('Whombat 0.41.1 · app 0.36.0');
    expect(appVersions({ VITE_WHOMBAT_BUILD: '0.36.0+1a2b3c4' })).toEqual({
      app: '0.36.0',
      build: '0.36.0+1a2b3c4',
      contracts: null,
    });
    expect(appVersions({ VITE_WHOMBAT_VERSION: '0.36.0', VITE_WHOMBAT_BUILD: '0.36.0' }).build).toBeNull();
    expect(appVersions({ VITE_WHOMBAT_CONTRACTS: 'unknown' })).toEqual({
      app: 'dev',
      build: null,
      contracts: null,
    });
  });

  it('shows the version without its build, the whole line in the tooltip', () => {
    expect(shortVersion('0.2.0-20261126200100.abcdef1')).toBe('0.2.0');
    expect(shortVersion('0.304.0+abcdef1')).toBe('0.304.0');
    expect(shortVersion('2026.10.24')).toBe('2026.10.24');
    expect(menuVersion({ app: '3.171.0', runtime: '0.2.0-20261126200100.abcdef1' })).toEqual({
      short: 'Whombat 0.2.0',
      full: 'Whombat 0.2.0-20261126200100.abcdef1 · app 3.171.0',
    });
    expect(menuVersion({ app: '3.171.0', runtime: null })).toEqual({
      short: 'app 3.171.0',
      full: 'app 3.171.0',
    });
  });

  it('says up to date or update ready only when the box says so', () => {
    const update = { state: 'Healthy', current: 'pve-20261115.1', candidate: null, paused: false } as const;
    const owner = { reason: 'owner', since: '2026-11-26T10:00:00Z', blockers: [] } as const;
    const status = (u: object | null) => ({ update: u }) as never;
    expect(updateState(status(update))).toBe('upToDate');
    expect(updateState(status({ ...update, candidate: 'pve-20261126.1', waiting: owner }))).toBe('ready');
    // On its way, waiting for something else, failed or paused: nothing rather than something untrue.
    expect(updateState(status({ ...update, state: 'Downloading' }))).toBeNull();
    expect(updateState(status({ ...update, waiting: { ...owner, reason: 'window' } }))).toBeNull();
    expect(updateState(status({ ...update, state: 'Failed' }))).toBeNull();
    expect(updateState(status({ ...update, paused: true }))).toBeNull();
    expect(updateState(status(null))).toBeNull();
    expect(updateState(undefined)).toBeNull();
  });
});
