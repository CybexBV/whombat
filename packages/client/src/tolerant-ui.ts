/**
 * Tolerant decoding for screens and UI answers without pulling realtime event schemas into boot.
 */
import { resolveLanguage } from '@whombat/core/i18n/locale';
import { decodeTolerant, type SkippedItem } from '@whombat/protocol/session';
import type { z } from 'zod';

/** What a screen shows for something only a newer app can show. */
export const NEEDS_NEWER_APP = 'This needs a newer version of the app.';

/** A screen whose answer a security view reads strictly didn't match: the way out. */
export const SCREEN_NEEDS_NEWER_APP =
  'This needs a newer version of the app. Reload to get the newest version.';

/** “1 item needs a newer version of the app.”, “3 items need …”. */
export function itemsNeedNewerApp(n: number, locale?: string | null): string {
  if (resolveLanguage(locale) === 'nl') {
    return n === 1
      ? 'Voor 1 item heb je een nieuwere versie van de app nodig.'
      : `Voor ${n} items heb je een nieuwere versie van de app nodig.`;
  }
  return n === 1 ? '1 item needs a newer version of the app.' : `${n} items need a newer version of the app.`;
}

/** Part of what's on screen didn't match strictly. */
export const PART_NEEDS_NEWER_APP = 'Part of this page needs a newer version of the app.';

/** The card a message gets in place of one of a kind this app doesn't know. */
export const UNSUPPORTED_CARD = {
  kind: 'pill',
  text: NEEDS_NEWER_APP,
  tone: 'neutral',
  unsupported: true,
} as const;

/** Whether a card is the placeholder of one this app doesn't know. */
export function isUnsupportedCard(
  card: { kind: string; text?: unknown; unsupported?: unknown } | null | undefined,
): boolean {
  return card?.kind === 'pill' && (card.unsupported === true || card.text === NEEDS_NEWER_APP);
}

/**
 * Where a list's left-out items are counted: an own, enumerable member of the object holding the list, so it survives
 * spreads and the query cache's structural sharing; read it with `unsupportedItems`.
 */
const UNSUPPORTED_ITEMS = '__unsupportedItems';

/** How many items of an `items` list held by `holder` this app left out (placeholder rows to show). */
export function unsupportedItems(holder: object | null | undefined): number {
  const n = (holder as Record<string, unknown> | null | undefined)?.[UNSUPPORTED_ITEMS];
  return typeof n === 'number' ? n : 0;
}

export type UiDecodeResult<T> =
  | { ok: true; data: T; skipped: SkippedItem[] }
  | { ok: false; error: z.ZodError };

/** `decodeTolerant`, then the placeholders above in the decoded value. */
export function decodeForUi<S extends z.ZodType>(schema: S, value: unknown): UiDecodeResult<z.output<S>> {
  const r = decodeTolerant(schema, value);
  if (!r.ok || r.skipped.length === 0) return r;
  placeholders(r.data, r.skipped);
  return r;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * The object at `path` (a path into the value before the repairs) in the decoded value: list indexes move down by the
 * items dropped before them in the same list. Null when it is gone (inside a dropped item) or not an object.
 */
function locate(root: unknown, path: readonly (string | number)[], drops: SkippedItem[]): unknown {
  let at: unknown = root;
  for (let i = 0; i < path.length; i++) {
    const k = path[i] as string | number;
    if (Array.isArray(at) && typeof k === 'number') {
      const list = path.slice(0, i);
      let shift = 0;
      for (const d of drops) {
        if (d.path.length !== i + 1 || !list.every((s, j) => s === d.path[j])) continue;
        const j = d.path[i] as number;
        if (j === k) return null;
        if (j < k) shift++;
      }
      at = at[k - shift];
    } else if (isObject(at)) at = at[k as string];
    else return null;
  }
  return at;
}

function placeholders(data: unknown, skipped: SkippedItem[]): void {
  const drops = skipped.filter((s) => s.action === 'dropped');
  for (const s of skipped) {
    const key = s.path.at(-1);
    if (s.action === 'nulled' && key === 'card') {
      const message = locate(data, s.path.slice(0, -1), drops);
      if (isObject(message) && message.card === null) message.card = { ...UNSUPPORTED_CARD };
      continue;
    }
    if (s.action === 'dropped' && s.path.at(-2) === 'items') {
      const holder = locate(data, s.path.slice(0, -2), drops);
      if (isObject(holder) && !Array.isArray(holder))
        holder[UNSUPPORTED_ITEMS] = unsupportedItems(holder) + 1;
    }
  }
}

export { type LeftOut, leftOut, noteSkipped, noteStrict } from './left-out';
