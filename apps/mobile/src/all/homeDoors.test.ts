import { describe, expect, it } from 'vitest';
import { HOME_DOORS, homeDoorOnWeb, homeDoorUrl } from './homeDoors';

const LINDEN = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';

describe('the doors from Whombat’s Inbox into a home', () => {
  it('are plain links to the home’s pages on the hosted app, naming nothing but the page', () => {
    const urls = HOME_DOORS.map((d) => homeDoorUrl('https://app.example.com/', LINDEN, d.key));
    expect(urls).toEqual([
      `https://app.example.com/homebox/${LINDEN}/rooms`,
      `https://app.example.com/homebox/${LINDEN}/energy`,
      `https://app.example.com/homebox/${LINDEN}/devices`,
      `https://app.example.com/homebox/${LINDEN}/automations/new`,
      `https://app.example.com/homebox/${LINDEN}/assistant`,
    ]);
    for (const url of urls) expect(url).not.toMatch(/[?#]/);
  });

  it('open Ask on the web only, and nothing without an origin or a home', () => {
    expect(HOME_DOORS.filter((d) => homeDoorOnWeb(d.key)).map((d) => d.key)).toEqual(['ask']);
    for (const origin of [
      'http://app.example.com',
      'https://x@y.example',
      'https://app.example.com/?q=test',
    ]) {
      expect(homeDoorUrl(origin, LINDEN, 'devices')).toBeNull();
    }
    for (const box of ['..', ' ', `${LINDEN}/other`]) {
      expect(homeDoorUrl('https://app.example.com', box, 'devices')).toBeNull();
    }
    expect(homeDoorUrl(null, LINDEN, 'energy')).toBeNull();
    expect(homeDoorUrl('https://app.example.com', ' ', 'energy')).toBeNull();
  });
});
