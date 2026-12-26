import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { INFRASTRUCTURE_PATH, infrastructureText } from '@whombat/client';
import type { InfrastructureView } from '@whombat/core';
import { INFRASTRUCTURE_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { jsonAnswer, recordingWorld } from '../../../test/recordingWorld';
import { fixtureServices, mockedServices, renderApp } from '../../../test/renderApp';

const T = infrastructureText();
const world = () => fixtureServices({ hosts: true, connectors: 'connected' });
const region = (name: string) => within(screen.getByRole('region', { name }));
const heading = (name: string) => screen.findByRole('heading', { name, level: 2 });

describe('Infrastructure in Servers', () => {
  it('starts with the overview and updates its summary if the readings go stale', async () => {
    const user = userEvent.setup();
    let view!: InfrastructureView;
    let fail = false;
    const box = recordingWorld({}, async (call, response) => {
      if (!call.path.endsWith(INFRASTRUCTURE_PATH)) return response;
      if (fail) return jsonAnswer({ error: { code: 'unavailable', message: 'Unavailable' } }, 503);
      view = await response.json();
      return jsonAnswer(view);
    });
    renderApp(INFRASTRUCTURE_PATH, mockedServices(box.fetch));
    const overview = within(await screen.findByRole('tabpanel', { name: T.overview }));
    expect(
      screen.getByText(T.checked(view.at, Date.now(), view.timeZone), { selector: 'time' }),
    ).toBeTruthy();
    expect(overview.getByRole('status').textContent).toBe(T.summary(view, false));
    expect(overview.getByText(T.select)).toBeTruthy();
    expect(overview.getByRole('searchbox', { name: T.search })).toBeTruthy();
    expect(overview.getByRole('button', { name: /^All /, pressed: false })).toBeTruthy();
    expect(overview.getByRole('button', { name: /^In use /, pressed: false })).toBeTruthy();
    expect(overview.queryByRole('button', { name: /^blackbox/ })).toBeNull();
    expect(overview.queryByRole('heading', { level: 2 })).toBeNull();
    expect(overview.queryByRole('region', { name: T.dependsOn })).toBeNull();
    expect(overview.queryByRole('region', { name: T.usedBy })).toBeNull();
    expect(overview.queryByRole('region', { name: T.affected })).toBeNull();

    fail = true;
    await user.click(screen.getByRole('button', { name: T.refresh }));
    expect(await overview.findByText(T.summary(view, true))).toBe(overview.getByRole('status'));
  });

  it('walks both directions, including indirect effects, and finds a single item from the keyboard', async () => {
    const user = userEvent.setup();
    const app = renderApp('/servers', world());
    await user.click(await screen.findByRole('link', { name: /^Infrastructure/ }));
    await user.click(await screen.findByRole('button', { name: /^All / }));
    expect(app.location()).toBe(INFRASTRUCTURE_PATH);
    await user.click(screen.getByRole('button', { name: /^blackbox/ }));
    expect(await heading('blackbox')).toBe(document.activeElement);
    expect(app.location()).toContain('node=server%3Ablackbox');
    expect(region(T.affected).getByRole('button', { name: /^Plex.*2 streams/ })).toBeTruthy();
    const gateway = region(T.dependsOn).getByRole('button', { name: /^UniFi/ });
    expect(gateway.querySelector('[data-mark="unifi_network"]')).toBeTruthy();
    await user.click(region(T.usedBy).getByRole('button', { name: /^Media/ }));
    expect(await heading('Media')).toBe(document.activeElement);
    expect(region(T.usedBy).getByText('AgentDVR')).toBeTruthy();
    await user.click(region(T.dependsOn).getByRole('button', { name: /^blackbox/ }));
    await heading('blackbox');
    await user.type(screen.getByRole('searchbox', { name: T.search }), 'pve-02{Enter}');
    await heading('pve-02');
    expect(screen.getByRole('link', { name: T.details }).getAttribute('href')).toBe(
      '/things/server%3Apve-02',
    );
    expect(screen.getByText(/02:00–04:00/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^In use/ }));
    expect(screen.getByRole('button', { name: /^AgentDVR/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^UniFi/ })).toBeNull();
  });

  it('offers the existing conversation when there is one, and can ask about an unresolved pattern', async () => {
    const user = userEvent.setup();
    const app = renderApp(INFRASTRUCTURE_PATH, world());
    await user.click(await screen.findByRole('tab', { name: `${T.recurring} 2` }));
    await heading('pve-02');
    expect(screen.getByText(T.followUp)).toBeTruthy();
    expect(screen.getAllByText(T.changes).length).toBeGreaterThan(0);
    expect(screen.getAllByText(T.fixes).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: T.openThread }).getAttribute('href')).toMatch(/^\/chat\?thread=/);
    await user.click(screen.getByRole('button', { name: T.investigate }));
    const dialog = await screen.findByRole('dialog');
    const question = await within(dialog).findByRole('textbox');
    await waitFor(() => expect((question as HTMLTextAreaElement).value).toContain('Plex'));
    expect(app.location()).toContain(INFRASTRUCTURE_PATH);
    await user.type(question, ' {Enter}');
    await waitFor(() => expect(app.location()).toMatch(/^\/chat\?thread=/));
  });

  it('explains each missing reading, then keeps only the relevant warning on an item', async () => {
    const user = userEvent.setup();
    const app = renderApp('/infrastructure?node=connection%3Acon_plex', world());
    await heading('Plex');
    expect(screen.queryByText(T.partial)).toBeNull();
    expect(screen.queryByText(T.relatedGaps)).toBeNull();
    expect(screen.queryByText(T.gapsCount(2))).toBeNull();
    await user.click(screen.getByRole('button', { name: T.overview }));
    const gaps = await screen.findByText(T.gapsCount(2));
    expect(app.location()).toBe(INFRASTRUCTURE_PATH);
    expect(screen.getByText(T.select)).toBeTruthy();
    expect(gaps.closest('details')?.open).toBe(false);
    const stale = { area: 'storage', reason: 'stale' } as const;
    const timeout = { area: 'activity', reason: 'timeout' } as const;
    expect(screen.queryByText(T.gapReason(stale))).toBeNull();
    await user.click(gaps);
    expect(await screen.findByText(T.gapReason(stale))).toBeTruthy();
    expect(screen.getByText(T.gapReason(timeout))).toBeTruthy();
    expect(screen.getByText(T.gapAction(stale))).toBeTruthy();
    const backup = screen.getByRole('button', { name: 'Backups' });
    const last = backup.closest('li')?.querySelector('time');
    expect(last?.textContent).toBe(T.observed(last?.dateTime ?? '', 'Europe/Amsterdam'));
    await user.type(screen.getByRole('searchbox', { name: T.gaps }), 'k3s');
    expect(screen.queryByText(T.gapReason(stale))).toBeNull();
    await user.click(screen.getByRole('button', { name: 'k3s-master' }));
    expect(await heading('k3s-master')).toBe(document.activeElement);
    expect(screen.queryByText(T.gapsCount(2))).toBeNull();
    expect(screen.queryByText(T.noActivity)).toBeNull();
    expect(screen.queryByText(T.gapReason(timeout))).toBeNull();
    await user.click(screen.getByText(T.relatedGaps));
    expect(await screen.findByText(T.gapReason(timeout))).toBeTruthy();
    expect(screen.getByText(T.gapAction(timeout))).toBeTruthy();
    expect(screen.queryByText(T.gapReason(stale))).toBeNull();
  });

  it('previews three shared dependencies and searches the full ranking by service', async () => {
    const user = userEvent.setup();
    const app = renderApp(INFRASTRUCTURE_PATH, world());
    await user.click(await screen.findByRole('tab', { name: T.explore }));
    const risks = within(await screen.findByRole('list', { name: T.risks }));
    expect(app.location()).toContain('tab=risks');
    expect(screen.getByText(T.risksHint)).toBeTruthy();
    expect(screen.getByText(T.gapsCount(2))).toBeTruthy();
    expect(risks.queryByText(T.gapsCount(1))).toBeNull();
    expect(risks.queryByText(T.gapsCount(2))).toBeNull();
    expect(risks.getAllByRole('listitem')).toHaveLength(3);
    expect(risks.queryByRole('button', { name: 'pve-02' })).toBeNull();
    await user.click(screen.getByRole('button', { name: T.showAll }));
    expect(risks.getAllByRole('listitem')).toHaveLength(4);
    expect(risks.getByRole('button', { name: 'pve-02' })).toBe(document.activeElement);
    await user.click(screen.getByRole('button', { name: T.showLess }));
    expect(risks.getAllByRole('listitem')).toHaveLength(3);
    const search = screen.getByRole('searchbox', { name: T.search });
    await user.type(search, 'Jellyfin');
    expect(risks.getAllByRole('listitem')).toHaveLength(4);
    expect(risks.getByRole('button', { name: 'pve-02' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: T.showAll })).toBeNull();
    await user.clear(search);
    await user.type(search, 'Plex');
    expect(risks.queryByRole('button', { name: 'pve-02' })).toBeNull();
    const why = risks.getByRole('button', { name: `${T.showWhy} · Media` });
    expect(why.getAttribute('aria-expanded')).toBe('false');
    expect(risks.queryByRole('list')).toBeNull();
    await user.click(why);
    expect(why.getAttribute('aria-expanded')).toBe('true');
    const path = within(risks.getByRole('list', { name: /Plex.*Media/ }));
    expect(path.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Plex',
      'plex',
      'Media',
    ]);
    expect(path.getByText(T.evidence.mount)).toBeTruthy();
    await user.click(path.getByRole('button', { name: 'plex' }));
    expect(await heading('plex')).toBe(document.activeElement);
    expect(app.location()).not.toContain('tab=risks');
    expect(region(T.affected).getByText('Plex')).toBeTruthy();
  });

  it('distinguishes an empty ranking on an incomplete map and explains an unassigned gap', async () => {
    const user = userEvent.setup();
    const gap = { area: 'inventory', reason: 'limit' } as const;
    const box = recordingWorld({}, async (call, response) => {
      if (!call.path.endsWith(INFRASTRUCTURE_PATH)) return response;
      return jsonAnswer({
        ...(await response.json()),
        nodes: [],
        edges: [],
        problems: [],
        partial: true,
        gaps: [gap],
        risks: [],
      });
    });
    renderApp('/infrastructure?tab=risks', mockedServices(box.fetch));
    expect(await screen.findByText(T.noRisksPartial)).toBeTruthy();
    expect(screen.getByRole('tab', { name: T.explore, selected: true })).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: T.overview }));
    await user.click(await screen.findByText(T.gapsCount(1)));
    expect(await screen.findByText(T.gapUnknown)).toBeTruthy();
    expect(screen.getByText(T.gapAction(gap))).toBeTruthy();
    expect(within(screen.getByRole('tablist', { name: T.title })).getAllByRole('tab')).toHaveLength(1);
  });

  it('honours a link to empty recurring problems and omits Show all for a short ranking', async () => {
    const user = userEvent.setup();
    const box = recordingWorld({}, async (call, response) => {
      if (!call.path.endsWith(INFRASTRUCTURE_PATH)) return response;
      const view: InfrastructureView = await response.json();
      return jsonAnswer({ ...view, problems: [], risks: view.risks?.slice(0, 3) });
    });
    renderApp('/infrastructure?tab=problems', mockedServices(box.fetch));
    expect(await screen.findByText(T.noProblems)).toBeTruthy();
    expect(screen.getByRole('tab', { name: T.recurring, selected: true })).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: T.explore }));
    await screen.findByRole('list', { name: T.risks });
    expect(screen.queryByRole('tab', { name: T.recurring })).toBeNull();
    expect(screen.queryByRole('button', { name: T.showAll })).toBeNull();
  });

  it('shows how the recurring problem and its peer both depend on the same storage', async () => {
    const user = userEvent.setup();
    renderApp('/infrastructure?tab=problems', world());
    const clues = within(await screen.findByRole('region', { name: T.shared }));
    expect(clues.getByText(T.sharedHint)).toBeTruthy();
    const peer = clues.getByRole('button', { name: /^Jellyfin.*2/ });
    await user.click(clues.getByRole('button', { name: `${T.showWhy} · Media` }));
    const paths = clues.getAllByRole('list', { name: /^Depends on/ });
    expect(
      paths.map((path) =>
        within(path)
          .getAllByRole('button')
          .map((button) => button.textContent),
      ),
    ).toEqual([
      ['Plex', 'plex', 'Media'],
      ['Jellyfin', 'k3s-master', 'Media'],
    ]);
    await user.click(peer);
    expect(await heading('Jellyfin')).toBe(document.activeElement);
  });

  it('keeps the selected item when a refresh fails and marks the saved reading', async () => {
    const user = userEvent.setup();
    let fail = false;
    const box = recordingWorld({}, async (call, response) => {
      if (!call.path.endsWith(INFRASTRUCTURE_PATH)) return response;
      if (fail) return jsonAnswer({ error: { code: 'unavailable', message: 'Unavailable' } }, 503);
      return jsonAnswer({ ...(await response.json()), partial: true, gaps: undefined, risks: undefined });
    });
    renderApp('/infrastructure?tab=risks&node=server%3Apve-02', mockedServices(box.fetch));
    await heading('pve-02');
    expect(screen.getByText(T.partial)).toBeTruthy();
    expect(screen.queryByRole('tab', { name: T.explore })).toBeNull();
    fail = true;
    await user.click(screen.getByRole('button', { name: T.refresh }));
    expect(await screen.findByText(T.stale)).toBeTruthy();
    await heading('pve-02');
  });

  it('lets a search reach beyond the visible rows when an old link points to a missing item', async () => {
    const user = userEvent.setup();
    const nodes = Array.from({ length: 60 }, (_, i) => ({
      id: `device:lamp-${i}`,
      name: `Lamp ${i}`,
      kind: 'device',
      status: 'unknown',
      activities: [],
    }));
    const box = recordingWorld({}, async (call, response) => {
      if (!call.path.endsWith(INFRASTRUCTURE_PATH)) return response;
      return jsonAnswer({
        ...(await response.json()),
        nodes,
        edges: [],
        problems: [],
        gaps: [],
        risks: [],
        partial: false,
      });
    });
    renderApp('/infrastructure?node=device%3Aremoved', mockedServices(box.fetch));
    expect(await screen.findByText(T.missing, { exact: false })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^All 60/ }));
    const seen = () => screen.getAllByRole('button', { name: /^Lamp/ }).length;
    const first = seen();
    expect(first).toBeLessThan(nodes.length);
    await user.click(screen.getByRole('button', { name: T.showMore }));
    expect(seen()).toBeGreaterThan(first);
    await user.type(screen.getByRole('searchbox', { name: T.search }), 'Lamp 59{Enter}');
    await heading('Lamp 59');
    expect(screen.getByText(T.status.unknown)).toBeTruthy();
    expect(screen.getByText(T.noActivity)).toBeTruthy();
  });

  it('hides the row and makes no request on an older box, even with a direct link', async () => {
    const user = userEvent.setup();
    const asked = vi.fn();
    const box = recordingWorld({}, (call, response) => {
      if (call.path.endsWith(INFRASTRUCTURE_PATH)) asked();
      return response;
    });
    renderApp(INFRASTRUCTURE_PATH, mockedServices(box.fetch, { protocolMinor: INFRASTRUCTURE_MINOR - 1 }));
    expect(await screen.findByText(T.older)).toBeTruthy();
    await user.click(screen.getByRole('link', { name: 'Servers' }));
    const rows = await screen.findByRole('navigation', { name: 'Servers' });
    expect(within(rows).queryByRole('link', { name: /^Infrastructure/ })).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it('takes even an invited admin to the channels instead of the owner’s page', async () => {
    const app = renderApp(INFRASTRUCTURE_PATH, fixtureServices({ channels: 'admin' }));
    await waitFor(() => expect(app.location()).toMatch(/^\/channels/));
    expect(screen.queryByRole('heading', { name: T.title })).toBeNull();
  });
});
