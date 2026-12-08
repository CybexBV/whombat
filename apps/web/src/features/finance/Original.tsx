/**
 * A document's original beside what was read from it (Whombat finance.md): a PDF drawn page by page with pdf.js (loaded
 * only here, as messages' previews do), a photo as it is, anything else as the text Whombat read from it. The field the
 * person points at lights up where its words sit on the page. The bytes come over the session; Open original saves
 * them. The page is drawn light in both themes: it is the document's own picture.
 */
import { useFinanceDocumentContent, useFinanceOriginal } from '@whombat/client/finance/react';
import type { FieldEvidence, FinanceDocument } from '@whombat/core';
import { FileText } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { saveBlob } from '../../lib/saveBlob';
import type { PdfDocument } from '../messaging/pdf';
import { useFinanceFormat } from './format';
import { fin } from './parts';

type Loaded =
  | { kind: 'loading' }
  | { kind: 'pdf'; bytes: Uint8Array; type: string; pages: number; pdf: PdfDocument }
  | { kind: 'image'; bytes: Uint8Array; type: string; url: string }
  | { kind: 'other'; bytes: Uint8Array; type: string }
  | { kind: 'failed' };

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Which of a dossier's documents to show: the PDF first, then the original, then whatever there is. */
export function shownDocument(
  documents: readonly { document: FinanceDocument; role: string }[],
): FinanceDocument | null {
  const pdf = documents.find((d) => d.document.mediaType === 'application/pdf');
  return (pdf ?? documents.find((d) => d.role === 'original') ?? documents[0])?.document ?? null;
}

export function Original({
  burrow,
  document: doc,
  evidence,
}: {
  burrow: string;
  document: FinanceDocument;
  evidence: FieldEvidence | null;
}) {
  const { t, size } = useFinanceFormat();
  const original = useFinanceOriginal(burrow);
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const page = evidence?.documentId === doc.id && evidence.page ? evidence.page : 1;
  const pages = doc.pageCount ?? (loaded.kind === 'pdf' ? loaded.pages : 1);

  useEffect(() => {
    const abort = new AbortController();
    let url: string | null = null;
    let openedPdf: PdfDocument | null = null;
    setLoaded({ kind: 'loading' });
    original(doc.id, abort.signal).then(
      async ({ bytes, type }) => {
        const media = type || doc.mediaType;
        if (media === 'application/pdf') {
          // A PDF that can't be parsed keeps its downloaded bytes so "Open original" still works alongside the extracted text.
          const pdf = await import('../messaging/pdf')
            .then(({ openPdf }) => openPdf(bytes))
            .catch(() => null);
          if (!pdf) {
            if (!abort.signal.aborted) setLoaded({ kind: 'other', bytes, type: media });
            return;
          }
          if (abort.signal.aborted) {
            void pdf.destroy();
            return;
          }
          openedPdf = pdf;
          setLoaded({ kind: 'pdf', bytes, type: media, pages: pdf.numPages, pdf });
        } else if (media.startsWith('image/')) {
          url = URL.createObjectURL(new Blob([bytes.slice()], { type: media }));
          if (!abort.signal.aborted) setLoaded({ kind: 'image', bytes, type: media, url });
        } else if (!abort.signal.aborted) setLoaded({ kind: 'other', bytes, type: media });
      },
      () => {
        if (!abort.signal.aborted) setLoaded({ kind: 'failed' });
      },
    );
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
      if (openedPdf) {
        void openedPdf.destroy();
        openedPdf = null;
      }
    };
  }, [doc.id, doc.mediaType, original]);

  const onPdfRenderFailed = useCallback(() => {
    setLoaded((prev) => (prev.kind === 'pdf' ? { kind: 'other', bytes: prev.bytes, type: prev.type } : prev));
  }, []);

  const save = () => {
    if (loaded.kind === 'pdf' || loaded.kind === 'image' || loaded.kind === 'other')
      saveBlob(new Blob([loaded.bytes.slice()], { type: loaded.type }), doc.name);
  };

  return (
    <div className={fin.orig} data-finance-original={doc.id}>
      <div className={fin.origBar}>
        <Icon icon={FileText} size={16} />
        <span>{t('fin.dos.page', { file: doc.name, n: page, m: Math.max(pages, 1) })}</span>
        <button
          type="button"
          className={fin.linkish}
          onClick={save}
          disabled={loaded.kind === 'loading' || loaded.kind === 'failed'}
          title={size(doc.size)}
        >
          {t('fin.dos.openOriginal')}
        </button>
      </div>
      {loaded.kind === 'pdf' ? (
        <PdfPage
          pdf={loaded.pdf}
          page={page}
          needle={evidence?.text ?? null}
          onRenderFailed={onPdfRenderFailed}
        />
      ) : loaded.kind === 'image' ? (
        <div className={fin.sheet} data-theme="light">
          <img src={loaded.url} alt={doc.name} />
        </div>
      ) : loaded.kind === 'loading' ? (
        <div className={fin.sheet} data-theme="light">
          <div className={fin.sheetBlank} aria-busy="true" />
        </div>
      ) : (
        <TextPage
          burrow={burrow}
          documentId={doc.id}
          needle={evidence?.text ?? null}
          failed={loaded.kind === 'failed'}
        />
      )}
    </div>
  );
}

