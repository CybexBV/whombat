/**
 * The web's addresses of the Projects place open its pages on the phone; a question asked in a project's chat opens
 * its thread.
 */
import { describe, expect, it } from 'vitest';
import { projectScreenUrl } from './projectLinks';
import { appScreenUrlForPath } from './routes';

describe('a Projects link', () => {
  it('opens All projects and one project, with or without a burrow', () => {
    expect(appScreenUrlForPath('/projects')).toBe('whombat://projects');
    expect(appScreenUrlForPath('/projects/cdp_fixture-shop')).toBe('whombat://projects/cdp_fixture-shop');
    expect(appScreenUrlForPath('/acme/projects/cdp_fixture-shop/')).toBe(
      'whombat://projects/cdp_fixture-shop',
    );
  });

  it('opens the thread a question links to', () => {
    expect(appScreenUrlForPath('/projects/cdp_fixture-shop?thread=msg_root1')).toBe(
      'whombat://threads/msg_root1',
    );
  });

  it('leaves other paths alone', () => {
    expect(projectScreenUrl('/projects/not-a-project')).toBeNull();
    expect(projectScreenUrl('/things/projects')).toBeNull();
    expect(projectScreenUrl('/projectsx')).toBeNull();
  });
});
