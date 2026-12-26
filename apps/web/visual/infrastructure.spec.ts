/** Start on the summary. Only a choice should reveal a machine, its dependencies or a restart's details. */
import { resolve } from 'node:path';
import { createHostsWorld } from '@whombat/client/hosts/fixtures';
import { type InfrastructureView, infrastructureRisks } from '@whombat/core/domain';
import { FROZEN_NOW } from '@whombat/visual-tools';
import { expect, OUT, openApp, seedQueries, settle, THEMES, test } from './support/harness';

for (const theme of THEMES) {
  test(`A large infrastructure stays compact at phone width (${theme})`, async ({ page }) => {
    await openApp(page, { path: '/infrastructure', theme, width: 390, height: 844 });
    const screen = page.locator('[data-page="infrastructure"]');
    await expect(screen.getByRole('tab', { name: 'Overview' })).toBeVisible();
    const at = FROZEN_NOW.toISOString();
    const view: InfrastructureView = {
      at,
      timeZone: 'Europe/Amsterdam',
      changeWindow: { start: '02:00', end: '04:00' },
      partial: true,
      problems: [],
      nodes: [],
      edges: [],
      gaps: [],
    };
    for (let i = 1; i <= 20; i++) {
      const host = `server:host-${i}`;
      view.nodes.push({
        id: host,
        name: `Host ${i}`,
        kind: 'server',
        status: 'up',
        activities: i === 1 ? [{ kind: 'backup', count: 1, at }] : [],
      });
      if (i <= 5) view.gaps?.push({ nodeId: host, area: 'guest', reason: 'timeout' });
      for (let j = 1; j <= 16; j++) {
        const id = `${host}/guest/${j}`;
        view.nodes.push({ id, name: `Worker ${i}–${j}`, kind: 'vm', status: 'up', activities: [] });
        view.edges.push({ from: id, to: host, kind: 'runs_on', evidence: 'host' });
      }
    }
    await seedQueries(page, 'things.infrastructure', { ...view, risks: infrastructureRisks(view) });
    await expect(screen.getByText('5 missing readings')).toBeVisible();
    await expect(screen.getByRole('tab')).toHaveCount(2);
    await expect(screen.getByRole('button', { name: /^Host / })).toHaveCount(0);
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-phone-${theme}.png`) });
    await screen.getByRole('tab', { name: 'Explore', exact: true }).click();
    const rows = screen.getByRole('listitem');
    await expect(rows).toHaveCount(3);
    await expect(screen.getByText('5 missing readings')).toHaveCount(1);
    await expect(screen.getByRole('button', { name: 'Show all' })).toBeInViewport();
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-phone-explore-${theme}.png`) });
    await screen.getByRole('button', { name: 'Show all' }).click();
    await expect(rows).toHaveCount(20);
    await expect(rows.nth(3).getByRole('button', { name: /^Host / })).toBeFocused();
  });

  test(`Infrastructure and a repeat problem (${theme})`, async ({ page }) => {
    await openApp(page, { path: '/servers', theme });
    await page.locator('[data-row="infrastructure"]').click();
    const screen = page.locator('[data-page="infrastructure"]');
    const panel = screen.getByRole('tabpanel');
    const overview = screen.getByRole('tab', { name: 'Overview', exact: true });
    const readings = panel.locator('summary').filter({ hasText: '2 missing readings' });
    await expect(overview).toHaveAttribute('aria-selected', 'true');
    await expect(readings).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'blackbox' })).toHaveCount(0);
    await expect(screen.locator('#infrastructure-affected')).toHaveCount(0);
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-${theme}.png`) });
    await readings.click();
    await expect(panel).toContainText('Backups');
    await expect(panel).toContainText('k3s-master');
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-gaps-${theme}.png`) });
    await readings.click();
    await panel.getByRole('button', { name: /^All / }).click();
    await panel.getByRole('button', { name: /^blackbox/ }).click();
    await expect(screen.getByRole('heading', { level: 2, name: 'blackbox' })).toBeFocused();
    await expect(screen.locator('#infrastructure-affected')).toContainText('Plex');
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-selected-${theme}.png`) });
    await screen.getByRole('tab', { name: 'Explore', exact: true }).click();
    const dependencies = panel.getByRole('list', { name: 'Shared dependencies' });
    await expect(dependencies.getByRole('listitem')).toHaveCount(3);
    await expect(dependencies.locator('summary')).toHaveCount(0);
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-explore-${theme}.png`) });
    await panel.getByRole('button', { name: 'Show all' }).click();
    await expect(dependencies.getByRole('listitem')).toHaveCount(4);
    await panel.getByRole('button', { name: 'Show why · Media', exact: true }).click();
    await expect(panel.getByRole('list', { name: 'Depends on' }).first()).toBeVisible();
    const sharedStorage = panel
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: 'Show why · Media', exact: true }) });
    await expect(sharedStorage).toContainText('k3s-master');
    await expect(sharedStorage).not.toContainText('out of date');
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-risks-${theme}.png`) });
    await overview.click();
    const search = screen.getByRole('searchbox');
    await search.fill('AgentDVR');
    await search.press('Enter');
    await expect(screen.getByRole('heading', { level: 2, name: 'AgentDVR' })).toBeFocused();
    await screen.getByRole('region', { name: 'Depends on' }).getByRole('button', { name: /Media/ }).click();
    await expect(screen.getByRole('heading', { level: 2, name: 'Media' })).toBeVisible();
    await screen.getByRole('tab', { name: /Recurring problems/ }).click();
    await expect(panel).toContainText('pve-02');
    await expect(panel).toContainText('Follow-up');
    const common = panel.getByRole('region', { name: 'Possible common causes' });
    await expect(common).toContainText('Jellyfin');
    await common.getByRole('button', { name: /Show why/ }).click();
    await expect(common.getByRole('list', { name: 'Depends on' })).toHaveCount(2);
    await common.scrollIntoViewIfNeeded();
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `recurring-${theme}.png`) });
    await panel.getByRole('button', { name: 'Dependency map' }).first().click();
    await expect(screen.getByRole('heading', { level: 2, name: 'pve-02' })).toBeVisible();
    await screen.getByRole('link', { name: 'Open details' }).first().click();
    // The standard visual world has the Servers list but no detail reads.
    await seedQueries(page, 'hosts.getServer', createHostsWorld(FROZEN_NOW.getTime()).details.get('pve-02'));
    await page.getByRole('button', { name: 'More for pve-02' }).click();
    await page.getByRole('menuitem', { name: 'Restart pve-02' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('status')).toContainText('backup');
    await expect(dialog.getByRole('status')).toContainText('wait');
    await expect(dialog).not.toContainText('k3s-master');
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-restart-${theme}.png`) });
    await dialog.getByRole('button', { name: 'Show details' }).click();
    await expect(dialog).toContainText('1 backup');
    await expect(dialog).toContainText('k3s-master');
    await expect(dialog).not.toContainText('out of date');
    await expect(dialog).toContainText('02:00–04:00');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
  });
}
