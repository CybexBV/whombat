/**
 * The pictures made for a read (a PDF's page pictures, or a photo's smaller copy, `photo-copy.ts`), made once per read
 * however often the runner fetches them, and kept only while the read runs: a read that ends, with a report or without, forgets its scan at once (`disposeReadScan`), and a scan
 * still being found when its read ended is handed to whoever waits for it but never kept. Bounded besides: at most
 * `SCANS_KEPT` reads at once, none longer than a read may run.
 */
import { FINANCE_AI_READ_MAX_MS } from './limits';
import type { ScanImage } from './scan-worker';

/** What a read's model is given of its document, and how much of it that shows. */
export interface ReadScan {
  /** The pictures made for the read: a PDF's page pictures, or a photo's smaller copy. */
  images: ScanImage[];
  /** Whether the document itself goes too. */
  sendOriginal: boolean;
  /** How many of the document's first pages the model sees, when that is fewer than it has. */
  coverage: { pages: number; of: number } | null;
  /** Whether Whombat can't tell how much of the document the model sees. */
  coverageUnknown: boolean;
}

interface Held {
  at: number;
  run: Promise<ReadScan>;
  scan: ReadScan | null;
}

/** How long a read's scan is kept at most: as long as the read may run. */
const SCAN_KEPT_MS = FINANCE_AI_READ_MAX_MS + 60_000;
/** Reads whose scans are kept at once. */
const SCANS_KEPT = 6;
/** Reads remembered as ended, so a scan found after its read ended isn't kept. */
const ENDED_KEPT = 200;

const held = new Map<string, Held>();
const ended = new Map<string, number>();

function prune(now: number): void {
  for (const [id, h] of held) if (now - h.at > SCAN_KEPT_MS) held.delete(id);
  while (held.size > SCANS_KEPT) {
    const oldest = held.keys().next().value;
    if (oldest === undefined) break;
    held.delete(oldest);
  }
  for (const [id, at] of ended) if (now - at > SCAN_KEPT_MS || ended.size > ENDED_KEPT) ended.delete(id);
}

/** A read's scan: the one found already, or `find`'s, kept while the read runs. */
export function heldScan(readId: string, find: () => Promise<ReadScan>): Promise<ReadScan> {
  const now = Date.now();
  prune(now);
  const known = held.get(readId);
  if (known) return known.run;
  const entry: Held = { at: now, run: Promise.resolve(null as unknown as ReadScan), scan: null };
  entry.run = find().then((scan) => {
    // Kept only while this very entry is still the read's: an ended read's scan goes with whoever waited for it.
    if (held.get(readId) === entry) entry.scan = scan;
    return scan;
  });
  if (ended.has(readId)) return entry.run;
  held.set(readId, entry);
  entry.run.catch(() => {
    if (held.get(readId) === entry) held.delete(readId);
  });
  return entry.run;
}

/** A read's scan as found, while it is kept (null: not found yet, or forgotten). */
export function keptScan(readId: string): ReadScan | null {
  return held.get(readId)?.scan ?? null;
}

/** Forgets a read's scan for good: its read ended. */
export function disposeReadScan(readId: string): void {
  held.delete(readId);
  ended.set(readId, Date.now());
  prune(Date.now());
}

/** How many reads' scans are kept, and whether one is (tests). */
export function scansKept(readId?: string): number {
  return readId === undefined ? held.size : held.has(readId) ? 1 : 0;
}
