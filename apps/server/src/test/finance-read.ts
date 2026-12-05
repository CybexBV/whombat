/**
 * Finance's readers for integration tests: PDFs read in this thread. In production each PDF gets a worker of its own
 * (`connectors/pdf-read.ts`), which costs a tenth of a second or more per file to start; a test that reads dozens of
 * files waits seconds for that alone. The worker path stays covered by the tests that read without these deps.
 */
import { PDF_MAX_PAGES } from '../connectors/pdf-read';
import { pdfText } from '../connectors/pdf-worker';
import type { ReadDeps } from '../finance/documents/read';

/** Reads a PDF's text the way the worker does, on a copy (PDF.js may take the bytes it is given). */
export const readPdfInThread: NonNullable<ReadDeps['readPdf']> = (bytes, maxChars) =>
  pdfText(new Uint8Array(bytes), PDF_MAX_PAGES, maxChars);

export const READ_IN_THREAD: ReadDeps = { readPdf: readPdfInThread };
