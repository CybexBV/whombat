import { render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FieldEvidence, FinanceDocument } from '@whombat/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import { Original } from './Original';

const pdfMock = vi.hoisted(() => ({
  openPdf: vi.fn(),
  drawPage: vi.fn(),
}));

const financeMock = vi.hoisted(() => ({
  original: vi.fn(),
  content: { data: { status: 'ready', pages: [{ page: 1, text: 'Extracted fallback text' }] } },
}));

const saveBlobMock = vi.hoisted(() => ({
  saveBlob: vi.fn(),
}));

vi.mock('../messaging/pdf', () => ({
  openPdf: (...args: unknown[]) => pdfMock.openPdf(...args),
  drawPage: (...args: unknown[]) => pdfMock.drawPage(...args),
}));

vi.mock('@whombat/client/finance/react', () => ({
  useFinanceOriginal: () => financeMock.original,
  useFinanceDocumentContent: () => financeMock.content,
}));

vi.mock('../../lib/saveBlob', () => ({
  saveBlob: (...args: unknown[]) => saveBlobMock.saveBlob(...args),
}));

const makeDoc = (id: string, name = 'invoice.pdf'): FinanceDocument => ({
  id,
  name,
  mediaType: 'application/pdf',
  size: 1234,
  pageCount: 2,
  sha256: 'abc',
  source: 'upload',
  receivedAt: '2026-09-20T10:00:00.000Z',
});

function makeFakePdf(numPages = 2) {
  const getTextContent = vi.fn().mockResolvedValue({
    items: [
      { str: 'Acme BV', width: 50, height: 12, transform: [1, 0, 0, 12, 10, 20] },
      { str: '121.00', width: 40, height: 12, transform: [1, 0, 0, 12, 80, 20] },
    ],
  });
  const getPage = vi.fn().mockResolvedValue({
    getViewport: ({ scale }: { scale: number }) => ({
      width: 200 * scale,
      height: 300 * scale,
      convertToViewportRectangle: ([x1, y1, x2, y2]: number[]) => [x1, y1, x2, y2],
    }),
    getTextContent,
  });
  const destroy = vi.fn().mockResolvedValue(undefined);
  return { numPages, getPage, destroy, getTextContent };
}

const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 400 });
  pdfMock.openPdf.mockReset();
  pdfMock.drawPage.mockReset();
  financeMock.original.mockReset();
  saveBlobMock.saveBlob.mockReset();
});

afterEach(() => {
  if (origClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClientWidth);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
});

describe('Original PDF handling', () => {
  it('falls back to other with downloaded bytes when PDF.js fails to parse so Open original still works', async () => {
    const user = userEvent.setup();
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    financeMock.original.mockResolvedValue({ bytes, type: 'application/pdf' });
    pdfMock.openPdf.mockRejectedValue(new Error('corrupt pdf'));

    const { getByRole, findByText } = render(
      <WebI18nProvider>
        <Original burrow="burrow-hq" document={makeDoc('fdc_bad')} evidence={null} />
      </WebI18nProvider>,
    );

    await findByText('Extracted fallback text');
    const openBtn = getByRole('button', { name: /Open original/i }) as HTMLButtonElement;
    expect(openBtn.disabled).toBe(false);
    await user.click(openBtn);
    expect(saveBlobMock.saveBlob).toHaveBeenCalledTimes(1);
    const [blob, filename] = saveBlobMock.saveBlob.mock.calls[0] as [Blob, string];
    expect(blob.size).toBe(bytes.length);
    expect(filename).toBe('invoice.pdf');
  });

  it('falls back to other with downloaded bytes when drawing a PDF page fails', async () => {
    const user = userEvent.setup();
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const fakePdf = makeFakePdf(1);
    financeMock.original.mockResolvedValue({ bytes, type: 'application/pdf' });
    pdfMock.openPdf.mockResolvedValue(fakePdf);
    pdfMock.drawPage.mockRejectedValue(new Error('render boom'));

    const { getByRole, findByText } = render(
      <WebI18nProvider>
        <Original burrow="burrow-hq" document={makeDoc('fdc_render_fail')} evidence={null} />
      </WebI18nProvider>,
    );

    await findByText('Extracted fallback text');
    const openBtn = getByRole('button', { name: /Open original/i }) as HTMLButtonElement;
    expect(openBtn.disabled).toBe(false);
    await user.click(openBtn);
    expect(saveBlobMock.saveBlob).toHaveBeenCalledTimes(1);
  });

  it('parses each PDF once, updates highlights without reparsing or redrawing, and destroys on change/unmount', async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const pdf1 = makeFakePdf(2);
    const pdf2 = makeFakePdf(1);
    financeMock.original.mockResolvedValue({ bytes, type: 'application/pdf' });
    pdfMock.openPdf.mockResolvedValueOnce(pdf1).mockResolvedValueOnce(pdf2);
    pdfMock.drawPage.mockResolvedValue(600);

    const doc1 = makeDoc('fdc_one');
    const doc2 = makeDoc('fdc_two');
    const ev1: FieldEvidence = {
      source: 'pdf_text',
      documentId: 'fdc_one',
      page: 1,
      path: null,
      text: 'Acme BV',
    };
    const ev2: FieldEvidence = {
      source: 'pdf_text',
      documentId: 'fdc_one',
      page: 1,
      path: null,
      text: '121.00',
    };

    const { rerender, unmount } = render(
      <WebI18nProvider>
        <Original burrow="burrow-hq" document={doc1} evidence={ev1} />
      </WebI18nProvider>,
    );

    await waitFor(() => expect(document.querySelectorAll('[data-mark]')).toHaveLength(1));
    expect(pdfMock.openPdf).toHaveBeenCalledTimes(1);
    expect(pdfMock.drawPage).toHaveBeenCalledTimes(1);
    expect(pdf1.getTextContent).toHaveBeenCalledTimes(1);
    expect(pdf1.destroy).not.toHaveBeenCalled();

    // Changing highlight needle on the same page neither reparses nor redraws.
    rerender(
      <WebI18nProvider>
        <Original burrow="burrow-hq" document={doc1} evidence={ev2} />
      </WebI18nProvider>,
    );
    await waitFor(() => {
      const mark = document.querySelector<HTMLElement>('[data-mark]');
      expect(mark?.style.left).toBe('78px');
    });
    expect(pdfMock.openPdf).toHaveBeenCalledTimes(1);
    expect(pdfMock.drawPage).toHaveBeenCalledTimes(1);
    expect(pdf1.getTextContent).toHaveBeenCalledTimes(1);

    // Switching to another document destroys the first handle and opens the second once.
    rerender(
      <WebI18nProvider>
        <Original burrow="burrow-hq" document={doc2} evidence={null} />
      </WebI18nProvider>,
    );
    await waitFor(() => expect(pdf1.destroy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(pdfMock.openPdf).toHaveBeenCalledTimes(2));

    unmount();
    expect(pdf2.destroy).toHaveBeenCalledTimes(1);
  });
});