interface DrawnPage {
  pdf: PdfDocument;
  page: number;
  width: number;
}

interface CachedPageText {
  pdf: PdfDocument;
  page: number;
  width: number;
  items: Awaited<ReturnType<Awaited<ReturnType<PdfDocument['getPage']>>['getTextContent']>>['items'];
  viewport: ReturnType<Awaited<ReturnType<PdfDocument['getPage']>>['getViewport']>;
}

/** One PDF page on a canvas, reusing the parsed document and updating highlights without reparsing. */
function PdfPage({
  pdf,
  page,
  needle,
  onRenderFailed,
}: {
  pdf: PdfDocument;
  page: number;
  needle: string | null;
  onRenderFailed: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState<DrawnPage | null>(null);
  const [marks, setMarks] = useState<Rect[]>([]);
  const textCache = useRef<CachedPageText | null>(null);
  const onFailedRef = useRef(onRenderFailed);
  onFailedRef.current = onRenderFailed;

  useEffect(() => {
    const abort = new AbortController();
    const target = canvas.current;
    const width = box.current?.clientWidth ?? 0;
    if (!target || width <= 0) return;
    textCache.current = null;
    setDrawn(null);
    setMarks([]);
    void (async () => {
      try {
        const { drawPage } = await import('../messaging/pdf');
        const n = Math.min(Math.max(page, 1), pdf.numPages);
        await drawPage(pdf, n, target, width, abort.signal);
        if (!abort.signal.aborted) setDrawn({ pdf, page: n, width });
      } catch {
        if (!abort.signal.aborted) onFailedRef.current();
      }
    })();
    return () => abort.abort();
  }, [pdf, page]);

  useEffect(() => {
    if (!drawn || !needle) {
      setMarks([]);
      return;
    }
    const abort = new AbortController();
    const compute = (cached: CachedPageText) => {
      const want = norm(needle);
      const found: Rect[] = [];
      for (const item of cached.items) {
        if (!('str' in item)) continue;
        const str = norm(item.str);
        if (str.length < 2 || !(want.includes(str) || str.includes(want))) continue;
        const [, , c = 0, d = 0, x = 0, y = 0] = item.transform as number[];
        const h = item.height || Math.hypot(c, d);
        const [x1, y1, x2, y2] = cached.viewport.convertToViewportRectangle([x, y, x + item.width, y + h]);
        found.push({
          left: Math.min(x1, x2) - 2,
          top: Math.min(y1, y2) - 2,
          width: Math.abs(x2 - x1) + 4,
          height: Math.abs(y2 - y1) + 4,
        });
      }
      return found;
    };
    const cached = textCache.current;
    if (cached && cached.pdf === drawn.pdf && cached.page === drawn.page && cached.width === drawn.width) {
      setMarks(compute(cached));
      return;
    }
    void (async () => {
      try {
        const p = await drawn.pdf.getPage(drawn.page);
        if (abort.signal.aborted) return;
        const viewport = p.getViewport({ scale: drawn.width / p.getViewport({ scale: 1 }).width });
        const content = await p.getTextContent();
        if (abort.signal.aborted) return;
        const next: CachedPageText = {
          pdf: drawn.pdf,
          page: drawn.page,
          width: drawn.width,
          items: content.items,
          viewport,
        };
        textCache.current = next;
        setMarks(compute(next));
      } catch {
        if (!abort.signal.aborted) setMarks([]);
      }
    })();
    return () => abort.abort();
  }, [drawn, needle]);

  return (
    <div className={fin.sheet} data-theme="light" ref={box}>
      <canvas ref={canvas} />
      {marks.map((m) => (
        <span
          key={`${m.left}:${m.top}`}
          className={fin.mark}
          style={{ left: m.left, top: m.top, width: m.width, height: m.height }}
          data-mark=""
        />
      ))}
    </div>
  );
}

/** The text Whombat read from a file that isn't a PDF or a photo (an e-invoice), the field's words marked. */
function TextPage({
  burrow,
  documentId,
  needle,
  failed,
}: {
  burrow: string;
  documentId: string;
  needle: string | null;
  failed: boolean;
}) {
  const { t } = useFinanceFormat();
  const content = useFinanceDocumentContent({
    params: { burrow, documentId },
    query: { fromPage: 1, pages: 5 },
  });
  const text = (content.data?.pages ?? []).map((p) => p.text).join('\n\n');
  if (content.data?.status === 'pending')
    return (
      <div className={fin.sheet} data-theme="light">
        <div className={fin.sheetBlank}>{t('fin.dos.pending')}</div>
      </div>
    );
  if (!text)
    return (
      <div className={fin.sheet} data-theme="light">
        <div className={fin.sheetBlank}>
          {failed && !content.data ? t('fin.dos.originalFailed') : t('fin.dos.noText')}
        </div>
      </div>
    );
  const at = needle ? text.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  return (
    <div className={fin.sheet} data-theme="light">
      <pre className={fin.sheetText} title={t('fin.dos.textOnly')}>
        {at >= 0 && needle ? (
          <>
            {text.slice(0, at)}
            <mark>{text.slice(at, at + needle.length)}</mark>
            {text.slice(at + needle.length)}
          </>
        ) : (
          text
        )}
      </pre>
    </div>
  );
}
