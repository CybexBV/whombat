import { describe, expect, it } from 'vitest';
import { parsePushTapUrl, pushTapUrl, urlFromPushData } from './routes';

const REF = 'aaaaaaaaaaaaaaaaaaaaaa';
const FROM = 'gzrQKpY9BK36_PB_nhZoqV';

describe('a tapped push names which Whombat sent it', () => {
  it('keeps `from` through the tap’s URL', () => {
    expect(parsePushTapUrl(pushTapUrl({ kind: 'message', ref: REF, from: FROM }))).toEqual({
      kind: 'message',
      ref: REF,
      from: FROM,
    });
  });

  it('reads it from an iPhone’s push and leaves out anything that isn’t a code', () => {
    const url = urlFromPushData({ w: { kind: 'approval', ref: REF, from: FROM } });
    expect(parsePushTapUrl(url)?.from).toBe(FROM);
    expect(parsePushTapUrl(`whombat://push?kind=message&ref=${REF}&from=short`)).toEqual({
      kind: 'message',
      ref: REF,
    });
    expect(parsePushTapUrl(pushTapUrl({ kind: 'message', ref: REF }))).toEqual({ kind: 'message', ref: REF });
  });
});
