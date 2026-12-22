/**
 * A home's page only the hosted app has opens in the app's own browser, never through the phone (which would hand the
 * address straight back to Whombat Home), and the same address coming straight back opens nothing.
 */
import { Linking } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { inAppBrowser, openHomeWebPage } from './homeWebPage';

const tabs = vi.hoisted(() => ({
  getCustomTabsSupportingBrowsersAsync: vi.fn(),
  openBrowserAsync: vi.fn(async () => ({ type: 'opened' })),
}));
vi.mock('expo-web-browser', () => tabs);

const WALL = 'https://app.example.com/homebox/12D3KooWHomeBoxKey1/wall';

describe('a page only the hosted app has', () => {
  it('targets a browser explicitly so Android cannot send a verified Home link back to the app', async () => {
    const url = WALL.replace('/wall', '/assistant');
    tabs.getCustomTabsSupportingBrowsersAsync.mockResolvedValueOnce({
      preferredBrowserPackage: 'example.browser',
      browserPackages: ['example.browser'],
      servicePackages: ['example.browser'],
    });
    await inAppBrowser(url);
    expect(tabs.openBrowserAsync).toHaveBeenCalledExactlyOnceWith(
      url,
      expect.objectContaining({ browserPackage: 'example.browser' }),
    );
    tabs.getCustomTabsSupportingBrowsersAsync.mockResolvedValueOnce({
      browserPackages: [],
      servicePackages: [],
    });
    await expect(inAppBrowser(url)).rejects.toThrow('No browser');
    expect(tabs.openBrowserAsync).toHaveBeenCalledOnce();
  });

  it('opens in the app’s own browser, and the same address straight back opens nothing', () => {
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const browser = vi.fn(async () => ({ type: 'opened' }));
    expect(openHomeWebPage(WALL, 1_000, browser)).toBe(true);
    expect(browser).toHaveBeenCalledWith(WALL);
    expect(openHomeWebPage(WALL, 3_000, browser)).toBe(false);
    expect(browser).toHaveBeenCalledTimes(1);
    // Later, or another page, opens again.
    expect(openHomeWebPage(WALL, 60_000, browser)).toBe(true);
    expect(openHomeWebPage(`${WALL.slice(0, -4)}discover`, 61_000, browser)).toBe(true);
    expect(browser).toHaveBeenCalledTimes(3);
    expect(open).not.toHaveBeenCalled();
  });

  it('asks nothing else when the app has no browser of its own', async () => {
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const browser = vi.fn(async () => {
      throw new Error('no browser');
    });
    expect(openHomeWebPage(WALL, 200_000, browser)).toBe(true);
    await vi.waitFor(() => expect(browser).toHaveBeenCalled());
    expect(open).not.toHaveBeenCalled();
  });
});
