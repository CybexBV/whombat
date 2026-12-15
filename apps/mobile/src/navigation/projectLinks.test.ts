/**
 * The web's addresses of the Projects place open its pages on the phone (a project, its settings and its chat); a
 * question asked in a project's chat opens its thread.
 */
import { describe, expect, it } from 'vitest';
import { PROJECT_LINKS, projectScreenUrl } from './projectLinks';
import { appScreenUrlForPath, LINKING_SCREENS } from './routes';

describe('a Projects link', () => {
  it('opens All projects and one project, with or without a burrow', () => {
    expect(appScreenUrlForPath('/projects')).toBe('whombat://projects');
    expect(appScreenUrlForPath('/projects/cdp_fixture-shop')).toBe('whombat://projects/cdp_fixture-shop');
    expect(appScreenUrlForPath('/acme/projects/cdp_fixture-shop/')).toBe(
      'whombat://projects/cdp_fixture-shop',
    );
  });

  it('opens a project’s settings and its chat', () => {
    expect(appScreenUrlForPath('/acme/projects/cdp_fixture-shop/settings')).toBe(
      'whombat://projects/cdp_fixture-shop/settings',
    );
    expect(appScreenUrlForPath('/projects/cdp_fixture-shop/chat/')).toBe(
      'whombat://projects/cdp_fixture-shop/chat',
    );
    // The app's address opens the screen whose pattern it fits, and no other of the place's.
    const fits = (url: string) =>
      Object.entries(PROJECT_LINKS)
        .filter(([, pattern]) =>
          new RegExp(`^${pattern.replace(/:[A-Za-z]+/g, '[^/]+')}$`).test(url.replace('whombat://', '')),
        )
        .map(([screen]) => screen);
    expect(fits('whombat://projects/cdp_fixture-shop/settings')).toEqual(['CodeProjectSettings']);
    expect(fits('whombat://projects/cdp_fixture-shop/chat')).toEqual(['CodeProjectChat']);
    expect(fits('whombat://projects/cdp_fixture-shop')).toEqual(['CodeProject']);
    expect(LINKING_SCREENS).toMatchObject(PROJECT_LINKS);
  });

  it('opens the thread a question links to', () => {
    expect(appScreenUrlForPath('/projects/cdp_fixture-shop?thread=msg_root1')).toBe(
      'whombat://threads/msg_root1',
    );
  });

  it('leaves other paths alone', () => {
    expect(projectScreenUrl('/projects/not-a-project')).toBeNull();
    expect(projectScreenUrl('/projects/cdp_fixture-shop/elsewhere')).toBeNull();
    expect(projectScreenUrl('/things/projects')).toBeNull();
    expect(projectScreenUrl('/projectsx')).toBeNull();
  });
});
