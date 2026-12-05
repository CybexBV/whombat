/**
 * Screens in the app (Whombat desk-display.md DK-217; desk-display-web.md AP-10150…AP-10155): the sidebar's place once
 * its switch is on, after Finance and before Files, selected on its pages; the addresses; and the fake desk's switch,
 * which the fixture worlds play.
 */
import { createFakeDesk, fakeDeskApi } from '@whombat/client/desk/fake';
import { describe, expect, it } from 'vitest';
import { buildAssistantSidebarModel } from '../../app/shell/assistantSidebarModel';
import { parseShellLocation } from '../../app/shell/location';
import { SCREENS_SETTINGS_HREF, screensPageHref } from './ScreensPage';

const nav = (screens: boolean | undefined, finance = false) =>
  buildAssistantSidebarModel(
    {
      burrow: { name: 'Burrow HQ', slug: 'burrow-hq' } as never,
      me: { id: 'prn_mara', name: 'Mara' } as never,
    },
    { location: { kind: 'screens' }, things: [], chats: [], needsYou: null, finance, screens },
  ).nav;

describe('Screens’ place', () => {
  it('shows once Screens in the app is on, between Finance and Files, selected on its pages', () => {
    const ids = nav(true, true).map((r) => r.id);
    expect(ids.indexOf('screens')).toBe(ids.indexOf('finance') + 1);
    expect(ids.indexOf('files')).toBe(ids.indexOf('screens') + 1);
    const row = nav(true).find((r) => r.id === 'screens');
    expect(row).toMatchObject({ href: '/screens', selected: true });
    expect(nav(false).map((r) => r.id)).not.toContain('screens');
    expect(nav(undefined).map((r) => r.id)).not.toContain('screens');
  });

  it('is the place of the page and of each screen’s own address', () => {
    expect(parseShellLocation('/screens')).toEqual({ kind: 'screens' });
    expect(parseShellLocation('/screens/box')).toEqual({ kind: 'screens' });
    expect(parseShellLocation('/screens/out_hdmi-1/more')).toEqual({ kind: 'other' });
    expect(screensPageHref()).toBe('/screens');
    expect(screensPageHref('scr_kitchen01')).toBe('/screens/scr_kitchen01');
    expect(SCREENS_SETTINGS_HREF).toBe('/settings?tab=screens');
  });
});

const viewer = { personId: 'prn_mara0001', name: 'Mara' };

describe('the fake desk’s switch', () => {
  it('starts off, turns on and off, and keeps the choice in its snapshot', async () => {
    const desk = createFakeDesk({ screens: true });
    const api = fakeDeskApi(desk, viewer);
    expect((await api.screens()).inApp).toBe(false);
    expect((await api.updateScreens({ inApp: true })).inApp).toBe(true);
    expect(desk.snapshot().inApp).toBe(true);
    const again = createFakeDesk({ screens: true, initial: desk.snapshot() });
    expect((await fakeDeskApi(again, viewer).screens()).inApp).toBe(true);
    expect((await api.updateScreens({ inApp: false })).inApp).toBe(false);
    expect(desk.snapshot().inApp).toBeUndefined();
  });
});
