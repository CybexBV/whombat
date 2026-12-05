/**
 * Screens in the app (Whombat desk-display.md DK-217; desk-display-web.md AP-10150…AP-10155): the sidebar's place once
 * its switch is on, after Finance and before Files, selected on its pages; and the addresses.
 */
import { describe, expect, it } from 'vitest';
import { buildAssistantSidebarModel } from '../../app/shell/assistantSidebarModel';
import { parseShellLocation } from '../../app/shell/location';
import { screensPageHref } from './ScreensPage';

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
  });
});
