import { describe, expect, it } from 'vitest';
import { parsePushTapUrl, pushTapUrl, urlFromPushData } from './routes';

const REF = 'aaaaaaaaaaaaaaaaaaaaaa';
const FROM = 'gzrQKpY9BK36_PB_nhZoqV';

describe('a tapped push names which Whombat sent it', () => {
  it('keeps `from` through the tap’s URL, from an iPhone’s push too, and rejects broken codes', () => {
    expect(parsePushTapUrl(pushTapUrl({ kind: 'message', ref: REF, from: FROM }))).toEqual({
      kind: 'message',
      ref: REF,
      from: FROM,
    });
    // From an iPhone’s push too; a broken code must never become an unmarked tap.
    const url = urlFromPushData({ w: { kind: 'approval', ref: REF, from: FROM } });
    expect(parsePushTapUrl(url)?.from).toBe(FROM);
    for (const trail of ['&from=short', '&from=', `&from=bad&from=${FROM}`, `&from=${FROM}&from=${FROM}`]) {
      expect(parsePushTapUrl(`whombat://push?kind=message&ref=${REF}${trail}`)).toBeNull();
    }
    expect(urlFromPushData({ w: { kind: 'message', ref: REF, from: 42 } })).toBeNull();
    for (const w of [null, 'bad', { kind: 'message', from: FROM }]) {
      expect(urlFromPushData({ w, path: '/approvals/1', burrow: 'hq' })).toBeNull();
    }
    expect(parsePushTapUrl(pushTapUrl({ kind: 'message', ref: REF }))).toEqual({ kind: 'message', ref: REF });
  });
});
