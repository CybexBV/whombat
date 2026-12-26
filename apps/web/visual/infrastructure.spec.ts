/** A server's downstream services, then a link back from the problem to the right machine. */
import { resolve } from 'node:path';
import { createHostsWorld } from '@whombat/client/hosts/fixtures';
import { FROZEN_NOW } from '@whombat/visual-tools';
import { expect, OUT, openApp, seedQueries, settle, THEMES, test } from './support/harness';

for (const theme of THEMES) {
  test(`Infrastructure and a repeat problem (${theme})`, async ({ page }) => {
    await openApp(page, { path: '/servers', theme });
    await page.locator('[data-row="infrastructure"]').click();
    const screen = page.locator('[data-page="infrastructure"]');
    const heading = screen.getByRole('heading', { level: 2, name: 'blackbox' });
    await expect(heading).toBeVisible();
    await expect(screen.locator('#infrastructure-affected')).toContainText('Plex');
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-${theme}.png`) });
    const panel = screen.getByRole('tabpanel');
    await panel.getByRole('button', { name: /^Missing readings/ }).click();
    await expect(panel).toContainText('Backups');
    await expect(panel).toContainText('k3s-master');
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-gaps-${theme}.png`) });
    await screen.getByRole('tab', { name: /^Risks/ }).click();
    await panel.getByRole('button', { name: 'Show why · Media', exact: true }).click();
    await expect(panel.getByRole('list', { name: 'Depends on' }).first()).toBeVisible();
    const sharedStorage = panel
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: 'Show why · Media', exact: true }) });
    await sharedStorage.locator('summary').click();
    await expect(sharedStorage).toContainText('k3s-master');
    await expect(sharedStorage).not.toContainText('out of date');
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-risks-${theme}.png`) });
    await screen.getByRole('tab', { name: 'Dependency map' }).click();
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
    await expect(dialog).toContainText('1 backup');
    await expect(dialog).toContainText('k3s-master');
    await expect(dialog).not.toContainText('out of date');
    await expect(dialog).toContainText('02:00–04:00');
    await settle(page);
    await page.screenshot({ path: resolve(OUT, `infrastructure-restart-${theme}.png`) });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
  });
}
