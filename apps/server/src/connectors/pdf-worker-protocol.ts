/** Shared role marker and message types between the PDF reader pool and its worker thread. */

/** Role marker passed in `workerData.role` so importing the worker module elsewhere does nothing. */
export const PDF_WORKER_ROLE = 'whombat-pdf-reader' as const;

export interface PdfJob {
  role: typeof PDF_WORKER_ROLE;
  bytes: Uint8Array;
  maxPages: number;
  maxChars: number;
}

export type PdfReply =
  | {
      ok: true;
      /** How many pages the PDF has. */
      pages: number;
      text: string;
      /** The text of each page read (page 1 first, empty for a page without text), within the same `maxChars`. */
      pageTexts: string[];
      /**
       * Each page's text again, line by line as it looks on the page: what stands on one height, left to right
       * (`pageRows`). Some invoices draw a column of values apart from their labels, so the text above has them apart.
       */
      pageRows?: string[];
      truncated: boolean;
    }
  | { ok: false; why: 'password' | 'broken' };

export interface PdfPoolWorkerData {
  role: typeof PDF_WORKER_ROLE;
  pool: true;
}

export interface PdfPoolRequest {
  id: number;
  bytes: Uint8Array;
  maxPages: number;
  maxChars: number;
}

export type PdfPoolResponse = { ready: true } | { id: number; reply: PdfReply };
