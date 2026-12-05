import { describe, expect, it } from 'vitest';
import { parsePushTapUrl, pushTapUrl, urlFromPushData } from './routes';

const REF = 'aaaaaaaaaaaaaaaaaaaaaa';
const FROM = 'gzrQKpY9BK36_PB_nhZoqV';

describe('a tapped push names which Whombat sent it', () => {
  it('keeps `from` through the tap’s URL, from an iPhone’s push too, and leaves out anything that isn’t a code', () => {
    expect(parsePushTapUrl(pushTapUrl({ kind: 'message', ref: REF, from: FROM }))).toEqual({
      kind: 'message',
      ref: REF,
      from: FROM,
    });
    // From an iPhone’s push too; anything that isn’t a code is left out.
    const url = urlFromPushData({ w: { kind: 'approval', ref: REF, from: FROM } });
    expect(parsePushTapUrl(url)?.from).toBe(FROM);
    expect(parsePushTapUrl(`whombat://push?kind=message&ref=${REF}&from=short`)).toEqual({
      kind: 'message',
      ref: REF,
    });
    expect(parsePushTapUrl(pushTapUrl({ kind: 'message', ref: REF }))).toEqual({ kind: 'message', ref: REF });
  });
});
