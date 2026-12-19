import { describe, expect, it } from 'vitest';
import type { Services } from '../services';
import { appLinkUrl } from './burrows';

const services = {
  links: { managedBase: 'https://app.whombat.com', boxParam: '12D3KooWExample' },
  config: { WHOMBAT_APP_URL: 'https://app.whombat.com' },
} as unknown as Services;

describe('appLinkUrl', () => {
  it('puts a path on the app origin and names the box', () => {
    expect(appLinkUrl(services, '/hq/inbox')).toBe('https://app.whombat.com/hq/inbox?box=12D3KooWExample');
  });

  it('leaves a whole address alone', () => {
    const url = 'https://app.whombat.com/things/thg_1?box=12D3KooWExample';
    expect(appLinkUrl(services, url)).toBe(url);
  });
});
