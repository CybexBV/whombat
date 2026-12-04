import { describe, expect, it } from 'vitest';
import type { ScanImage, ScanResult } from './scan-worker';
import { financeReadText, planScan, routeShowsPdfPages } from './turn';

const picture = (page: number): ScanImage => ({
  page,
  mediaType: 'image/jpeg',
  ext: 'jpg',
  bytes: new Uint8Array([page]),
  width: 1240,
  height: 1754,
});

/** Two pages: page 1's JPEG goes, page 2 draws a JBIG2 scan that can't (the mixed encodings of one scanner). */
const MIXED: ScanResult = { ok: true, pages: 2, images: [picture(1)], shown: [1], unshown: [2] };

describe('planScan', () => {
  it('counts only the pages a route without PDF pages is shown, and never sends it the PDF', () => {
    const plan = planScan(MIXED, { textPages: new Set(), pageCount: 2, pdfFits: true, pdfShowsPages: false });
    expect(plan.sendOriginal).toBe(false);
    expect(plan.coverage).toEqual({ pages: 1, of: 2 });
    expect(plan.coverageUnknown).toBe(false);
  });

  it('gives Claude the PDF itself only on Digger: Hermes gives every model pictures and text', () => {
    expect(routeShowsPdfPages('digger', 'claude')).toBe(true);
    expect(routeShowsPdfPages('hermes', 'claude')).toBe(false);
    expect(routeShowsPdfPages('digger', 'codex')).toBe(false);
    expect(routeShowsPdfPages('digger', 'local')).toBe(false);
  });

  it('counts a page in bands, one shown and one left out, as seen only in part', () => {
    const striped: ScanResult = {
      ok: true,
      pages: 2,
      images: [picture(1), picture(2)],
      shown: [1, 2],
      unshown: [1],
    };
    const plan = planScan(striped, {
      textPages: new Set([1]),
      pageCount: 2,
      pdfFits: true,
      pdfShowsPages: false,
    });
    expect(plan.coverage).toEqual({ pages: 0, of: 2 });
  });

  it('plans nothing for the model of a scan whose pages it can’t be shown, so the read fails before a turn', () => {
    const ccitt: ScanResult = { ok: true, pages: 2, images: [], shown: [], unshown: [1, 2] };
    const plan = planScan(ccitt, { textPages: new Set(), pageCount: 2, pdfFits: true, pdfShowsPages: false });
    expect([plan.images, plan.sendOriginal]).toEqual([[], false]);
    // Unread, the PDF goes only where it is read whole.
    const broken = planScan(null, {
      textPages: new Set(),
      pageCount: 2,
      pdfFits: true,
      pdfShowsPages: false,
    });
    expect([broken.images, broken.sendOriginal, broken.coverageUnknown]).toEqual([[], false, true]);
  });

  it('counts a page by its text only when no page-sized picture of it was left out', () => {
    const withText = planScan(MIXED, {
      textPages: new Set([2]),
      pageCount: 2,
      pdfFits: true,
      pdfShowsPages: false,
    });
    expect(withText.coverage).toEqual({ pages: 1, of: 2 });
    const textOnly: ScanResult = { ...MIXED, unshown: [] };
    const read = planScan(textOnly, {
      textPages: new Set([2]),
      pageCount: 2,
      pdfFits: true,
      pdfShowsPages: false,
    });
    expect(read.coverage).toBeNull();
  });

  it('sees every page on a route that reads the PDF’s pages itself', () => {
    const plan = planScan(MIXED, { textPages: new Set(), pageCount: 2, pdfFits: true, pdfShowsPages: true });
    expect([plan.sendOriginal, plan.coverage, plan.coverageUnknown]).toEqual([true, null, false]);
    // Too big to go: only the pictures count again.
    const big = planScan(MIXED, { textPages: new Set(), pageCount: 2, pdfFits: false, pdfShowsPages: true });
    expect([big.sendOriginal, big.coverage]).toEqual([false, { pages: 1, of: 2 }]);
  });

  it('says it can’t tell how much was seen when the PDF couldn’t be read, unless the route reads it whole', () => {
    const broken: ScanResult = { ok: false, why: 'broken' };
    expect(
      planScan(broken, { textPages: new Set(), pageCount: 2, pdfFits: true, pdfShowsPages: false }),
    ).toMatchObject({
      coverage: null,
      coverageUnknown: true,
    });
    expect(
      planScan(null, { textPages: new Set(), pageCount: 2, pdfFits: true, pdfShowsPages: true }),
    ).toMatchObject({
      sendOriginal: true,
      coverageUnknown: false,
    });
    // Every page the PDF reader counted has text, which the model gets whole.
    expect(
      planScan(broken, { textPages: new Set([1, 2]), pageCount: 2, pdfFits: true, pdfShowsPages: false }),
    ).toMatchObject({ coverage: null, coverageUnknown: false });
  });

  it('counts a page by its text only when all of it fits in what the model is sent', () => {
    expect(financeReadText([{ page: 1, text: '  ' }])).toBeNull();
    const long = 'x'.repeat(30_000);
    const sent = financeReadText([
      { page: 3, text: 'Totaal 12,10' },
      { page: 1, text: long },
      { page: 2, text: long },
    ]);
    expect([...(sent?.whole ?? [])]).toEqual([1]);
    expect(sent?.text.length).toBe(40_000);
    expect(sent?.text.startsWith('--- Page 1 ---')).toBe(true);
    const short = financeReadText([
      { page: 2, text: 'Page two' },
      { page: 1, text: 'Page one' },
    ]);
    expect([...(short?.whole ?? [])]).toEqual([1, 2]);
  });
});
