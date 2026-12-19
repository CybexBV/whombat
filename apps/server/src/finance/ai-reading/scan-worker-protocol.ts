/** Shared role marker and message types between the scanned-PDF reader and its worker thread. */

/** Role marker in `workerData.role`: the worker only reads a job when started with it. */
export const SCAN_WORKER_ROLE = 'whombat-finance-scan' as const;

export interface ScanBudgets {
  /** Pages looked at, from the first. */
  maxPages: number;
  /** Pictures sent at most. */
  maxImages: number;
  /** Pixels of one picture at most. */
  maxPixels: number;
  /** The longer side of one picture at most. */
  maxSide: number;
  /** Bytes of one picture as sent at most. */
  maxImageBytes: number;
  /** Bytes of all pictures together at most. */
  maxTotalBytes: number;
  /** The shorter side a picture has at least to count as a page (a logo or a stamp is smaller). */
  minEdge: number;
}

export interface ScanImage {
  /** The page it is on, from 1. */
  page: number;
  mediaType: 'image/jpeg' | 'image/png';
  ext: 'jpg' | 'png';
  bytes: Uint8Array;
  width: number;
  height: number;
}

export type ScanResult =
  | {
      ok: true;
      /** How many pages the document has (0 when its page tree couldn't be read). */
      pages: number;
      /** The page pictures, in page order. */
      images: ScanImage[];
      /** The pages (from 1, of the first `maxPages`) a picture among `images` is proven to be drawn on. */
      shown: number[];
      /** The pages that draw a page-sized picture left out of `images` (another encoding, over budget). */
      unshown: number[];
    }
  | { ok: false; why: 'broken' | 'too_big' | 'too_slow' };

export interface ScanJob {
  role: typeof SCAN_WORKER_ROLE;
  bytes: Uint8Array;
  budgets: ScanBudgets;
}
