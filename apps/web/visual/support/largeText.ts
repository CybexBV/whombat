/**
 * Twice the reader's text size, as a browser's or phone's text setting sets it: the root's size, which rem follows and
 * px doesn't. A screen's words read with it must draw at least 1.95 times as big as before and stay on the screen; a
 * word sized in px stays as it was and reads as tiny beside the rest.
 */
import type { Page } from '@playwright/test';
import { expect, settle } from './harness';

/** The words to read, by what a person calls them: the first visible match of each selector. */
export type TextPicks = Readonly<Record<string, string>>;

interface TextRead {
  size: number;
  left: number;
  right: number;
}

/** Each pick's computed text size and where it sits, or null when nothing visible matches. */
export async function readText(page: Page, picks: TextPicks): Promise<Record<string, TextRead | null>> {
  return page.evaluate((picks) => {
    const out: Record<string, { size: number; left: number; right: number } | null> = {};
    for (const [what, selector] of Object.entries(picks)) {
      const el = [...document.querySelectorAll(selector)].find((n) => {
        const r = n.getBoundingClientRect();
        return r.width > 1 && r.height > 1 && getComputedStyle(n).visibility !== 'hidden';
      });
      const r = el?.getBoundingClientRect();
      out[what] =
        el && r
          ? { size: Number.parseFloat(getComputedStyle(el).fontSize), left: r.left, right: r.right }
          : null;
    }
    return out;
  }, picks);
}

/** Sets the root's text size to twice the browser's, as the large-text checks do. */
export async function enlargeText(page: Page): Promise<void> {
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await settle(page);
}

/**
 * Reads `picks`, doubles the text size and reads them again: each must be on the page both times, at least 1.95 times
 * as big after, and inside the screen's width. Returns the sizes read (`what: 14px → 28px`) to save beside a picture.
 * The page stays at twice the text size.
 */
export async function expectTextGrows(page: Page, picks: TextPicks, where: string): Promise<string[]> {
  const before = await readText(page, picks);
  await enlargeText(page);
  const after = await readText(page, picks);
  const width = page.viewportSize()?.width ?? Number.POSITIVE_INFINITY;
  const names = Object.keys(picks);
  const sizes = names.map(
    (what) => `${what}: ${before[what]?.size ?? '–'}px → ${after[what]?.size ?? '–'}px`,
  );
  const missing = names.filter((what) => !before[what] || !after[what]);
  const small = names.filter((what) => {
    const [b, a] = [before[what], after[what]];
    return b && a && a.size < b.size * 1.95;
  });
  const outside = names.filter((what) => {
    const a = after[what];
    return a && (a.left < -0.5 || a.right > width + 0.5);
  });
  expect.soft(missing, `${where}: every word read is on the page`).toEqual([]);
  expect
    .soft(
      small.map((what) => `${what}: ${before[what]?.size}px → ${after[what]?.size}px`),
      `${where}: twice the text size draws the words at least 1.95 times as big`,
    )
    .toEqual([]);
  expect.soft(outside, `${where}: every word read stays on a ${width}px screen`).toEqual([]);
  return sizes;
}
